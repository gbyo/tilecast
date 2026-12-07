import hashlib
import json
import os
import shutil
import tempfile
import unittest

import managed_inventory as mi
from release_assemble import inherited_entry

COMMIT = "0123456789abcdef0123456789abcdef01234567"
DIGEST = "sha256:" + "a" * 64
FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "testdata", "managed")


def release(version="0.28.0", channel="stable", **server):
    component = {"id": "server", "status": "available", "image": "ghcr.io/gbyo/tilecast-server", "digest": DIGEST}
    component.update(server)
    managed = []
    for arch in ("amd64", "arm64"):
        name = f"tilecast-supervisor_{version}_{arch}.deb"
        managed.append({"id": f"managed-{arch}", "group": "managed", "status": "available", "origin": "built",
                        "assets": [{"name": name, "role": "package",
                                    "sha256": hashlib.sha256(f"package {version} {arch}".encode()).hexdigest()}]})
    return {"version": version, "channel": channel, "commit": COMMIT, "repository": "gbyo/tilecast",
            "components": [component] + managed}


class ManagedInventory(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.root, ignore_errors=True))
        with open(mi.MANAGED) as handle:
            self.managed = json.load(handle)

    def packages(self, version="0.28.0", arches=("amd64", "arm64")):
        directory = os.path.join(self.root, "packages-" + version)
        os.makedirs(directory, exist_ok=True)
        for arch in arches:
            with open(os.path.join(directory, f"tilecast-supervisor_{version}_{arch}.deb"), "wb") as handle:
                handle.write(f"package {version} {arch}".encode())
        return directory

    def tampered(self):
        directory = self.packages()
        with open(os.path.join(directory, "tilecast-supervisor_0.28.0_amd64.deb"), "ab") as handle:
            handle.write(b"tampered")
        return directory

    def test_matches_the_cross_language_fixture(self):
        targets = mi.build(release(), self.managed, self.packages(), ["linux/amd64"], ["stable", "beta"])
        out = os.path.join(self.root, "out")
        mi.write(targets, out)
        for name in ("releases/0.28.0.json", "channels/stable.json", "channels/beta.json"):
            with open(os.path.join(out, name)) as produced, open(os.path.join(FIXTURE, name)) as fixture:
                self.assertEqual(json.load(produced), json.load(fixture), name)

    def test_refusals(self):
        cases = {
            "unavailable server": lambda: mi.build(release(status="unavailable"), self.managed, self.packages(), ["linux/amd64"], []),
            "tag instead of digest": lambda: mi.build(release(digest="stable"), self.managed, self.packages(), ["linux/amd64"], []),
            "beta moves stable": lambda: mi.build(release("0.29.0-beta.1", "beta"), self.managed, self.packages("0.29.0-beta.1"), ["linux/amd64"], ["stable"]),
            "wrong channel": lambda: mi.build(release("0.29.0-beta.1", "stable"), self.managed, self.packages("0.29.0-beta.1"), ["linux/amd64"], []),
            "no packages": lambda: mi.build(release(), self.managed, os.path.join(self.root, "empty"), ["linux/amd64"], []),
            "unknown platform": lambda: mi.build(release(), self.managed, self.packages(), ["linux/riscv64"], []),
            "empty platforms": lambda: mi.build(release(), self.managed, self.packages(), [], ["stable"]),
            "disjoint package": lambda: mi.build(release("0.29.0"), self.managed, self.packages("0.29.0", ("arm64",)), ["linux/amd64"], ["stable"]),
            "disjoint postgres": lambda: mi.build(release(), {**self.managed, "services": {"postgres": {**self.managed["services"]["postgres"], "platforms": ["linux/arm64"]}}}, self.packages(), ["linux/amd64"], ["stable"]),
            "missing inherited commit": lambda: mi.build(release(origin="inherited"), self.managed, self.packages(), ["linux/amd64"], []),
            "development version": lambda: mi.build(release("0.25.0"), self.managed, self.packages("0.25.0"), ["linux/amd64"], []),
            "unapproved proxy repository": lambda: mi.build(release(), {**self.managed, "services": {**self.managed["services"], "proxy": {"image": "docker.io/example/caddy:2@sha256:" + "a" * 64, "platforms": ["linux/amd64"]}}}, self.packages(), ["linux/amd64"], []),
            "mutable tunnel tag": lambda: mi.build(release(), {**self.managed, "services": {**self.managed["services"], "tunnel": {"image": "docker.io/cloudflare/cloudflared:latest", "platforms": ["linux/amd64"]}}}, self.packages(), ["linux/amd64"], []),
            "package the release did not publish": lambda: mi.build(release(), self.managed, self.tampered(), ["linux/amd64"], []),
            "release without managed packages": lambda: mi.build({**release(), "components": release()["components"][:1]}, self.managed, self.packages(), ["linux/amd64"], []),
            "architecture the image lacks": lambda: mi.build(release(platforms=["linux/amd64"]), self.managed, self.packages(), ["linux/amd64", "linux/arm64"], []),
            "unknown service": lambda: mi.build(release(), {**self.managed, "services": {**self.managed["services"], "redis": {"image": "docker.io/library/redis:7@sha256:" + "a" * 64, "platforms": ["linux/amd64"]}}}, self.packages(), ["linux/amd64"], []),
        }
        for name, call in cases.items():
            with self.subTest(name), self.assertRaises((mi.InventoryError, ValueError)):
                call()

    def test_beta_release_moves_only_beta(self):
        targets = mi.build(release("0.29.0-beta.1", "beta"), self.managed, self.packages("0.29.0-beta.1", ("arm64",)), ["linux/arm64"], ["beta"])
        self.assertEqual(sorted(targets), ["channels/beta.json", "releases/0.29.0-beta.1.json"])
        packages = targets["releases/0.29.0-beta.1.json"]["supervisor"]["packages"]
        self.assertEqual([p["platform"] for p in packages], ["linux/arm64"])

    def test_inherited_server_uses_originating_build_commit(self):
        original = "b" * 40
        coordinated = release()
        coordinated["components"][0] = inherited_entry({"id": "server"}, {
            "versionName": "0.27.0", "versionCode": 270000, "channel": "stable",
            "source": {"commit": original}, "reason": "unchanged inputs", "inputs": "fingerprint",
            "image": "ghcr.io/gbyo/tilecast-server", "tag": "0.27.0", "digest": DIGEST,
        })
        inventory = mi.build(coordinated, self.managed, self.packages(), ["linux/amd64"], ["stable"])["releases/0.28.0.json"]
        self.assertEqual(inventory["commit"], COMMIT)
        self.assertEqual(inventory["serverCommit"], original)


if __name__ == "__main__":
    unittest.main()
