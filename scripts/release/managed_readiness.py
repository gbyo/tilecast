#!/usr/bin/env python3
"""The Tilecast Managed readiness model and its launch gates.

deploy/managed/readiness.json is the one source of truth for how far Tilecast
Managed is released. The release workflows, release_assemble.py and the public
website read it through this module; nothing else decides whether Managed is
built, required or offered.

Stages, in order:

  development    the coordinated release does not build Managed
  qualification  the release builds, attests and verifies the Managed packages
                 and the installer as optional assets; nothing offers them
  release        the Managed artifacts are required in every release and the
                 maintainers sign release inventories into the TUF repository;
                 the website may offer a pinned early-access test installer
  enabled        one maintainer-approved release (the launch record) is the public
                 Tilecast Managed installation

`check` evaluates the twelve launch gates for one published release, from
evidence files only: the release inventory, the Managed verification report,
the trust anchor, the Server provenance report, the CI report, the qualification
results of the Lima harness (scripts/qualification/managed), and the launch
record. A gate passes only on positive evidence that names the exact release
commit and artifact digests. A missing file, a skipped or blocked scenario,
stale evidence, or an unverified artifact fails the gate.

Usage:
  managed_readiness.py stage                      print the stage
  managed_readiness.py builds                     true when releases build Managed
  managed_readiness.py required                   true when Managed is required
  managed_readiness.py validate                   check the model (and the launch record)
  managed_readiness.py trust [--trust DIR]        check that the trust anchor is a production anchor
  managed_readiness.py check --release-json tilecast-release.json --evidence DIR [--out report.json]
"""
import argparse
import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
MODEL = os.path.join(ROOT, "deploy", "managed", "readiness.json")
TRUST = os.path.join(ROOT, "apps", "supervisor", "internal", "release", "trust")
STAGES = ("development", "qualification", "release", "enabled")
GATES = (
    "ci", "artifacts", "trust", "server-provenance", "digests", "platforms",
    "install", "updates", "adoption", "docs-accessibility", "security-review", "approval",
)
SCENARIO_GROUPS = ("install", "network", "updates", "adoption")
COMMIT = re.compile(r"^[0-9a-f]{40}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
DIGEST = re.compile(r"^sha256:[0-9a-f]{64}$")
class ReadinessError(Exception):
    pass


# The prepared TUF repository (deploy/managed/tuf): its role topology and
# published URLs are what a production anchor must carry.
TUF_ROLES = os.path.join(ROOT, "deploy", "managed", "tuf", "roles.json")
TOP_LEVEL_ROLES = ("root", "targets", "snapshot", "timestamp")
TUF_KEY_TYPE = "ml-dsa"
TUF_SCHEME = "ml-dsa-65/1"


def load_tuf_roles(path=TUF_ROLES):
    """The TUF repository configuration, checked for the rules of
    docs/tilecast-managed-release-trust.md."""
    with open(path) as handle:
        config = json.load(handle)
    roles = config.get("roles", {})
    problems = []
    expected_roles = {"root": (3, 2), "targets": (1, 1),
                      "snapshot": (1, 1), "timestamp": (1, 1)}
    if set(roles) != set(expected_roles):
        problems.append("require exactly the four top-level TUF roles")
    for name, (signers, threshold) in expected_roles.items():
        role = roles.get(name, {})
        if (role.get("signers"), role.get("threshold")) != (signers, threshold):
            problems.append(f"{name}: require {signers} keys, threshold {threshold}")
        if role.get("keys") != ("offline" if name == "root" else "online"):
            problems.append(f"{name}: incorrect key custody")
        if not 0 < role.get("signingPeriodDays", 0) < role.get("expiryDays", 0):
            problems.append(f"{name}: the signing period must be shorter than the expiry")
    for setting, environment, secret in (
        ("onlineSigning", "tuf-online", "TUF_ONLINE_PRIVATE_KEY"),
        ("releaseSigning", "tuf-release", "TUF_RELEASE_PRIVATE_KEY"),
    ):
        if config.get(setting) != {"method": "file", "algorithm": TUF_SCHEME,
                                  "githubEnvironment": environment, "environmentSecret": secret}:
            problems.append(f"{setting}: use the dedicated CI signing key")
    repository = config.get("repository", {})
    if repository != {"name": "gbyo/tilecast", "branch": "managed-tuf",
                      "hostName": "tilecast.org",
                      "metadataUrl": "https://tilecast.org/managed-tuf/metadata/",
                      "targetsUrl": "https://tilecast.org/managed-tuf/targets/"}:
        problems.append("require the main Tilecast repository and publication path")
    if problems:
        raise ReadinessError("deploy/managed/tuf/roles.json: " + "; ".join(problems))
    return config


TRUST_TOPOLOGY = {name: (role["signers"], role["threshold"])
                  for name, role in load_tuf_roles()["roles"].items() if name in TOP_LEVEL_ROLES}


def load(path=MODEL):
    with open(path) as handle:
        model = json.load(handle)
    problems = validate_model(model)
    if problems:
        raise ReadinessError("; ".join(problems))
    return model


def validate_model(model):
    problems = []
    if model.get("schemaVersion") != 1:
        problems.append("schemaVersion must be 1")
    stage = model.get("stage")
    if stage not in STAGES:
        problems.append(f"stage must be one of {', '.join(STAGES)}")
    if set(model.get("stages", {})) != set(STAGES):
        problems.append("stages must describe every stage")
    ids = [p.get("id") for p in model.get("platforms", [])]
    if len(ids) != len(set(ids)) or not ids:
        problems.append("platform ids must be unique")
    for platform in model.get("platforms", []):
        expected = f"{platform.get('os')}-{platform.get('version')}-{platform.get('architecture')}"
        if platform.get("id") != expected or platform.get("architecture") not in ("amd64", "arm64"):
            problems.append(f"platform {platform.get('id')!r} is malformed")
    scenarios = model.get("scenarios", {})
    if set(scenarios) != set(SCENARIO_GROUPS):
        problems.append("scenarios must list the install, network, updates and adoption groups")
    for group, names in scenarios.items():
        if not names or any(not str(n).startswith(group + ".") for n in names) or len(names) != len(set(names)):
            problems.append(f"scenario group {group} is malformed")
    if tuple(g.get("id") for g in model.get("gates", [])) != GATES:
        problems.append("gates must be the twelve launch gates in order")
    launch = model.get("launch")
    if stage == "enabled":
        problems.extend(validate_launch(model, launch))
    elif launch is not None:
        problems.append("only the enabled stage has a launch record")
    early = model.get("earlyAccess")
    if early is not None:
        if stage != "release":
            problems.append("only the release stage may offer early access")
        if not isinstance(early, dict):
            problems.append("early access must name a Stable release and installer")
        else:
            version = early.get("version", "")
            installer = early.get("installer")
            if not isinstance(version, str) or not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version):
                problems.append("early access must name a Stable release")
            if not isinstance(installer, dict) or installer.get("name") != "tilecast-managed-install.sh" or not SHA256.fullmatch(str(installer.get("sha256", ""))):
                problems.append("early access must pin the stamped installer SHA-256")
    return problems


def validate_launch(model, launch, root=ROOT):
    """An enabled model needs a qualified or explicitly approved launch record."""
    if not isinstance(launch, dict):
        return ["the enabled stage needs a launch record"]
    problems = []
    version = launch.get("version", "")
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version):
        problems.append("the launch record must name a Stable release version")
    installer = launch.get("installer") or {}
    if installer.get("name") != "tilecast-managed-install.sh" or not SHA256.fullmatch(installer.get("sha256", "")):
        problems.append("the launch record must name the stamped installer and its SHA-256")
    known = {p["id"] for p in model.get("platforms", [])}
    platforms = launch.get("platforms") or []
    if not platforms or not set(platforms) <= known:
        problems.append("the launch record must list supported platforms from the model")
    if not launch.get("approvedBy") or not launch.get("approvedAt"):
        problems.append("the launch record needs the approving maintainers and the date")
    decision = launch.get("decision", "qualified")
    if decision == "maintainer-approved":
        # Availability is a maintainer decision, not a successful gate report.
        # Keep this explicit and do not let this path change check() results.
        if not isinstance(launch.get("reason"), str) or not launch["reason"].strip():
            problems.append("an approved launch needs a reason")
        if launch.get("qualificationRecord") != "docs/tilecast-managed-phase7-qualification.md" or not os.path.isfile(os.path.join(root, launch.get("qualificationRecord", ""))):
            problems.append("an approved launch needs the committed qualification record")
        if launch.get("gateReport") or launch.get("gateReportSha256"):
            problems.append("an approved launch must not claim a passing gate report")
        return problems
    if decision != "qualified":
        problems.append("unknown launch decision")
        return problems
    report_path = os.path.join(root, launch.get("gateReport", "") or "missing")
    if not os.path.isfile(report_path):
        problems.append("the launch record must point at its committed gate report")
        return problems
    with open(report_path, "rb") as handle:
        raw = handle.read()
    if hashlib.sha256(raw).hexdigest() != launch.get("gateReportSha256"):
        problems.append("the gate report does not match the launch record")
        return problems
    report = json.loads(raw)
    if report.get("result") != "passed" or report.get("version") != version:
        problems.append("the gate report is not a passing report for the launched version")
    if set(platforms) - set(report.get("qualifiedPlatforms", [])):
        problems.append("the launch record lists a platform the gate report did not qualify")
    if report.get("installerSha256") != installer.get("sha256"):
        problems.append("the gate report qualified another installer")
    return problems


def stage_index(model):
    return STAGES.index(model["stage"])


def builds(model):
    return stage_index(model) >= STAGES.index("qualification")


def required(model):
    return stage_index(model) >= STAGES.index("release")


# ---- trust anchor -----------------------------------------------------------

def trust_problems(trust_dir=TRUST):
    """Why the embedded trust anchor is not a production anchor, or []."""
    problems = []
    try:
        with open(os.path.join(trust_dir, "root.json")) as handle:
            root_text = handle.read()
        with open(os.path.join(trust_dir, "repository.json")) as handle:
            repo_text = handle.read()
    except OSError as error:
        return [f"the trust anchor cannot be read: {error}"]
    if not root_text.strip() or not repo_text.strip():
        return ["the trust anchor is empty: the root key ceremony has not happened"]
    try:
        root = json.loads(root_text)
        repository = json.loads(repo_text)
    except ValueError:
        return ["the trust anchor is not JSON"]
    signed = root.get("signed", {}) if isinstance(root, dict) else {}
    if signed.get("_type") != "root" or not root.get("signatures"):
        problems.append("root.json is not signed TUF root metadata")
    if not signed.get("consistent_snapshot"):
        problems.append("root.json must enable consistent snapshots")
    roles = signed.get("roles", {})
    if set(roles) != set(TOP_LEVEL_ROLES):
        problems.append("root.json must contain exactly the four top-level roles")
    role_keys = {}
    for role, (keys, threshold) in TRUST_TOPOLOGY.items():
        entry = roles.get(role) or {}
        keyids = entry.get("keyids", [])
        role_keys[role] = set(keyids)
        if len(role_keys[role]) != len(keyids) or len(role_keys[role]) != keys or entry.get("threshold", 0) != threshold:
            problems.append(f"the {role} role needs {keys} keys and threshold {threshold}")
    if len(role_keys["snapshot"]) != 1 or role_keys["snapshot"] != role_keys["timestamp"]:
        problems.append("snapshot and timestamp must share the dedicated online key")
    if (role_keys["root"] & role_keys["targets"] or
            (role_keys["root"] | role_keys["targets"]) & (role_keys["snapshot"] | role_keys["timestamp"])):
        problems.append("root, targets and online keys must be separate")
    keys = signed.get("keys", {})
    if set(keys) != set().union(*role_keys.values()):
        problems.append("root.json must contain exactly the keys authorized for its roles")
    public_keys = []
    for key in keys.values():
        if (key.get("keytype"), key.get("scheme")) != (TUF_KEY_TYPE, TUF_SCHEME):
            problems.append("root.json requires ML-DSA-65 TAP 21 keys")
        public_keys.append(key.get("keyval", {}).get("public"))
    if len(public_keys) != 5 or not all(isinstance(key, str) and key for key in public_keys) or len(set(public_keys)) != 5:
        problems.append("root.json needs five distinct public keys")
    published = load_tuf_roles()["repository"]
    for field in ("metadataUrl", "targetsUrl"):
        url = repository.get(field, "") if isinstance(repository, dict) else ""
        if not url.startswith("https://"):
            problems.append(f"repository.json {field} must be an https URL")
        elif url != published[field]:
            problems.append(f"repository.json {field} is not {published[field]} of deploy/managed/tuf/roles.json")
    return problems


# ---- gates ------------------------------------------------------------------

def read_optional(directory, name):
    path = os.path.join(directory, name)
    if not os.path.isfile(path):
        return None
    with open(path) as handle:
        return json.load(handle)


def managed_assets(release):
    assets = {}
    for component in release.get("components", []):
        if component.get("id", "").startswith("managed-") and component.get("status") == "available":
            for asset in component.get("assets", []):
                assets[asset["name"]] = asset["sha256"]
    return assets


def qualification_results(evidence_dir):
    results = []
    folder = os.path.join(evidence_dir, "qualification")
    if not os.path.isdir(folder):
        return results
    for name in sorted(os.listdir(folder)):
        if name.endswith(".json"):
            with open(os.path.join(folder, name)) as handle:
                results.append((name, json.load(handle)))
    return results


def result_matches(result, release, assets):
    """Why a qualification result does not belong to this release, or ""."""
    if result.get("schemaVersion") != 1 or result.get("kind") != "tilecast-managed-qualification":
        return "not a qualification result"
    artifacts = result.get("artifacts") or {}
    if result.get("commit") != release.get("commit") or result.get("dirty") is not False:
        return "it was produced from another commit or a modified tree"
    if not (artifacts.get("release") or {}).get("verified"):
        return "it installed unverified development images"
    if (artifacts.get("release") or {}).get("version") != release.get("version"):
        return "it installed another release"
    package = artifacts.get("supervisorPackage") or {}
    if assets.get(package.get("name")) != package.get("sha256"):
        return "its Supervisor package is not this release's package"
    server = next((c for c in release.get("components", []) if c.get("id") == "server"), {})
    if (artifacts.get("serverImage") or {}).get("digest") != server.get("digest"):
        return "its Server image is not this release's image"
    installer = artifacts.get("installer") or {}
    if assets.get("tilecast-managed-install.sh") != installer.get("sha256"):
        return "it ran another installer"
    return ""


def check(model, release, evidence_dir, trust_dir=TRUST):
    """Evaluates every gate. Returns the gate report."""
    gates = {gate: [] for gate in GATES}
    version = release.get("version", "")
    if not COMMIT.fullmatch(release.get("commit", "")):
        gates["artifacts"].append("the release inventory has no commit")
    if release.get("channel") != "stable":
        gates["approval"].append("only a Stable release can be the public Managed installation")

    ci = read_optional(evidence_dir, "ci.json")
    if ci is None:
        gates["ci"].append("no CI report (ci.json)")
    else:
        if ci.get("commit") != release.get("commit"):
            gates["ci"].append("the CI report is for another commit")
        failing = [c.get("name") for c in ci.get("checks", []) if c.get("conclusion") != "success"]
        if failing or not ci.get("checks"):
            gates["ci"].append("checks did not pass: " + ", ".join(sorted(map(str, failing))) if failing else "the CI report lists no checks")
        names = {c.get("name", "") for c in ci.get("checks", []) if c.get("conclusion") == "success"}
        for needed in ("Documentation", "Studio browser validation", "Studio accessibility"):
            if not any(needed in name for name in names):
                gates["docs-accessibility"].append(f"no passing {needed} check")

    assets = managed_assets(release)
    for component_id in ("managed-amd64", "managed-arm64", "managed-installer"):
        component = next((c for c in release.get("components", []) if c.get("id") == component_id), None)
        if component is None or component.get("status") != "available" or component.get("origin") == "inherited":
            gates["artifacts"].append(f"{component_id} is not an available component built by this release")

    verification = read_optional(evidence_dir, "managed-verify.json")
    if verification is None:
        gates["digests"].append("no Managed verification report (managed-verify.json)")
    else:
        if verification.get("version") != version or verification.get("problems"):
            gates["digests"].append("the Managed artifacts did not verify: " + "; ".join(
                p.get("message", "") for p in verification.get("problems", [])) if verification.get("problems") else "the report is for another version")
        if sorted(verification.get("components", [])) != ["managed-amd64", "managed-arm64", "managed-installer"]:
            gates["digests"].append("not every Managed component verified")

    gates["trust"].extend(trust_problems(trust_dir))
    tuf = read_optional(evidence_dir, "tuf.json")
    if tuf is None:
        gates["trust"].append("no TUF publication check (tuf.json)")
    elif tuf.get("version") != version or tuf.get("listed") is not True or tuf.get("expired") is not False:
        gates["trust"].append("the TUF repository does not list this release with fresh metadata")

    server = next((c for c in release.get("components", []) if c.get("id") == "server"), {})
    provenance = read_optional(evidence_dir, "server-provenance.json")
    if provenance is None:
        gates["server-provenance"].append("no Server provenance report (server-provenance.json)")
    elif provenance.get("digest") != server.get("digest") or provenance.get("verified") is not True:
        gates["server-provenance"].append("the Server provenance did not verify for the release digest")
    platforms_built = set((provenance or {}).get("platforms", []))

    results = qualification_results(evidence_dir)
    scenario_status = {}
    qualified = []
    for platform in model["platforms"]:
        ours = []
        for name, result in results:
            plat = result.get("platform") or {}
            if (plat.get("os"), str(plat.get("version")), plat.get("architecture")) != (platform["os"], platform["version"], platform["architecture"]):
                continue
            why = result_matches(result, release, assets)
            if why:
                gates["platforms"].append(f"{name} ({platform['id']}) is not evidence for {version}: {why}")
                continue
            ours.append(result)
        statuses = {}
        for result in ours:
            for scenario in result.get("scenarios", []):
                previous = statuses.get(scenario.get("id"))
                if previous != "failed":
                    statuses[scenario.get("id")] = scenario.get("status")
        scenario_status[platform["id"]] = statuses
        install = model["scenarios"]["install"]
        if f"linux/{platform['architecture']}" not in platforms_built:
            continue
        if ours and all(statuses.get(s) == "passed" for s in install):
            qualified.append(platform["id"])
    if not qualified:
        gates["platforms"].append("no operating system and architecture has passing qualification evidence")
    for group, gate in (("install", "install"), ("network", "install"), ("updates", "updates"), ("adoption", "adoption")):
        for platform_id in qualified or [p["id"] for p in model["platforms"]]:
            statuses = scenario_status.get(platform_id, {})
            not_passed = [s for s in model["scenarios"][group] if statuses.get(s) != "passed"]
            if not_passed and platform_id in qualified:
                gates[gate].append(f"{platform_id}: " + ", ".join(f"{s} {statuses.get(s) or 'not run'}" for s in not_passed))
        if not qualified:
            gates[gate].append(f"no qualified platform has {group} evidence")

    security = read_optional(evidence_dir, "security-review.json")
    if security is None:
        gates["security-review"].append("no security review record (security-review.json)")
    elif security.get("commit") != release.get("commit") or security.get("open"):
        gates["security-review"].append("the security review is for another commit or has open findings")

    approval = read_optional(evidence_dir, "approval.json")
    if approval is None or approval.get("version") != version or not approval.get("approvedBy"):
        gates["approval"].append("no maintainer approval for this version (approval.json)")

    installer_sha = assets.get("tilecast-managed-install.sh", "")
    report = {
        "schemaVersion": 1,
        "version": version,
        "commit": release.get("commit"),
        "installerSha256": installer_sha,
        "qualifiedPlatforms": sorted(qualified),
        "gates": [{"id": gate, "passed": not gates[gate], "reasons": gates[gate]} for gate in GATES],
    }
    report["result"] = "passed" if all(g["passed"] for g in report["gates"]) else "failed"
    return report


# ---- command line -----------------------------------------------------------

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["stage", "builds", "required", "validate", "trust", "check"])
    parser.add_argument("--model", default=MODEL)
    parser.add_argument("--release-json")
    parser.add_argument("--evidence")
    parser.add_argument("--trust", default=TRUST)
    parser.add_argument("--out")
    args = parser.parse_args(argv)
    try:
        model = load(args.model)
    except (OSError, ValueError, ReadinessError) as error:
        print(f"managed readiness: {error}", file=sys.stderr)
        return 1
    if args.command == "stage":
        print(model["stage"])
    elif args.command == "builds":
        print("true" if builds(model) else "false")
    elif args.command == "required":
        print("true" if required(model) else "false")
    elif args.command == "trust":
        problems = trust_problems(args.trust)
        if problems:
            print("managed readiness: " + "; ".join(problems), file=sys.stderr)
            return 1
        print("managed readiness: the trust anchor has the production topology")
    elif args.command == "validate":
        print(f"managed readiness: stage {model['stage']}")
        if required(model):
            problems = trust_problems(args.trust)
            if problems:
                print("managed readiness: " + "; ".join(problems), file=sys.stderr)
                return 1
    else:
        if not (args.release_json and args.evidence):
            parser.error("check needs --release-json and --evidence")
        with open(args.release_json) as handle:
            release = json.load(handle)
        report = check(model, release, args.evidence, args.trust)
        text = json.dumps(report, indent=2, sort_keys=True) + "\n"
        if args.out:
            with open(args.out, "w") as handle:
                handle.write(text)
        print(text, end="")
        return 0 if report["result"] == "passed" else 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
