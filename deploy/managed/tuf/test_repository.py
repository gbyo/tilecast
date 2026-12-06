"""Disposable local keys; never use production secrets or a remote repository."""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.mldsa import MLDSA44PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from tuf.api.metadata import Metadata
from tuf.api.exceptions import UnsignedMetadataError, LengthOrHashMismatchError

import repository as repo


class RepositoryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
        self.keys = self.dir / "keys"
        self.state = self.dir / "state"
        self.anchor = self.dir / "root.json"
        self.rotations = self.dir / "rotations"
        self.updates = self.dir / "updates"
        self.password = b"disposable test passphrase"
        for name in ("root-1", "root-2", "root-3", "release", "online"):
            repo.keygen(self.keys, name, self.password if name.startswith("root-") else None)
        root = repo.root_metadata(self.keys)
        self.anchor.write_bytes(root.to_bytes())
        for name in ("root-1", "root-2"):
            repo.sign_root(self.anchor, self.keys / f"{name}.pem", self.password)
        repo.write_new(self.state / "metadata/1.root.json", self.anchor.read_bytes())
        self.release = self.secret("release")
        self.online = self.secret("online")
        self.fixture = repo.ROOT_DIR / "scripts/release/testdata/managed"
        shutil.copytree(self.fixture, self.updates)

    def secret(self, name):
        return (self.keys / f"{name}.pem").read_text()

    def stage(self, directory=None, updates=None, secret=None):
        return repo.stage_targets(directory or self.state, self.anchor, updates or self.updates,
                                  secret or self.release, self.rotations)

    def publish(self, directory=None, secret=None, candidate=True):
        repo.publish(directory or self.state, self.anchor, secret or self.online, candidate)

    def initial(self):
        self.stage()
        self.publish()
        repo.verify_tree(self.state, self.anchor)

    def checker(self, version="0.28.0", success=True, directory=None):
        if os.environ.get("TILECAST_TUF_GO_TEST") == "1":
            result = subprocess.run(["bash", "deploy/managed/tuf/check-local.sh", str(directory or self.state),
                                     version, str(self.anchor)], cwd=repo.ROOT_DIR, capture_output=True, text=True)
            self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)

    def test_initial_and_noop_renewal(self):
        self.initial()
        self.checker()
        stamp = (self.state / "metadata/timestamp.json").read_bytes()
        self.publish(candidate=False)
        self.assertEqual(stamp, (self.state / "metadata/timestamp.json").read_bytes())
        _, targets, snapshot, timestamp = repo.read_state(self.state, self.anchor, fresh=True)
        self.assertEqual((targets.signed.version, snapshot.signed.version, timestamp.signed.version), (1, 1, 1))

    @unittest.skipUnless(shutil.which("git"), "git required for publication test")
    def test_publication_and_renewal_push_without_rewriting_history(self):
        remote = self.dir / "remote.git"
        writer = self.dir / "writer"
        stale = self.dir / "stale"
        dispatch = self.dir / "dispatch.log"

        def git(*args, cwd=None):
            return subprocess.check_output(["git", *map(str, args)], cwd=cwd, text=True).strip()

        git("init", "--bare", "--initial-branch=managed-tuf", remote)
        git("config", "receive.denyNonFastForwards", "true", cwd=remote)
        git("config", "receive.denyDeletes", "true", cwd=remote)
        git("clone", remote, writer)
        shutil.copytree(self.state / "metadata", writer / "metadata")
        git("add", "metadata", cwd=writer)
        git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "Root", cwd=writer)
        git("push", "origin", "HEAD:refs/heads/managed-tuf", cwd=writer)
        initial = git("rev-parse", "HEAD", cwd=writer)
        git("clone", remote, stale)

        bin_dir = self.dir / "bin"
        bin_dir.mkdir()
        gh = bin_dir / "gh"
        gh.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$TUF_TEST_DISPATCH_LOG"\n')
        gh.chmod(0o700)
        env = {**os.environ, "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
               "TUF_TEST_DISPATCH_LOG": str(dispatch)}

        def push(checkout, success=True):
            result = subprocess.run(["bash", str(repo.ROOT_DIR / "deploy/managed/tuf/push.sh"),
                                     str(self.state), str(checkout)], env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)

        self.initial()
        push(writer)
        first = git("rev-parse", "managed-tuf", cwd=remote)
        self.assertEqual(git("rev-parse", f"{first}^", cwd=remote), initial)
        self.assertEqual(dispatch.read_text().splitlines(), ["workflow run docs-pages.yml --ref main"])

        stamp_path = self.state / "metadata/timestamp.json"
        stamp = Metadata.from_file(str(stamp_path))
        stamp.signed.expires = datetime.now(UTC) + timedelta(days=1)
        stamp.sign(repo.signer(repo.root_chain(self.state, self.anchor), "timestamp", self.online))
        stamp.to_file(str(stamp_path))
        self.publish(candidate=False)
        push(writer)
        renewed = git("rev-parse", "managed-tuf", cwd=remote)
        self.assertEqual(git("rev-parse", f"{renewed}^", cwd=remote), first)
        self.assertEqual(git("show", "managed-tuf:metadata/1.root.json", cwd=remote), self.anchor.read_text().strip())
        # The stale root-only checkout has a different parent even when it
        # attempts to push the same renewed metadata.
        push(stale, success=False)
        self.assertEqual(git("rev-parse", "managed-tuf", cwd=remote), renewed)
        self.assertEqual(len(dispatch.read_text().splitlines()), 2)
        push(writer)
        self.assertEqual(len(dispatch.read_text().splitlines()), 2)

    def test_post_quantum_metadata_and_client_limits(self):
        self.initial()
        root, targets, snapshot, stamp = repo.read_state(self.state, self.anchor, fresh=True)
        self.assertEqual(len(root.signed.keys), 5)
        for key in root.signed.keys.values():
            self.assertEqual((key.keytype, key.scheme), ("ml-dsa", "ml-dsa-65/1"))
            self.assertTrue(key.keyval["public"].startswith("-----BEGIN PUBLIC KEY-----"))
        for metadata, count in ((root, 2), (targets, 1), (snapshot, 1), (stamp, 1)):
            self.assertEqual(len(metadata.signatures), count)
            for signature in metadata.signatures.values():
                self.assertEqual(len(bytes.fromhex(signature.signature)), 3309)
        # Retain go-tuf's existing bounded downloads, including timestamp.
        for name, limit in (("1.root.json", 512000), ("1.targets.json", 5000000),
                            ("1.snapshot.json", 2000000), ("timestamp.json", 16384)):
            self.assertLess((self.state / "metadata" / name).stat().st_size, limit)
        self.checker()

    def test_non_policy_keys_are_refused(self):
        path = self.keys / "release.pub.pem"
        original = path.read_bytes()
        for private in (Ed25519PrivateKey.generate(), MLDSA44PrivateKey.generate()):
            with self.subTest(key=type(private).__name__):
                path.write_bytes(private.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo))
                with self.assertRaisesRegex(ValueError, "ML-DSA-65 TAP 21"):
                    repo.root_metadata(self.keys)
        path.write_bytes(original)
        root = Metadata.from_file(str(self.anchor))
        key = root.signed.keys[root.signed.roles["targets"].keyids[0]]
        key.scheme = "ml-dsa-44/1"
        with self.assertRaisesRegex(ValueError, "ML-DSA-65 TAP 21"):
            repo.validate_root(root)

    def test_tampered_post_quantum_signature_fails_in_both_clients(self):
        self.initial()
        path = self.state / "metadata/timestamp.json"
        doc = json.loads(path.read_bytes())
        signature = doc["signatures"][0]
        signature["sig"] = ("0" if signature["sig"][0] != "0" else "1") + signature["sig"][1:]
        path.write_text(json.dumps(doc))
        with self.assertRaises(UnsignedMetadataError):
            repo.verify_tree(self.state, self.anchor)
        self.checker(success=False)

    def test_root_threshold_and_separation(self):
        root = repo.root_metadata(self.keys)
        path = self.dir / "unsigned.json"
        path.write_bytes(root.to_bytes())
        repo.sign_root(path, self.keys / "root-1.pem", self.password)
        with self.assertRaises(UnsignedMetadataError):
            repo.validate_root(Metadata.from_file(str(path)))
        with self.assertRaisesRegex(ValueError, "not authorized"):
            self.stage(secret=self.online)
        # No key can be overwritten accidentally.
        with self.assertRaises(FileExistsError):
            repo.keygen(self.keys, "root-1", self.password)
        # A release key cannot create valid freshness metadata.
        self.stage()
        with self.assertRaisesRegex(ValueError, "not authorized"):
            self.publish(secret=self.release)

    def test_tampered_target_fails_in_both_clients(self):
        self.initial()
        target = next((self.state / "targets/releases").iterdir())
        target.write_bytes(b"{}")
        with self.assertRaises(LengthOrHashMismatchError):
            repo.verify_tree(self.state, self.anchor)
        self.checker(success=False)

    def test_inventory_cannot_be_rewritten_or_channel_rolled_back(self):
        self.initial()
        path = self.updates / "releases/0.28.0.json"
        data = json.loads(path.read_bytes())
        data["commit"] = "a" * 40
        path.write_text(json.dumps(data))
        with self.assertRaises(LengthOrHashMismatchError):
            self.stage()
        shutil.rmtree(self.updates)
        self.updates.mkdir()
        path = self.updates / "channels/stable.json"
        path.parent.mkdir()
        path.write_text(json.dumps({"schemaVersion": 1, "channel": "stable", "version": "0.27.0"}))
        with self.assertRaisesRegex(ValueError, "never go backwards"):
            self.stage()

    def test_release_approval_does_not_block_freshness(self):
        self.initial()
        candidate = self.dir / "candidate"
        shutil.copytree(self.state, candidate)
        self.stage(candidate)
        # A separate freshness run has already advanced the timestamp.
        stamp_path = self.state / "metadata/timestamp.json"
        stamp = Metadata.from_file(str(stamp_path))
        root = repo.root_chain(self.state, self.anchor)
        stamp.signed.expires = datetime.now(UTC) + timedelta(days=1)
        stamp.sign(repo.signer(root, "timestamp", self.online))
        stamp.to_file(str(stamp_path))
        self.publish(candidate=False)
        repo.merge_candidate(self.state, candidate, self.anchor)
        self.publish()
        _, targets, snapshot, timestamp = repo.read_state(self.state, self.anchor)
        self.assertEqual((targets.signed.version, snapshot.signed.version, timestamp.signed.version), (2, 2, 3))
        with self.assertRaisesRegex(ValueError, "stale"):
            repo.merge_candidate(self.state, candidate, self.anchor)
        self.checker()

    def test_rotate_both_online_keys_and_one_lost_root(self):
        self.initial()
        # One root key is lost and BOTH Actions secrets are lost.
        for name in ("root-1", "release", "online"):
            for suffix in (".pem", ".pub.pem"):
                (self.keys / (name + suffix)).unlink()
            repo.keygen(self.keys, name, self.password if name.startswith("root-") else None)
        self.rotations.mkdir()
        path = self.rotations / "2.root.json"
        path.write_bytes(repo.root_metadata(self.keys, 2).to_bytes())
        for name in ("root-2", "root-3"):
            repo.sign_root(path, self.keys / f"{name}.pem", self.password)
        candidate = self.dir / "candidate"
        shutil.copytree(self.state, candidate)
        self.stage(candidate, secret=self.secret("release"))
        repo.merge_candidate(self.state, candidate, self.anchor)
        self.publish(secret=self.secret("online"))
        root, targets, snapshot, stamp = repo.read_state(self.state, self.anchor, fresh=True)
        self.assertEqual(root.signed.version, 2)
        self.assertEqual((targets.signed.version, snapshot.signed.version, stamp.signed.version), (2, 2, 2))
        self.assertTrue((self.state / "metadata/1.root.json").is_file())
        published = self.dir / "pages"
        repo.export_publication(self.state, self.anchor, published)
        self.assertTrue((published / "metadata/1.root.json").is_file())
        self.assertTrue((published / "metadata/2.root.json").is_file())
        self.checker(directory=published)
        with self.assertRaisesRegex(ValueError, "not authorized"):
            repo.signer(root, "targets", self.release)
        self.checker()

    def test_disallows_unauthenticated_root_rotation(self):
        self.initial()
        for name in ("root-1", "root-2", "root-3"):
            for suffix in (".pem", ".pub.pem"):
                (self.keys / (name + suffix)).unlink()
            repo.keygen(self.keys, name, self.password)
        self.rotations.mkdir()
        path = self.rotations / "2.root.json"
        path.write_bytes(repo.root_metadata(self.keys, 2).to_bytes())
        for name in ("root-1", "root-2"):
            repo.sign_root(path, self.keys / f"{name}.pem", self.password)
        with self.assertRaises(UnsignedMetadataError):
            self.stage()

    def test_unexpected_files_never_publish(self):
        self.initial()
        (self.state / "private.pem").write_text("unexpected")
        with self.assertRaisesRegex(ValueError, "unexpected publication"):
            repo.verify_tree(self.state, self.anchor)

    def test_pages_exports_only_authenticated_current_chain(self):
        self.initial()
        self.stage()
        self.publish()
        # A branch writer can add valid-looking but unreferenced JSON with
        # no trusted signature. Do not let these files reach the official site.
        for role in ("snapshot", "targets"):
            forged = Metadata.from_file(str(self.state / f"metadata/2.{role}.json"))
            forged.signed.version = 999
            forged.signatures.clear()
            forged.to_file(str(self.state / f"metadata/999.{role}.json"))
        forged_target = self.state / f"targets/releases/{'a' * 64}.99.0.0.json"
        forged_target.write_text('{"untrusted":true}')
        published = self.dir / "pages"
        repo.export_publication(self.state, self.anchor, published)
        _, targets, snap, _ = repo.read_state(self.state, self.anchor, fresh=True)
        expected = {"metadata/1.root.json", "metadata/timestamp.json",
                    f"metadata/{snap.signed.version}.snapshot.json",
                    f"metadata/{targets.signed.version}.targets.json"}
        expected.update(f"targets/{target.get_prefixed_paths()[0]}"
                        for target in targets.signed.targets.values())
        actual = {p.relative_to(published).as_posix()
                  for p in published.rglob("*") if p.is_file()}
        self.assertEqual(actual, expected)
        self.assertTrue(forged_target.is_file())  # archive is unchanged
        self.checker(directory=published)
        with self.assertRaises(FileExistsError):
            repo.export_publication(self.state, self.anchor, published)

    def test_pages_rejects_tampered_referenced_target(self):
        self.initial()
        next((self.state / "targets/releases").iterdir()).write_text("{}")
        with self.assertRaises(LengthOrHashMismatchError):
            repo.export_publication(self.state, self.anchor, self.dir / "pages")
        self.assertFalse((self.dir / "pages").exists())

    def test_missing_state_never_bootstraps_silently(self):
        self.initial()
        (self.state / "metadata/timestamp.json").unlink()
        with self.assertRaisesRegex(ValueError, "incomplete existing state"):
            repo.read_state(self.state, self.anchor)


if __name__ == "__main__":
    unittest.main()
