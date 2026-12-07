import gzip
import io
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import unittest

import managed_release as mrel
import release_assemble as ra

VERSION = "0.28.0-beta.1"
COMMIT = "0123456789abcdef0123456789abcdef01234567"
DIGEST = "sha256:" + "a" * 64


def tar_gz(files):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, content in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            archive.addfile(info, io.BytesIO(content))
    return buffer.getvalue()


def ar(members):
    out = b"!<arch>\n"
    for name, data in members:
        header = f"{name}/".ljust(16) + "0".ljust(12) + "0".ljust(6) + "0".ljust(6) + "100644".ljust(8) + str(len(data)).ljust(10) + "`\n"
        out += header.encode() + data + (b"\n" if len(data) % 2 else b"")
    return out


def deb(package="tilecast-supervisor", version=VERSION, arch="amd64", payload=b"binary"):
    control = f"Package: {package}\nVersion: {version.replace('-', '~')}\nArchitecture: {arch}\nMaintainer: Tilecast\n"
    return ar([
        ("debian-binary", b"2.0\n"),
        ("control.tar.gz", tar_gz({"./control": control.encode()})),
        ("data.tar.gz", tar_gz({"./usr/bin/tilecast-supervisor": payload})),
    ])


SBOM = json.dumps({"bomFormat": "CycloneDX", "specVersion": "1.6", "components": [{"name": "go.etcd.io/bbolt"}]})


class ManagedFixture(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.root, ignore_errors=True))
        self.assets = os.path.join(self.root, "assets")
        os.makedirs(self.assets)
        with open(mrel.TEMPLATE) as handle:
            self.template = handle.read()

    def write(self, name, content):
        with open(os.path.join(self.assets, name), "wb" if isinstance(content, bytes) else "w") as handle:
            handle.write(content)

    def release(self, version=VERSION, stamp_digests=None):
        """Writes a complete set of Managed assets and returns their attestation report."""
        digests = {}
        for arch in mrel.ARCHITECTURES:
            self.write(mrel.package_name(version, arch), deb(version=version, arch=arch, payload=arch.encode()))
            self.write(mrel.sbom_name(version, arch), SBOM)
            digests[arch] = mrel.sha256_file(os.path.join(self.assets, mrel.package_name(version, arch)))
        self.write(mrel.INSTALLER, mrel.stamp(self.template, version, stamp_digests or digests))
        for name, (_, role) in mrel.expected_assets(version).items():
            if role == "provenance":
                self.write(name, "{}")
        return self.attestations(version)

    def attestations(self, version=VERSION, reject=()):
        subjects = []
        for name, (_, role) in sorted(mrel.expected_assets(version).items()):
            path = os.path.join(self.assets, name)
            if role != "provenance" and os.path.isfile(path):
                subjects.append({"name": name, "sha256": mrel.sha256_file(path), "verified": name not in reject})
        return {"version": version, "subjects": subjects}


class Stamp(ManagedFixture):
    def test_names_the_version_and_both_package_digests(self):
        text = mrel.stamp(self.template, VERSION, {"amd64": "1" * 64, "arm64": "2" * 64})
        self.assertEqual(mrel.stamped_values(text), {
            "TILECAST_VERSION": VERSION,
            "TILECAST_PACKAGE_SHA256_AMD64": "1" * 64,
            "TILECAST_PACKAGE_SHA256_ARM64": "2" * 64,
        })

    def test_refuses_a_missing_digest_and_a_noncoordinated_version(self):
        with self.assertRaises(mrel.ManagedError):
            mrel.stamp(self.template, VERSION, {"amd64": "1" * 64})
        with self.assertRaises(mrel.ManagedError):
            mrel.stamp(self.template, "0.20.0", {"amd64": "1" * 64, "arm64": "2" * 64})

    def test_the_template_is_not_a_stamped_installer(self):
        with self.assertRaises(mrel.ManagedError):
            mrel.stamped_values(self.template)

    def test_stamped_installer_passes_shellcheck(self):
        if not shutil.which("shellcheck"):
            self.skipTest("shellcheck is not installed")
        path = os.path.join(self.root, "install.sh")
        with open(path, "w") as handle:
            handle.write(mrel.stamp(self.template, VERSION, {"amd64": "1" * 64, "arm64": "2" * 64}))
        subprocess.run(["bash", "-n", path], check=True)
        subprocess.run(["shellcheck", path], check=True)


class Verify(ManagedFixture):
    def test_a_complete_attested_release_verifies(self):
        report = mrel.verify(VERSION, self.assets, self.release())
        self.assertEqual(report["problems"], [])
        self.assertEqual(report["components"], ["managed-amd64", "managed-arm64", "managed-installer"])

    def test_missing_artifact(self):
        attestations = self.release()
        os.remove(os.path.join(self.assets, mrel.sbom_name(VERSION, "arm64")))
        report = mrel.verify(VERSION, self.assets, attestations)
        self.assertNotIn("managed-arm64", report["components"])
        self.assertIn("incomplete build", json.dumps(report["problems"]))
        # The installer names a package that no longer verifies.
        self.assertNotIn("managed-installer", report["components"])

    def test_incorrect_digest_of_a_package_after_attestation(self):
        attestations = self.release()
        self.write(mrel.package_name(VERSION, "amd64"), deb(arch="amd64", payload=b"tampered"))
        report = mrel.verify(VERSION, self.assets, attestations)
        messages = json.dumps(report["problems"])
        self.assertIn("no verified provenance attestation", messages)
        self.assertIn("stale", messages)
        self.assertEqual(report["components"], ["managed-arm64"])

    def test_malformed_package(self):
        self.release()
        self.write(mrel.package_name(VERSION, "amd64"), b"not a deb")
        report = mrel.verify(VERSION, self.assets, self.attestations())
        self.assertIn("no ar header", json.dumps(report["problems"]))
        self.assertNotIn("managed-amd64", report["components"])

    def test_incorrect_architecture_and_version(self):
        self.release()
        self.write(mrel.package_name(VERSION, "arm64"), deb(arch="amd64"))
        self.write(mrel.package_name(VERSION, "amd64"), deb(version="0.27.0", arch="amd64"))
        report = mrel.verify(VERSION, self.assets, self.attestations())
        messages = json.dumps(report["problems"])
        self.assertIn("not arm64", messages)
        self.assertIn("not 0.28.0~beta.1", messages)
        self.assertEqual(report["components"], [])

    def test_wrong_package_name(self):
        self.release()
        self.write(mrel.package_name(VERSION, "amd64"), deb(package="evil", arch="amd64"))
        report = mrel.verify(VERSION, self.assets, self.attestations())
        self.assertIn("not tilecast-supervisor", json.dumps(report["problems"]))

    def test_failed_attestation(self):
        self.release()
        report = mrel.verify(VERSION, self.assets, self.attestations(reject={mrel.INSTALLER}))
        self.assertNotIn("managed-installer", report["components"])
        self.assertIn("managed-amd64", report["components"])

    def test_no_attestation_report_verifies_nothing(self):
        self.release()
        report = mrel.verify(VERSION, self.assets, None)
        self.assertEqual(report["components"], [])
        self.assertIn("provenance was not verified", json.dumps(report["problems"]))

    def test_attestation_report_of_another_version(self):
        attestations = self.release()
        attestations["version"] = "0.27.0"
        report = mrel.verify(VERSION, self.assets, attestations)
        self.assertEqual(report["components"], [])

    def test_stale_installer_names_other_packages(self):
        self.release(stamp_digests={"amd64": "1" * 64, "arm64": "2" * 64})
        report = mrel.verify(VERSION, self.assets, self.attestations())
        self.assertNotIn("managed-installer", report["components"])
        self.assertIn("stale", json.dumps(report["problems"]))

    def test_installer_of_another_release(self):
        self.release()
        digests = {a: mrel.sha256_file(os.path.join(self.assets, mrel.package_name(VERSION, a))) for a in mrel.ARCHITECTURES}
        self.write(mrel.INSTALLER, mrel.stamp(self.template, "0.28.0-beta.2", digests))
        report = mrel.verify(VERSION, self.assets, self.attestations())
        self.assertIn("stamped for 0.28.0-beta.2", json.dumps(report["problems"]))

    def test_sbom_must_be_cyclonedx(self):
        self.release()
        self.write(mrel.sbom_name(VERSION, "amd64"), json.dumps({"spdxVersion": "SPDX-2.3"}))
        report = mrel.verify(VERSION, self.assets, self.attestations())
        self.assertIn("not a CycloneDX SBOM", json.dumps(report["problems"]))


def verified_attestation():
    return json.dumps([{"verificationResult": {"signature": {"certificate": {
        "buildConfigURI": "https://github.com/gbyo/tilecast/.github/workflows/release.yml@refs/heads/main",
        "sourceRepositoryIdentifier": "1298598207",
        "sourceRepositoryRef": "refs/heads/main",
        "sourceRepositoryDigest": COMMIT,
        "runnerEnvironment": "github-hosted",
        "subjectAlternativeName": "https://github.com/gbyo/tilecast/.github/workflows/supervisor-release.yml@refs/heads/main",
    }}}}])


class Attest(ManagedFixture):
    def test_runs_the_github_verifier_with_the_signer_workflow(self):
        self.release()
        calls = []

        def run(command, **_):
            calls.append(command)
            failed = command[3].endswith(mrel.INSTALLER)
            return subprocess.CompletedProcess(command, 1 if failed else 0, verified_attestation(), "certificate identity mismatch" if failed else "")

        report = mrel.attest(VERSION, self.assets, "gbyo/tilecast", COMMIT, run=run)
        self.assertEqual(len(calls), 5)
        self.assertIn("gbyo/tilecast/.github/workflows/supervisor-release.yml", calls[0])
        for command in calls:
            self.assertEqual(command[command.index("--source-digest") + 1], COMMIT)
        rejected = [s for s in report["subjects"] if not s["verified"]]
        self.assertEqual([s["name"] for s in rejected], [mrel.INSTALLER])
        self.assertIn("mismatch", rejected[0]["message"])

    def test_a_missing_bundle_is_not_verified(self):
        self.release()
        os.remove(os.path.join(self.assets, mrel.bundle_name(mrel.package_name(VERSION, "arm64"))))
        report = mrel.attest(VERSION, self.assets, "gbyo/tilecast", COMMIT, run=lambda c, **_: subprocess.CompletedProcess(c, 0, verified_attestation(), ""))
        missing = [s for s in report["subjects"] if not s["verified"]]
        self.assertEqual(missing[0]["message"], "no provenance bundle")

    def test_attest_requires_a_full_release_commit(self):
        with self.assertRaises(mrel.ManagedError):
            mrel.attest(VERSION, self.assets, "gbyo/tilecast", "main")


class Assemble(ManagedFixture):
    """The Managed components in the coordinated release contract."""

    def setUp(self):
        super().setUp()
        self.contract = ra.load_contract()
        self.model = ra.mr.load()

    def staged(self, stage):
        return {**self.model, "stage": stage}

    def player_report(self):
        return {"version": VERSION, "channel": "beta", "components": [], "problems": []}

    def players(self):
        for component in self.contract["components"]:
            if component["kind"] == "player" and "beta" in component["required"]:
                for asset in component["assets"]:
                    self.write(ra.expand(asset["name"], VERSION), component["id"])
        report = self.player_report()
        for component in self.contract["components"]:
            if component["kind"] == "player" and "beta" in component["required"]:
                report["components"].append({"family": component["family"], "architecture": component["architecture"],
                                             "versionName": VERSION, "versionCode": ra.rv.version_code(VERSION),
                                             "channel": "beta"})
        return report

    def build(self, stage, managed):
        return ra.build(self.contract, VERSION, "beta", COMMIT, self.assets, self.players(), {}, DIGEST,
                        managed=managed, readiness=self.staged(stage))

    def test_qualification_stage_publishes_verified_managed_assets_as_optional(self):
        report = mrel.verify(VERSION, self.assets, self.release())
        inventory = self.build("qualification", report)
        managed = [c for c in inventory["components"] if c["group"] == "managed"]
        self.assertEqual({c["status"] for c in managed}, {"available"})
        self.assertFalse(any(c["required"] for c in managed))
        self.assertIn(mrel.INSTALLER, [a["name"] for a in inventory["assets"]])
        notes = ra.notes(self.contract, inventory)
        self.assertIn("Qualification build", notes)

    def test_qualification_stage_drops_unverified_managed_assets_without_failing(self):
        self.release()
        report = mrel.verify(VERSION, self.assets, None)
        inventory = self.build("qualification", report)
        self.assertNotIn(mrel.INSTALLER, os.listdir(self.assets))
        installer = next(c for c in inventory["components"] if c["id"] == "managed-installer")
        self.assertEqual(installer["status"], "unavailable")

    def test_release_stage_requires_every_managed_artifact(self):
        self.release()
        report = mrel.verify(VERSION, self.assets, self.attestations(reject={mrel.INSTALLER}))
        with self.assertRaisesRegex(ra.ReleaseError, "managed-installer"):
            self.build("release", report)

    def test_development_stage_does_not_build_managed(self):
        inventory = self.build("development", ra.empty_managed_report(VERSION))
        managed = [c for c in inventory["components"] if c["group"] == "managed"]
        self.assertEqual({c["status"] for c in managed}, {"unavailable"})
        self.assertNotIn("Tilecast Managed", ra.notes(self.contract, inventory))

    def test_managed_components_are_never_inherited(self):
        report = mrel.verify(VERSION, self.assets, self.release())
        plan = {"components": [{"id": "managed-amd64", "action": "inherit", "reason": "x"}]}
        with self.assertRaisesRegex(ra.ReleaseError, "never carried forward"):
            ra.build(self.contract, VERSION, "beta", COMMIT, self.assets, self.players(), {}, DIGEST,
                     plan=plan, managed=report, readiness=self.staged("release"))

    def test_verify_rechecks_managed_components_of_the_readback(self):
        report = mrel.verify(VERSION, self.assets, self.release())
        player_report = self.players()
        ra.build(self.contract, VERSION, "beta", COMMIT, self.assets, player_report, {}, DIGEST,
                 managed=report, readiness=self.staged("release"))
        ra.verify(self.contract, VERSION, "beta", self.assets, player_report, report, self.staged("release"))
        with self.assertRaisesRegex(ra.ReleaseError, "managed-amd64 does not verify"):
            ra.verify(self.contract, VERSION, "beta", self.assets, player_report, ra.empty_managed_report(VERSION),
                      self.staged("release"))

    def test_partial_resume_rebuilds_all_managed_components_together(self):
        self.release()
        out = os.path.join(self.root, "reuse")
        good = mrel.verify(VERSION, self.assets, self.attestations())
        result = ra.resume(self.contract, VERSION, "beta", self.assets, self.player_report(), out, good)
        self.assertEqual(sorted(c for c in result["verified"] if c.startswith("managed")),
                         ["managed-amd64", "managed-arm64", "managed-installer"])
        self.assertIn(mrel.INSTALLER, os.listdir(out))
        # The arm64 package is damaged in the draft: every Managed component is
        # built again, so the installer is stamped with the new packages.
        self.write(mrel.package_name(VERSION, "arm64"), b"truncated")
        partial = mrel.verify(VERSION, self.assets, self.attestations())
        out2 = os.path.join(self.root, "reuse2")
        result = ra.resume(self.contract, VERSION, "beta", self.assets, self.player_report(), out2, partial)
        self.assertEqual(sorted(c for c in result["pending"] if c.startswith("managed")),
                         ["managed-amd64", "managed-arm64", "managed-installer"])
        self.assertFalse(any(n.startswith("tilecast-supervisor") for n in os.listdir(out2)))


if __name__ == "__main__":
    unittest.main()
