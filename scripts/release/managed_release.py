#!/usr/bin/env python3
"""Stamps and verifies the Tilecast Managed host artifacts of a release.

A coordinated release carries three Tilecast Managed components (contract.json,
group "managed"): the tilecast-supervisor Debian package for amd64 and for
arm64, each with its CycloneDX SBOM and Sigstore provenance bundle, and the
bootstrap installer, stamped with the release version and the SHA-256 of each
package, with its own provenance bundle.

This module is the one implementation of two rules that the release workflows
and release_assemble.py share:

  stamp    write the installer of a release from deploy/managed/install.sh and
           the packages it installs. The installer names those exact bytes.
  verify   check a directory of release assets: each package is a Debian
           package of tilecast-supervisor at this version and architecture,
           each SBOM is a CycloneDX document, the installer is stamped with this
           version and with the digests of the packages beside it, and every
           file has a verified provenance attestation (the attestation report,
           written by `attest` from `gh attestation verify`).

A package and the installer are built for each release and never carried
forward: the Supervisor binary and the package version carry the release
version, and the installer names the packages of its own release. A resumed
release reuses all three components from its draft only when they all still
verify together, so a stale installer can never sit next to rebuilt packages.

Usage:
  managed_release.py stamp   --version V --template install.sh --packages DIR --out FILE
  managed_release.py verify  --version V --assets DIR --attestations report.json
  managed_release.py attest  --version V --assets DIR --repo OWNER/NAME --source-digest SHA --out report.json
"""
import argparse
import gzip
import hashlib
import io
import json
import lzma
import os
import re
import subprocess
import sys
import tarfile

import release_version as rv

HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATE = os.path.join(HERE, "..", "..", "deploy", "managed", "install.sh")
ARCHITECTURES = ("amd64", "arm64")
PACKAGE = "tilecast-supervisor"
INSTALLER = "tilecast-managed-install.sh"
SIGNER_WORKFLOW = ".github/workflows/supervisor-release.yml"
PLACEHOLDER = re.compile(r"@TILECAST_[A-Z0-9_]+@")
SHA256 = re.compile(r"^[0-9a-f]{64}$")


class ManagedError(Exception):
    """The Managed artifacts of a release are not publishable; the message says why."""


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def package_name(version, arch):
    return f"{PACKAGE}_{version}_{arch}.deb"


def sbom_name(version, arch):
    return f"{PACKAGE}_{version}_{arch}.sbom.cdx.json"


def bundle_name(name):
    return f"{name}.sigstore.json"


def debian_version(version):
    """The Debian version of a release: a Beta sorts before its Stable."""
    return version.replace("-", "~")


# ---- stamp ------------------------------------------------------------------

def stamp(template_text, version, digests):
    """The installer of one release. `digests` maps each architecture to the
    SHA-256 of the package of that release."""
    parsed = rv.parse_version(version)
    if parsed is None or not parsed.unified:
        raise ManagedError(f"{version} is not a coordinated release version")
    for arch in ARCHITECTURES:
        if not SHA256.fullmatch(digests.get(arch, "")):
            raise ManagedError(f"the installer needs the SHA-256 of the {arch} package")
    values = {
        "@TILECAST_VERSION@": version,
        "@TILECAST_PACKAGE_SHA256_AMD64@": digests["amd64"],
        "@TILECAST_PACKAGE_SHA256_ARM64@": digests["arm64"],
    }
    for placeholder in values:
        if template_text.count(placeholder) != 1:
            raise ManagedError(f"the installer template must hold {placeholder} exactly once")
    text = template_text
    for placeholder, value in values.items():
        text = text.replace(placeholder, value)
    left = PLACEHOLDER.search(text)
    if left:
        raise ManagedError(f"the installer still holds the placeholder {left.group(0)}")
    return text


def stamped_values(text):
    """The release values a stamped installer names, or ManagedError."""
    values = {}
    for key in ("TILECAST_VERSION", "TILECAST_PACKAGE_SHA256_AMD64", "TILECAST_PACKAGE_SHA256_ARM64"):
        found = re.findall(rf"^{key}='([^']*)'$", text, re.MULTILINE)
        if len(found) != 1:
            raise ManagedError(f"the installer does not assign {key} exactly once")
        values[key] = found[0]
    if PLACEHOLDER.search(text):
        raise ManagedError("the installer is not stamped")
    return values


# ---- package inspection -----------------------------------------------------

def ar_members(data):
    """The members of an ar archive (the container of a Debian package)."""
    if not data.startswith(b"!<arch>\n"):
        raise ManagedError("not a Debian package (no ar header)")
    offset, members = 8, {}
    while offset < len(data):
        header = data[offset:offset + 60]
        if len(header) < 60 or header[58:60] != b"`\n":
            raise ManagedError("not a Debian package (damaged ar member header)")
        name = header[0:16].decode("ascii", "replace").strip().rstrip("/")
        try:
            size = int(header[48:58].decode("ascii").strip())
        except ValueError:
            raise ManagedError("not a Debian package (bad ar member size)") from None
        start = offset + 60
        if start + size > len(data):
            raise ManagedError("not a Debian package (truncated)")
        members[name] = data[start:start + size]
        offset = start + size + (size % 2)
    return members


def control_fields(data):
    members = ar_members(data)
    if members.get("debian-binary") != b"2.0\n":
        raise ManagedError("not a Debian 2.0 package")
    control = next((name for name in members if name.startswith("control.tar")), None)
    if control is None or not any(name.startswith("data.tar") for name in members):
        raise ManagedError("the package has no control or data archive")
    raw = members[control]
    if control == "control.tar.gz":
        raw = gzip.decompress(raw)
    elif control == "control.tar.xz":
        raw = lzma.decompress(raw)
    elif control != "control.tar":
        raise ManagedError(f"unsupported control archive {control}")
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        member = next((m for m in archive.getmembers() if m.name in ("control", "./control")), None)
        if member is None:
            raise ManagedError("the package has no control file")
        text = archive.extractfile(member).read().decode("utf-8")
    fields = {}
    for line in text.splitlines():
        if line and not line[0].isspace() and ":" in line:
            key, _, value = line.partition(":")
            fields[key.strip()] = value.strip()
    return fields


def check_package(path, version, arch):
    with open(path, "rb") as handle:
        fields = control_fields(handle.read())
    problems = []
    if fields.get("Package") != PACKAGE:
        problems.append(f"is package {fields.get('Package')!r}, not {PACKAGE}")
    if fields.get("Version") != debian_version(version):
        problems.append(f"is version {fields.get('Version')!r}, not {debian_version(version)}")
    if fields.get("Architecture") != arch:
        problems.append(f"is for {fields.get('Architecture')!r}, not {arch}")
    return problems


def check_sbom(path):
    try:
        with open(path) as handle:
            document = json.load(handle)
    except (OSError, ValueError):
        return ["is not JSON"]
    if not isinstance(document, dict) or document.get("bomFormat") != "CycloneDX" or not document.get("specVersion"):
        return ["is not a CycloneDX SBOM"]
    if not document.get("components"):
        return ["lists no components"]
    return []


# ---- verify -----------------------------------------------------------------

def expected_assets(version):
    """Asset name -> (component id, role)."""
    names = {}
    for arch in ARCHITECTURES:
        component = f"managed-{arch}"
        for name, role in ((package_name(version, arch), "package"), (sbom_name(version, arch), "sbom")):
            names[name] = (component, role)
            names[bundle_name(name)] = (component, "provenance")
    names[INSTALLER] = ("managed-installer", "installer")
    names[bundle_name(INSTALLER)] = ("managed-installer", "provenance")
    return names


def verify(version, assets_dir, attestations):
    """Checks the Managed assets in a directory.

    Returns {"components": [verified ids], "problems": [{"id", "message"}]}.
    A component verifies only when all of its files are present and correct
    and each of them has a verified provenance attestation. The installer
    verifies only against packages that verify.
    """
    expected = expected_assets(version)
    problems = []
    by_component = {}
    for name, (component, _) in expected.items():
        by_component.setdefault(component, []).append(name)
    present = {name for name in expected if os.path.isfile(os.path.join(assets_dir, name))}

    def problem(component, message):
        problems.append({"id": component, "message": message})

    attested = {}
    if attestations is not None:
        if attestations.get("version") != version:
            problem("managed", "the attestation report is for another version")
        else:
            for item in attestations.get("subjects", []):
                if item.get("verified") is True and SHA256.fullmatch(item.get("sha256", "")):
                    attested[item.get("name")] = item["sha256"]
    for component, names in sorted(by_component.items()):
        missing = sorted(n for n in names if n not in present)
        if missing and len(missing) < len(names):
            problem(component, "incomplete build; missing " + ", ".join(missing))
        if missing:
            continue
        for name in sorted(names):
            role = expected[name][1]
            path = os.path.join(assets_dir, name)
            if role == "provenance":
                continue
            if attestations is None:
                problem(component, f"{name}: provenance was not verified")
            elif attested.get(name) != sha256_file(path):
                problem(component, f"{name}: no verified provenance attestation for these bytes")
            if role == "package":
                arch = component.split("-", 1)[1]
                try:
                    for message in check_package(path, version, arch):
                        problem(component, f"{name} {message}")
                except (ManagedError, OSError, tarfile.TarError, EOFError, lzma.LZMAError) as error:
                    problem(component, f"{name}: {error}")
            elif role == "sbom":
                for message in check_sbom(path):
                    problem(component, f"{name} {message}")
    installer = os.path.join(assets_dir, INSTALLER)
    if INSTALLER in present:
        try:
            with open(installer) as handle:
                values = stamped_values(handle.read())
            if values["TILECAST_VERSION"] != version:
                problem("managed-installer", f"the installer is stamped for {values['TILECAST_VERSION']}, not {version}")
            for arch in ARCHITECTURES:
                package = os.path.join(assets_dir, package_name(version, arch))
                stamped = values[f"TILECAST_PACKAGE_SHA256_{arch.upper()}"]
                if not os.path.isfile(package):
                    problem("managed-installer", f"the installer names a {arch} package this release does not carry")
                elif stamped != sha256_file(package):
                    problem("managed-installer", f"the installer names another {arch} package; it is stale")
        except (ManagedError, UnicodeDecodeError) as error:
            problem("managed-installer", str(error))
    broken = {item["id"] for item in problems}
    complete = [c for c, names in by_component.items() if all(n in present for n in names)]
    verified = sorted(c for c in complete if c not in broken and "managed" not in broken)
    # The installer is only as good as the packages it names.
    if "managed-installer" in verified and not all(f"managed-{a}" in verified for a in ARCHITECTURES):
        verified.remove("managed-installer")
        problem("managed-installer", "the packages the installer names do not verify")
    return {"version": version, "components": verified, "problems": problems}


# ---- attest -----------------------------------------------------------------

def attest(version, assets_dir, repo, source_digest, run=subprocess.run):
    """Verifies the provenance bundle of each Managed file with the GitHub CLI.

    The certificate must name supervisor-release.yml of this repository on
    main at the coordinated release commit, and the predicate must be SLSA
    provenance v1. Returns the report that
    `verify` consumes; a file whose bundle is missing or rejected is listed as
    not verified, with the reason."""
    if not re.fullmatch(r"[0-9a-f]{40}", source_digest or ""):
        raise ManagedError("attest requires the full release commit SHA")
    subjects = []
    for name, (_, role) in sorted(expected_assets(version).items()):
        if role == "provenance":
            continue
        path = os.path.join(assets_dir, name)
        if not os.path.isfile(path):
            continue
        bundle = os.path.join(assets_dir, bundle_name(name))
        item = {"name": name, "sha256": sha256_file(path), "verified": False}
        if not os.path.isfile(bundle):
            item["message"] = "no provenance bundle"
        else:
            result = run(
                ["gh", "attestation", "verify", path, "--bundle", bundle, "--repo", repo,
                 "--signer-workflow", f"{repo}/{SIGNER_WORKFLOW}", "--source-ref", "refs/heads/main",
                 "--source-digest", source_digest,
                 "--predicate-type", "https://slsa.dev/provenance/v1", "--deny-self-hosted-runners", "--format", "json"],
                capture_output=True, text=True,
            )
            if result.returncode == 0:
                # The reusable workflow alone is insufficient: a manual
                # dispatch of supervisor-release.yml is not a release.
                try:
                    verified = json.loads(result.stdout)
                    item["verified"] = any(
                        cert.get("buildConfigURI") == f"https://github.com/{repo}/.github/workflows/release.yml@refs/heads/main"
                        and cert.get("sourceRepositoryIdentifier") == "1298598207"
                        and cert.get("sourceRepositoryRef") == "refs/heads/main"
                        and cert.get("sourceRepositoryDigest") == source_digest
                        and cert.get("runnerEnvironment") == "github-hosted"
                        and cert.get("subjectAlternativeName") == f"https://github.com/{repo}/{SIGNER_WORKFLOW}@refs/heads/main"
                        for entry in verified
                        for cert in [entry["verificationResult"]["signature"]["certificate"]]
                    )
                except (ValueError, TypeError, KeyError):
                    item["verified"] = False
                if not item["verified"]:
                    item["message"] = "no provenance from the coordinated main release workflow"
            else:
                item["message"] = (result.stderr or result.stdout).strip()[-500:] or "verification failed"
        subjects.append(item)
    return {"version": version, "subjects": subjects}


# ---- command line -----------------------------------------------------------

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["stamp", "verify", "attest"])
    parser.add_argument("--version", required=True)
    parser.add_argument("--template", default=TEMPLATE)
    parser.add_argument("--packages")
    parser.add_argument("--assets")
    parser.add_argument("--attestations")
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", "gbyo/tilecast"))
    parser.add_argument("--source-digest")
    parser.add_argument("--out")
    args = parser.parse_args(argv)
    try:
        if args.command == "stamp":
            if not (args.packages and args.out):
                parser.error("stamp needs --packages and --out")
            digests = {}
            for arch in ARCHITECTURES:
                path = os.path.join(args.packages, package_name(args.version, arch))
                if not os.path.isfile(path):
                    raise ManagedError(f"{package_name(args.version, arch)} is missing")
                problems = check_package(path, args.version, arch)
                if problems:
                    raise ManagedError(f"{package_name(args.version, arch)} " + "; ".join(problems))
                digests[arch] = sha256_file(path)
            with open(args.template) as handle:
                text = stamp(handle.read(), args.version, digests)
            with open(args.out, "w") as handle:
                handle.write(text)
            os.chmod(args.out, 0o755)
            print(f"stamp: {args.out} installs {args.version} ({', '.join(f'{a} {d[:12]}' for a, d in digests.items())})")
        elif args.command == "attest":
            if not (args.assets and args.out and args.source_digest):
                parser.error("attest needs --assets, --source-digest and --out")
            report = attest(args.version, args.assets, args.repo, args.source_digest)
            with open(args.out, "w") as handle:
                json.dump(report, handle, indent=2, sort_keys=True)
                handle.write("\n")
            failed = [s for s in report["subjects"] if not s["verified"]]
            print(f"attest: {len(report['subjects']) - len(failed)} of {len(report['subjects'])} files verified")
            for item in failed:
                print(f"  {item['name']}: {item.get('message', '')}", file=sys.stderr)
        else:
            if not args.assets:
                parser.error("verify needs --assets")
            attestations = None
            if args.attestations:
                with open(args.attestations) as handle:
                    attestations = json.load(handle)
            report = verify(args.version, args.assets, attestations)
            print(json.dumps(report, indent=2, sort_keys=True))
            if report["problems"]:
                return 1
    except ManagedError as error:
        print(f"managed_release: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
