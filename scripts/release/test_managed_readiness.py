import copy
import hashlib
import json
import os
import shutil
import tempfile
import unittest

import managed_readiness as mr

COMMIT = "0123456789abcdef0123456789abcdef01234567"
SERVER = "sha256:" + "a" * 64
VERSION = "1.6.0"
PACKAGE = "tilecast-supervisor_1.6.0_arm64.deb"


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def production_roles():
    roles = {role: {"keyids": [f"{role}{i}" for i in range(keys)], "threshold": threshold}
             for role, (keys, threshold) in mr.TRUST_TOPOLOGY.items()}
    roles["timestamp"]["keyids"] = roles["snapshot"]["keyids"]
    return roles


def production_root(roles=None):
    # Structural fixture for the launch gate; actual signature verification
    # is exercised by the reference publisher and Supervisor client tests.
    roles = roles if roles is not None else production_roles()
    keys = {keyid: {"keytype": mr.TUF_KEY_TYPE, "scheme": mr.TUF_SCHEME,
                    "keyval": {"public": f"fixture-{keyid}"}}
            for role in roles.values() for keyid in role["keyids"]}
    return {"signed": {"_type": "root", "consistent_snapshot": True, "roles": roles,
                        "keys": keys}, "signatures": [{"sig": "x"}]}


class Model(unittest.TestCase):
    def test_the_committed_model_is_valid(self):
        model = mr.load()
        self.assertEqual(mr.validate_model(model), [])
        if mr.required(model):
            self.assertEqual(mr.trust_problems(), [])

    def test_stages_are_ordered(self):
        model = mr.load()
        for stage, builds, required in (("development", False, False), ("qualification", True, False),
                                        ("release", True, True), ("enabled", True, True)):
            staged = {**model, "stage": stage}
            self.assertEqual((mr.builds(staged), mr.required(staged)), (builds, required), stage)

    def test_an_enabled_model_needs_a_launch_record(self):
        model = {**mr.load(), "stage": "enabled", "launch": None}
        self.assertIn("the enabled stage needs a launch record", mr.validate_model(model))

    def test_a_launch_record_outside_the_enabled_stage_is_refused(self):
        model = {**mr.load(), "stage": "qualification", "launch": {"version": VERSION}}
        self.assertIn("only the enabled stage has a launch record", mr.validate_model(model))

    def test_early_access_is_a_pinned_stable_release_not_a_launch(self):
        model = mr.load()
        early = {"version": "1.6.0", "installer": {"name": "tilecast-managed-install.sh", "sha256": "a" * 64}}
        release = {**model, "stage": "release", "launch": None, "earlyAccess": early}
        self.assertEqual(mr.validate_model(release), [])
        self.assertIn("only the release stage may offer early access",
                      mr.validate_model({**release, "stage": "qualification"}))
        self.assertIn("early access must name a Stable release",
                      mr.validate_model({**release, "earlyAccess": {**early, "version": "1.6.0-beta.1"}}))
        self.assertIn("early access must pin the stamped installer SHA-256",
                      mr.validate_model({**release, "earlyAccess": {**early, "installer": {"name": "install.sh"}}}))

    def test_unknown_stage_and_missing_gate(self):
        model = mr.load()
        broken = {**model, "stage": "beta", "gates": model["gates"][:-1]}
        problems = mr.validate_model(broken)
        self.assertTrue(any("stage must be" in p for p in problems))
        self.assertTrue(any("twelve launch gates" in p for p in problems))


class Launch(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.root, ignore_errors=True))
        self.model = {**mr.load(), "stage": "enabled"}
        report = {"result": "passed", "version": VERSION, "qualifiedPlatforms": ["debian-12-arm64"], "installerSha256": "c" * 64}
        self.raw = json.dumps(report)
        os.makedirs(os.path.join(self.root, "q"))
        with open(os.path.join(self.root, "q", "gate.json"), "w") as handle:
            handle.write(self.raw)
        self.launch = {
            "version": VERSION, "installer": {"name": "tilecast-managed-install.sh", "sha256": "c" * 64},
            "platforms": ["debian-12-arm64"], "approvedBy": ["maintainer"], "approvedAt": "2027-01-01",
            "gateReport": "q/gate.json", "gateReportSha256": sha(self.raw),
        }

    def test_a_passing_gate_report_enables_launch(self):
        self.assertEqual(mr.validate_launch(self.model, self.launch, self.root), [])

    def test_approved_launch_does_not_require_or_claim_a_passing_report(self):
        record = "docs/tilecast-managed-phase7-qualification.md"
        os.makedirs(os.path.join(self.root, "docs"))
        with open(os.path.join(self.root, record), "w") as handle:
            handle.write("Qualification incomplete")
        launch = {k: v for k, v in self.launch.items() if not k.startswith("gateReport")}
        launch.update(decision="maintainer-approved", reason="Maintainer accepts outstanding qualification", qualificationRecord=record)
        self.assertEqual(mr.validate_launch(self.model, launch, self.root), [])
        self.assertTrue(mr.validate_launch(self.model, {**launch, "reason": ""}, self.root))
        self.assertTrue(mr.validate_launch(self.model, {**launch, "gateReport": "q/gate.json"}, self.root))
        self.assertTrue(mr.validate_launch(self.model, {**launch, "decision": "unknown"}, self.root))

    def test_a_platform_the_report_did_not_qualify(self):
        launch = {**self.launch, "platforms": ["debian-12-arm64", "ubuntu-24.04-amd64"]}
        self.assertIn("did not qualify", " ".join(mr.validate_launch(self.model, launch, self.root)))

    def test_a_changed_gate_report(self):
        launch = {**self.launch, "gateReportSha256": "0" * 64}
        self.assertIn("does not match", " ".join(mr.validate_launch(self.model, launch, self.root)))

    def test_another_installer(self):
        launch = {**self.launch, "installer": {"name": "tilecast-managed-install.sh", "sha256": "d" * 64}}
        self.assertIn("another installer", " ".join(mr.validate_launch(self.model, launch, self.root)))

    def test_a_beta_cannot_launch(self):
        launch = {**self.launch, "version": "1.6.0-beta.1"}
        self.assertIn("Stable release", " ".join(mr.validate_launch(self.model, launch, self.root)))


class Trust(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.root, ignore_errors=True))

    def write(self, root, repository):
        for name, value in (("root.json", root), ("repository.json", repository)):
            with open(os.path.join(self.root, name), "w") as handle:
                handle.write(value if isinstance(value, str) else json.dumps(value))

    def test_an_empty_anchor_is_refused(self):
        self.write("", {"metadataUrl": "", "targetsUrl": ""})
        self.assertIn("root key ceremony", " ".join(mr.trust_problems(self.root)))

    def test_the_committed_active_anchor_is_valid(self):
        if mr.load_tuf_roles()["status"] == "active":
            self.assertEqual(mr.trust_problems(), [])

    def test_the_prepared_policy_rejects_a_cloud_signing_dependency(self):
        config = mr.load_tuf_roles()
        config["onlineSigning"]["method"] = "gcpkms"
        path = os.path.join(self.root, "roles.json")
        with open(path, "w") as handle:
            json.dump(config, handle)
        with self.assertRaisesRegex(mr.ReadinessError, "dedicated CI signing key"):
            mr.load_tuf_roles(path)

    def test_a_production_topology_passes(self):
        self.write(production_root(),
                   {"metadataUrl": "https://tilecast.org/managed-tuf/metadata/", "targetsUrl": "https://tilecast.org/managed-tuf/targets/"})
        self.assertEqual(mr.trust_problems(self.root), [])

    def test_classical_or_wrong_parameter_set_is_refused(self):
        for keytype, scheme in (("ed25519", "ed25519"), ("ml-dsa", "ml-dsa-44/1"),
                                ("ml-dsa", "ml-dsa-65/2")):
            with self.subTest(scheme=scheme):
                root = production_root()
                key = next(iter(root["signed"]["keys"].values()))
                key.update(keytype=keytype, scheme=scheme)
                self.write(root, mr.load_tuf_roles()["repository"])
                self.assertIn("ML-DSA-65 TAP 21", " ".join(mr.trust_problems(self.root)))

    def test_duplicate_public_keys_are_refused(self):
        root = production_root()
        keys = list(root["signed"]["keys"].values())
        keys[1]["keyval"] = keys[0]["keyval"]
        self.write(root, mr.load_tuf_roles()["repository"])
        self.assertIn("five distinct public keys", " ".join(mr.trust_problems(self.root)))

    def test_an_online_key_cannot_also_be_a_root_key(self):
        roles = production_roles()
        roles["root"]["keyids"][0] = roles["snapshot"]["keyids"][0]
        self.write(production_root(roles),
                   {"metadataUrl": "https://tilecast.org/managed-tuf/metadata/", "targetsUrl": "https://tilecast.org/managed-tuf/targets/"})
        self.assertIn("must be separate", " ".join(mr.trust_problems(self.root)))

    def test_a_single_key_test_root_is_refused(self):
        roles = {role: {"keyids": ["k"], "threshold": 1} for role in mr.TRUST_TOPOLOGY}
        self.write({"signed": {"_type": "root", "consistent_snapshot": False, "roles": roles}, "signatures": [{"sig": "x"}]},
                   {"metadataUrl": "http://127.0.0.1:8000/metadata/", "targetsUrl": "http://127.0.0.1:8000/targets/"})
        problems = " ".join(mr.trust_problems(self.root))
        self.assertIn("root role needs 3 keys", problems)
        self.assertIn("consistent snapshots", problems)
        self.assertIn("https", problems)


class Gates(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.root, ignore_errors=True))
        self.trust = os.path.join(self.root, "trust")
        os.makedirs(self.trust)
        roles = production_roles()
        with open(os.path.join(self.trust, "root.json"), "w") as handle:
            json.dump(production_root(roles), handle)
        with open(os.path.join(self.trust, "repository.json"), "w") as handle:
            json.dump({"metadataUrl": "https://tilecast.org/managed-tuf/metadata/", "targetsUrl": "https://tilecast.org/managed-tuf/targets/"}, handle)
        self.model = mr.load()
        self.model["platforms"] = [p for p in self.model["platforms"] if p["id"] == "debian-12-arm64"]
        managed = []
        for cid, names in (("managed-amd64", ["tilecast-supervisor_1.6.0_amd64.deb"]), ("managed-arm64", [PACKAGE]),
                           ("managed-installer", ["tilecast-managed-install.sh"])):
            managed.append({"id": cid, "status": "available", "origin": "built",
                            "assets": [{"name": n, "sha256": sha(n)} for n in names]})
        self.release = {"version": VERSION, "channel": "stable", "commit": COMMIT,
                        "components": [{"id": "server", "status": "available", "digest": SERVER}] + managed}
        self.evidence = os.path.join(self.root, "evidence")
        os.makedirs(os.path.join(self.evidence, "qualification"))
        self.put("ci.json", {"commit": COMMIT, "checks": [
            {"name": "docs_ci / Documentation", "conclusion": "success"},
            {"name": "e2e_ci / Studio browser validation (Demo Mode)", "conclusion": "success"},
            {"name": "dashboard_ci / Studio accessibility (Tilecast Managed journeys)", "conclusion": "success"}]})
        self.put("managed-verify.json", {"version": VERSION, "components": ["managed-amd64", "managed-arm64", "managed-installer"], "problems": []})
        self.put("tuf.json", {"version": VERSION, "listed": True, "expired": False})
        self.put("server-provenance.json", {"digest": SERVER, "verified": True, "platforms": ["linux/amd64", "linux/arm64"]})
        self.put("security-review.json", {"commit": COMMIT, "open": []})
        self.put("approval.json", {"version": VERSION, "approvedBy": ["maintainer"]})
        scenarios = [s for group in mr.SCENARIO_GROUPS for s in self.model["scenarios"][group]]
        self.result = {
            "schemaVersion": 1, "kind": "tilecast-managed-qualification", "commit": COMMIT, "dirty": False,
            "platform": {"os": "debian", "version": "12", "architecture": "arm64"},
            "artifacts": {"release": {"version": VERSION, "verified": True},
                          "supervisorPackage": {"name": PACKAGE, "sha256": sha(PACKAGE)},
                          "serverImage": {"digest": SERVER},
                          "installer": {"sha256": sha("tilecast-managed-install.sh")}},
            "scenarios": [{"id": s, "status": "passed"} for s in scenarios],
        }
        self.put("qualification/debian-12-arm64.json", self.result)

    def put(self, name, value):
        with open(os.path.join(self.evidence, name), "w") as handle:
            json.dump(value, handle)

    def check(self):
        report = mr.check(self.model, self.release, self.evidence, self.trust)
        return report, {g["id"]: g for g in report["gates"]}

    def test_complete_evidence_passes_every_gate(self):
        report, gates = self.check()
        self.assertEqual(report["result"], "passed", [g for g in gates.values() if not g["passed"]])
        self.assertEqual(report["qualifiedPlatforms"], ["debian-12-arm64"])

    def test_a_missing_accessibility_check_fails_its_gate(self):
        self.put("ci.json", {"commit": COMMIT, "checks": [
            {"name": "docs_ci / Documentation", "conclusion": "success"},
            {"name": "e2e_ci / Studio browser validation (Demo Mode)", "conclusion": "success"}]})
        _, gates = self.check()
        self.assertFalse(gates["docs-accessibility"]["passed"])
        self.assertIn("Studio accessibility", " ".join(gates["docs-accessibility"]["reasons"]))

    def test_a_skipped_scenario_fails_its_gate(self):
        result = copy.deepcopy(self.result)
        next(s for s in result["scenarios"] if s["id"] == "updates.failed-migration-rolls-back")["status"] = "skipped"
        self.put("qualification/debian-12-arm64.json", result)
        report, gates = self.check()
        self.assertFalse(gates["updates"]["passed"])
        self.assertEqual(report["result"], "failed")

    def test_a_blocked_install_scenario_disqualifies_the_platform(self):
        result = copy.deepcopy(self.result)
        next(s for s in result["scenarios"] if s["id"] == "install.guest-reboot-recovers")["status"] = "blocked"
        self.put("qualification/debian-12-arm64.json", result)
        report, gates = self.check()
        self.assertEqual(report["qualifiedPlatforms"], [])
        self.assertFalse(gates["platforms"]["passed"])

    def test_evidence_from_another_commit_is_stale(self):
        self.put("qualification/debian-12-arm64.json", {**self.result, "commit": "f" * 40})
        _, gates = self.check()
        self.assertIn("another commit", " ".join(gates["platforms"]["reasons"]))

    def test_evidence_with_development_images_does_not_count(self):
        result = copy.deepcopy(self.result)
        result["artifacts"]["release"]["verified"] = False
        self.put("qualification/debian-12-arm64.json", result)
        _, gates = self.check()
        self.assertIn("unverified development images", " ".join(gates["platforms"]["reasons"]))

    def test_evidence_with_another_package_does_not_count(self):
        result = copy.deepcopy(self.result)
        result["artifacts"]["supervisorPackage"]["sha256"] = "0" * 64
        self.put("qualification/debian-12-arm64.json", result)
        _, gates = self.check()
        self.assertIn("not this release's package", " ".join(gates["platforms"]["reasons"]))

    def test_an_architecture_without_a_server_image_is_not_qualified(self):
        self.put("server-provenance.json", {"digest": SERVER, "verified": True, "platforms": ["linux/amd64"]})
        report, _ = self.check()
        self.assertEqual(report["qualifiedPlatforms"], [])

    def test_missing_evidence_fails_closed(self):
        for name in ("ci.json", "tuf.json", "server-provenance.json", "security-review.json", "approval.json", "managed-verify.json"):
            os.remove(os.path.join(self.evidence, name))
        _, gates = self.check()
        for gate in ("ci", "trust", "server-provenance", "security-review", "approval", "digests"):
            self.assertFalse(gates[gate]["passed"], gate)

    def test_expired_tuf_metadata_fails_the_trust_gate(self):
        self.put("tuf.json", {"version": VERSION, "listed": True, "expired": True})
        _, gates = self.check()
        self.assertFalse(gates["trust"]["passed"])

    def test_a_draft_or_beta_release_cannot_launch(self):
        self.release["channel"] = "beta"
        _, gates = self.check()
        self.assertFalse(gates["approval"]["passed"])

    def test_an_inherited_managed_component_fails(self):
        self.release["components"][1]["origin"] = "inherited"
        _, gates = self.check()
        self.assertFalse(gates["artifacts"]["passed"])

    def test_the_empty_production_anchor_fails_the_trust_gate(self):
        with open(os.path.join(self.trust, "root.json"), "w") as handle:
            handle.write("")
        report = mr.check(self.model, self.release, self.evidence, self.trust)
        self.assertFalse({g["id"]: g for g in report["gates"]}["trust"]["passed"])


if __name__ == "__main__":
    unittest.main()
