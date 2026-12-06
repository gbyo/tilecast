"""Tilecast's static TUF repository publisher.

All signature, canonicalization, and target/metadata hashing operations use
python-tuf and securesystemslib. This tool never stores private keys in the
repository, and does not publish: the workflow commits the validated result.
"""
import argparse
import getpass
import json
import os
import re
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.mldsa import MLDSA65PrivateKey
from cryptography.hazmat.primitives.serialization import (
    BestAvailableEncryption, Encoding, NoEncryption, PrivateFormat, PublicFormat,
    load_pem_private_key, load_pem_public_key,
)
from securesystemslib.signer import CryptoSigner, SSlibKey, KEY_TYPE_MLDSA, MLDSA_65_1
from tuf.api.metadata import Metadata, Root, Role, Targets, Snapshot, Timestamp, TargetFile, MetaFile

POLICY = json.loads(Path(__file__).with_name("roles.json").read_text())
ROLES = POLICY["roles"]
ROOT_DIR = Path(__file__).resolve().parents[3]
ANCHOR = ROOT_DIR / "apps/supervisor/internal/release/trust/root.json"
ROTATIONS = Path(__file__).with_name("roots")
ROLE_NAMES = ("root", "targets", "snapshot", "timestamp")
NAME = re.compile(r"(?:channels/(?:stable|beta)|releases/[0-9]+\.[0-9]+\.[0-9]+(?:-beta\.[0-9]+)?)\.json")
METADATA_NAME = re.compile(r"(?:[1-9][0-9]*\.(?:root|targets|snapshot)|timestamp)\.json")
HASHED_NAME = re.compile(r"(?:channels/[0-9a-f]{64}\.(?:stable|beta)|releases/[0-9a-f]{64}\.[0-9]+\.[0-9]+\.[0-9]+(?:-beta\.[0-9]+)?)\.json")


def expires(role):
    return datetime.now(UTC) + timedelta(days=ROLES[role]["expiryDays"])


def keygen(directory, name, password):
    directory = directory.resolve()
    if directory.is_relative_to(ROOT_DIR):
        raise ValueError("key directory must be outside the repository")
    if name not in ("root-1", "root-2", "root-3", "release", "online"):
        raise ValueError("unknown key name")
    if name.startswith("root-") != bool(password):
        raise ValueError("only offline root keys use encryption")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if any((directory / (name + suffix)).exists() for suffix in (".pem", ".pub.pem")):
        raise FileExistsError("key already exists")
    private = MLDSA65PrivateKey.generate()
    encryption = BestAvailableEncryption(password) if password else NoEncryption()
    # Never overwrite any key, including during recovery.
    for filename, data in (
        (name + ".pem", private.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, encryption)),
        (name + ".pub.pem", private.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo)),
    ):
        with os.fdopen(
            os.open(directory / filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb"
        ) as handle:
            handle.write(data)


def public(path):
    return SSlibKey.from_crypto(load_pem_public_key(path.read_bytes()))


def managed_key(key):
    return (key.keytype, key.scheme) == (KEY_TYPE_MLDSA, MLDSA_65_1)


def root_metadata(public_dir, version=1):
    root_keys = [public(public_dir / f"root-{i}.pub.pem") for i in range(1, 4)]
    release, online = (public(public_dir / f"{role}.pub.pem") for role in ("release", "online"))
    keys = root_keys + [release, online]
    if len({k.keyid for k in keys}) != 5 or not all(map(managed_key, keys)):
        raise ValueError("five distinct ML-DSA-65 TAP 21 keys are required")
    return Metadata(Root(version=version, expires=expires("root"), consistent_snapshot=True,
                         keys={k.keyid: k for k in keys}, roles={
                             "root": Role([k.keyid for k in root_keys], 2),
                             "targets": Role([release.keyid], 1),
                             "snapshot": Role([online.keyid], 1),
                             "timestamp": Role([online.keyid], 1),
                         }))


def authenticate(root, role, md):
    root.signed.verify_delegate(role, md.signed_bytes, md.signatures)


def validate_root(md):
    root = md.signed
    if not isinstance(root, Root) or not root.consistent_snapshot or set(root.roles) != set(ROLE_NAMES):
        raise ValueError("invalid root topology")
    for role in ROLE_NAMES:
        expected = ROLES[role]
        actual = root.roles[role]
        if len(set(actual.keyids)) != expected["signers"] or len(actual.keyids) != expected["signers"] or actual.threshold != expected["threshold"]:
            raise ValueError(f"incorrect {role} key count or threshold")
    roots, release, online = (set(root.roles[r].keyids) for r in ("root", "targets", "snapshot"))
    if online != set(root.roles["timestamp"].keyids) or len(roots | release | online) != 5:
        raise ValueError("root, release and freshness keys must be separate")
    if not all(map(managed_key, root.keys.values())) or set(root.keys) != roots | release | online:
        raise ValueError("unexpected keys in root: ML-DSA-65 TAP 21 required")
    if len({key.keyval["public"] for key in root.keys.values()}) != 5:
        raise ValueError("distinct public keys required")
    authenticate(md, "root", md)


def sign_root(path, key_path, password):
    if key_path.resolve().is_relative_to(ROOT_DIR) or not password:
        raise ValueError("use an encrypted offline root key outside the checkout")
    md = Metadata.from_file(str(path))
    key = load_pem_private_key(key_path.read_bytes(), password)
    md.sign(CryptoSigner(key), append=True)
    md.to_file(str(path))


def root_chain(state, anchor):
    """Authenticate consecutive roots from the embedded anchor, not from CI."""
    root = Metadata.from_file(str(anchor))
    validate_root(root)
    original = root
    # Never accept a missing or rewritten anchor or root-history gap.
    stored = state / "metadata" / f"{root.signed.version}.root.json"
    if stored.exists():
        if stored.read_bytes() != anchor.read_bytes():
            raise ValueError("stored anchor differs from the embedded anchor")
    else:
        raise ValueError("missing stored anchor; explicitly bootstrap the metadata branch")
    histories = sorted((state / "metadata").glob("*.root.json"),
                       key=lambda p: int(p.name.split(".")[0]))
    for path in histories:
        version = int(path.name.split(".")[0])
        if version <= root.signed.version:
            if version != original.signed.version:
                raise ValueError("unexpected historical root")
            continue
        md = Metadata.from_file(str(path))
        if version != root.signed.version + 1 or md.signed.version != version:
            raise ValueError("nonconsecutive root rotation")
        authenticate(root, "root", md)
        validate_root(md)
        root = md
    return root


def require_fresh(md):
    if md.signed.is_expired():
        raise ValueError(f"{md.signed.type} metadata expired")


def read_state(state, anchor, *, fresh=False):
    validate_layout(state)
    root = root_chain(state, anchor)
    stamp_path = state / "metadata/timestamp.json"
    if not stamp_path.exists():
        if set(p.name for p in (state / "metadata").iterdir()) != {f"{root.signed.version}.root.json"} or (state / "targets").exists():
            raise ValueError("incomplete existing state; restore the metadata branch, do not reset")
        return root, None, None, None
    stamp = Metadata.from_file(str(stamp_path))
    if not isinstance(stamp.signed, Timestamp):
        raise ValueError("unexpected timestamp type")
    authenticate(root, "timestamp", stamp)
    snapshot_data = (state / "metadata" / f"{stamp.signed.snapshot_meta.version}.snapshot.json").read_bytes()
    stamp.signed.snapshot_meta.verify_length_and_hashes(snapshot_data)
    snap = Metadata.from_bytes(snapshot_data)
    authenticate(root, "snapshot", snap)
    if snap.signed.version != stamp.signed.snapshot_meta.version or set(snap.signed.meta) != {"targets.json"}:
        raise ValueError("unexpected snapshot")
    targets_meta = snap.signed.meta["targets.json"]
    targets_data = (state / "metadata" / f"{targets_meta.version}.targets.json").read_bytes()
    targets_meta.verify_length_and_hashes(targets_data)
    targets = Metadata.from_bytes(targets_data)
    authenticate(root, "targets", targets)
    if targets.signed.version != targets_meta.version or targets.signed.delegations is not None:
        raise ValueError("unexpected targets metadata")
    for name, target in targets.signed.targets.items():
        if not NAME.fullmatch(name) or set(target.hashes) != {"sha256"}:
            raise ValueError("unexpected target path or digest")
        target.verify_length_and_hashes((state / "targets" / target.get_prefixed_paths()[0]).read_bytes())
    if fresh:
        for md in (root, stamp, snap, targets):
            require_fresh(md)
    return root, targets, snap, stamp


def signer(root, role, secret):
    private = load_pem_private_key(secret.encode(), None)
    result = CryptoSigner(private)
    if result.public_key.keyid not in root.signed.roles[role].keyids:
        raise ValueError(f"CI signing key is not authorized for {role}")
    return result


def write_new(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.read_bytes() != data:
            raise ValueError(f"would rewrite immutable file {path.name}")
    else:
        path.write_bytes(data)


def version_code(version):
    # Reuse the coordinated release's ordering, not lexicographic sorting.
    sys.path.insert(0, str(ROOT_DIR / "scripts/release"))
    import release_version
    return release_version.parse_tag("v" + version).code


def stage_targets(state, anchor, updates, secret, rotations=ROTATIONS):
    """Stage a candidate (no snapshot or timestamp signing key available)."""
    root, previous, _, _ = read_state(state, anchor)
    # Root rotations are threshold-signed offline, reviewed on main, and
    # published in the same atomic commit as metadata signed by the new keys.
    for path in sorted(rotations.glob("*.root.json"), key=lambda p: int(p.name.split(".")[0])):
        md = Metadata.from_file(str(path))
        version = md.signed.version
        if path.name != f"{version}.root.json":
            raise ValueError("root filename/version mismatch")
        if version <= root.signed.version:
            if (state / "metadata" / path.name).read_bytes() != path.read_bytes():
                raise ValueError("cannot replace published root history")
            continue
        if version != root.signed.version + 1:
            raise ValueError("root rotation must be consecutive")
        authenticate(root, "root", md)
        validate_root(md)
        write_new(state / "metadata" / path.name, path.read_bytes())
        root = md
    require_fresh(root)
    release_signer = signer(root, "targets", secret)
    targets = dict(previous.signed.targets) if previous else {}
    for path in sorted(updates.rglob("*")):
        if path.is_dir():
            continue
        name = path.relative_to(updates).as_posix()
        if not NAME.fullmatch(name) or path.is_symlink():
            raise ValueError("unexpected update file")
        data = path.read_bytes()
        doc = json.loads(data)
        if name.startswith("releases/"):
            if name != f"releases/{doc['version']}.json":
                raise ValueError("inventory name/version mismatch")
            if name in targets:
                targets[name].verify_length_and_hashes(data)  # immutable
        else:
            if doc["channel"] != name.removeprefix("channels/").removesuffix(".json"):
                raise ValueError("channel name mismatch")
            if doc["channel"] == "stable" and "-beta." in doc["version"]:
                raise ValueError("stable cannot offer a beta")
            if name in targets:
                old = json.loads((state / "targets" / targets[name].get_prefixed_paths()[0]).read_bytes())
                if version_code(doc["version"]) < version_code(old["version"]):
                    raise ValueError("channel must never go backwards")
        target = TargetFile.from_data(name, data, ["sha256"])
        write_new(state / "targets" / target.get_prefixed_paths()[0], data)
        targets[name] = target
    if not targets:
        raise ValueError("the first publication must contain a release")
    for name, target in targets.items():
        if name.startswith("channels/"):
            doc = json.loads((state / "targets" / target.get_prefixed_paths()[0]).read_bytes())
            if f"releases/{doc['version']}.json" not in targets:
                raise ValueError("channel names an unlisted release")
    md = Metadata(Targets(version=previous.signed.version + 1 if previous else 1,
                          expires=expires("targets"), targets=targets))
    md.sign(release_signer)
    authenticate(root, "targets", md)
    write_new(state / "metadata" / f"{md.signed.version}.targets.json", md.to_bytes())
    return md


def merge_candidate(state, candidate, anchor):
    """Carry an approved targets revision onto the latest freshness commit.

    A pending GitHub approval never locks timestamp renewal. If another
    release or root rotation won the race, refuse the stale candidate.
    """
    old_root, old_targets, _, _ = read_state(state, anchor)
    validate_layout(candidate)
    new_root = root_chain(candidate, anchor)
    for path in sorted((candidate / "metadata").glob("*.root.json")):
        write_new(state / "metadata" / path.name, path.read_bytes())
    if root_chain(state, anchor).signed.version != new_root.signed.version or new_root.signed.version < old_root.signed.version:
        raise ValueError("candidate root is stale")
    version = old_targets.signed.version + 1 if old_targets else 1
    path = candidate / "metadata" / f"{version}.targets.json"
    if not path.is_file():
        raise ValueError("candidate is stale; another release was published")
    md = Metadata.from_file(str(path))
    if md.signed.version != version or not isinstance(md.signed, Targets) or md.signed.delegations is not None:
        raise ValueError("unexpected candidate metadata")
    # Candidate must have exactly one new targets revision; an old revision
    # is never accepted as a new release even if it is correctly signed.
    if max(int(p.name.split(".")[0]) for p in (candidate / "metadata").glob("*.targets.json")) != version:
        raise ValueError("candidate targets revision is stale or skipped")
    authenticate(new_root, "targets", md)
    require_fresh(md)
    if old_targets:
        for name, old in old_targets.signed.targets.items():
            new = md.signed.targets.get(name)
            if new is None or (name.startswith("releases/") and new != old):
                raise ValueError("candidate removes or rewrites an immutable inventory")
    for name, target in md.signed.targets.items():
        if not NAME.fullmatch(name) or set(target.hashes) != {"sha256"}:
            raise ValueError("invalid candidate target path")
        relative = target.get_prefixed_paths()[0]
        data = (candidate / "targets" / relative).read_bytes()
        target.verify_length_and_hashes(data)
        if old_targets and name.startswith("channels/") and name in old_targets.signed.targets:
            old = old_targets.signed.targets[name]
            old_doc = json.loads((state / "targets" / old.get_prefixed_paths()[0]).read_bytes())
            if version_code(json.loads(data)["version"]) < version_code(old_doc["version"]):
                raise ValueError("candidate moves channel backwards")
        write_new(state / "targets" / relative, data)
    write_new(state / "metadata" / path.name, path.read_bytes())


def publish(state, anchor, secret, candidate=False):
    """Refresh snapshot and timestamp. Never signs or changes a target."""
    validate_layout(state)
    root = root_chain(state, anchor)
    require_fresh(root)
    # Candidates have already been checked against the previous state by the
    # approved targets job. Verify their new root and targets signatures here.
    files = sorted((state / "metadata").glob("*.targets.json"), key=lambda p: int(p.name.split(".")[0]))
    if not files:
        raise ValueError("no signed targets; publish the first release")
    if not candidate:
        root, targets, snap, stamp = read_state(state, anchor)
        if targets is None:
            raise ValueError("no published targets")
        if files[-1].name != f"{targets.signed.version}.targets.json":
            raise ValueError("unexpected unpublished target metadata")
    else:
        targets = Metadata.from_file(str(files[-1]))
        stamp_path = state / "metadata/timestamp.json"
        stamp = Metadata.from_file(str(stamp_path)) if stamp_path.exists() else None
        snap = Metadata.from_file(str(state / "metadata" / f"{stamp.signed.snapshot_meta.version}.snapshot.json")) if stamp else None
        # Version increments must remain monotonic even across key rotations.
        if targets.signed.version != (snap.signed.meta["targets.json"].version + 1 if snap else 1):
            raise ValueError("candidate targets skipped or reused a version")
    authenticate(root, "targets", targets)
    require_fresh(targets)
    # Only renew when due, unless a new targets version has been approved.
    now = datetime.now(UTC)
    if not candidate and all(md.signed.expires - now > timedelta(days=ROLES[role]["signingPeriodDays"])
                             for role, md in (("snapshot", snap), ("timestamp", stamp))):
        return
    # If only timestamp is due, reuse the exact existing snapshot.
    if candidate or snap.signed.expires - now <= timedelta(days=ROLES["snapshot"]["signingPeriodDays"]):
        snap = Metadata(Snapshot(version=snap.signed.version + 1 if snap else 1, expires=expires("snapshot"),
                                 meta={"targets.json": MetaFile.from_data(targets.signed.version, files[-1].read_bytes(), ["sha256"])}))
        snap.sign(signer(root, "snapshot", secret))
        write_new(state / "metadata" / f"{snap.signed.version}.snapshot.json", snap.to_bytes())
    snap_data = (state / "metadata" / f"{snap.signed.version}.snapshot.json").read_bytes()
    timestamp = Metadata(Timestamp(version=stamp.signed.version + 1 if stamp else 1, expires=expires("timestamp"),
                                   snapshot_meta=MetaFile.from_data(snap.signed.version, snap_data, ["sha256"])))
    timestamp.sign(signer(root, "timestamp", secret))
    (state / "metadata/timestamp.json").write_bytes(timestamp.to_bytes())
    read_state(state, anchor, fresh=True)


def validate_layout(state):
    """Reject untrusted paths before reading or writing any metadata."""
    for path in state.rglob("*"):
        rel = path.relative_to(state).as_posix()
        if path.is_symlink():
            raise ValueError("symlink in publication")
        if path.is_dir():
            if rel not in {"metadata", "targets", "targets/channels", "targets/releases"}:
                raise ValueError(f"unexpected publication directory {rel}")
        elif rel.startswith("metadata/"):
            if not METADATA_NAME.fullmatch(rel.removeprefix("metadata/")):
                raise ValueError("unexpected metadata file")
            Metadata.from_file(str(path))
        elif rel.startswith("targets/"):
            if not HASHED_NAME.fullmatch(rel.removeprefix("targets/")):
                raise ValueError("unexpected target file")
            json.loads(path.read_bytes())
        else:
            raise ValueError("unexpected publication file")


def verified_publication(state, anchor):
    """Return only the authenticated, current TUF metadata chain."""
    root, targets, snap, stamp = read_state(state, anchor, fresh=True)
    if targets is None:
        raise ValueError("no published metadata")
    if not any(name.startswith("channels/") for name in targets.signed.targets):
        raise ValueError("no advertised channel")
    return root, targets, snap, stamp


def verify_tree(state, anchor):
    """Verify the public static repository and its authenticated state."""
    return verified_publication(state, anchor)[0]


def export_publication(state, anchor, out):
    """Export a fresh allowlist, never copy an untrusted branch to Pages.

    The archive retains historical revisions for recovery. Only roots in the
    authenticated root chain, the current timestamp, its exact snapshot and
    targets, and the targets authenticated by that chain are public.
    """
    root, targets, snap, _ = verified_publication(state, anchor)
    first_root = Metadata.from_file(str(anchor)).signed.version
    files = {f"metadata/{version}.root.json"
             for version in range(first_root, root.signed.version + 1)}
    files.update({"metadata/timestamp.json",
                  f"metadata/{snap.signed.version}.snapshot.json",
                  f"metadata/{targets.signed.version}.targets.json"})
    files.update(f"targets/{target.get_prefixed_paths()[0]}"
                 for target in targets.signed.targets.values())
    # Never overlay an existing deployment directory.
    out.mkdir(parents=True, exist_ok=False)
    for name in sorted(files):
        write_new(out / name, (state / name).read_bytes())
    verify_tree(out, anchor)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    gen = sub.add_parser("keygen")
    gen.add_argument("directory", type=Path)
    gen.add_argument("name")
    make = sub.add_parser("root")
    make.add_argument("public_dir", type=Path)
    make.add_argument("output", type=Path)
    make.add_argument("--previous", type=Path)
    verify_root = sub.add_parser("verify-root")
    verify_root.add_argument("root", type=Path)
    sign = sub.add_parser("sign-root")
    sign.add_argument("root", type=Path)
    sign.add_argument("key", type=Path)
    for name in ("stage", "merge", "publish", "verify", "due", "export"):
        cmd = sub.add_parser(name)
        cmd.add_argument("state", type=Path)
        cmd.add_argument("--anchor", type=Path, default=ANCHOR)
        if name == "stage":
            cmd.add_argument("updates", type=Path)
        elif name == "merge":
            cmd.add_argument("candidate", type=Path)
        elif name == "publish":
            cmd.add_argument("--candidate", action="store_true")
        elif name == "export":
            cmd.add_argument("out", type=Path)
    args = parser.parse_args()
    if args.cmd == "keygen":
        secret = None
        if args.name.startswith("root-"):
            secret = getpass.getpass("Offline root key passphrase: ").encode()
            if secret != getpass.getpass("Confirm: ").encode():
                parser.error("passphrases differ")
        keygen(args.directory, args.name, secret)
    elif args.cmd == "root":
        version = Metadata.from_file(str(args.previous)).signed.version + 1 if args.previous else 1
        write_new(args.output, root_metadata(args.public_dir, version).to_bytes())
    elif args.cmd == "sign-root":
        sign_root(args.root, args.key, getpass.getpass("Offline root key passphrase: ").encode())
    elif args.cmd == "verify-root":
        validate_root(Metadata.from_file(str(args.root)))
    elif args.cmd == "stage":
        stage_targets(args.state, args.anchor, args.updates, os.environ["TUF_RELEASE_PRIVATE_KEY"])
    elif args.cmd == "merge":
        merge_candidate(args.state, args.candidate, args.anchor)
    elif args.cmd == "due":
        root, targets, _, _ = read_state(args.state, args.anchor)
        # Root ceremony is NOT automated. Warn early, before the monitor's
        # last-resort expiry warning.
        for role, md in (("root", root), ("targets", targets)):
            if md and md.signed.expires - datetime.now(UTC) <= timedelta(days=ROLES[role]["signingPeriodDays"]):
                print(f"::warning::{role} renewal is due (expires {md.signed.expires})")
        print("true" if targets and targets.signed.expires - datetime.now(UTC) <= timedelta(days=ROLES["targets"]["signingPeriodDays"]) else "false")
    elif args.cmd == "publish":
        publish(args.state, args.anchor, os.environ["TUF_ONLINE_PRIVATE_KEY"], args.candidate)
        verify_tree(args.state, args.anchor)
    elif args.cmd == "export":
        export_publication(args.state, args.anchor, args.out)
    else:
        verify_tree(args.state, args.anchor)


if __name__ == "__main__":
    main()
