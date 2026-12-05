"""Exercise the local release builder without an Android SDK or production keys."""

import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
GO = shutil.which("go")


def have_go():
    return GO and subprocess.run(
        [GO, "version"], capture_output=True
    ).returncode == 0


class LocalAndroidRelease(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory(prefix="tilecast-android-release-")
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        self.android = self.root / "apps/player-android"
        (self.android / "app").mkdir(parents=True)
        (self.root / "apps/server").symlink_to(ROOT / "apps/server", target_is_directory=True)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.tmp = self.root / "tmp"
        self.tmp.mkdir()
        (self.root / "scripts/release").mkdir(parents=True)
        for path in ("scripts/build-player-release.sh", "scripts/release/sign-player-release.sh",
                     "scripts/extract-apksigner-sha256.sh"):
            shutil.copy2(ROOT / path, self.root / path)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("TILECAST_")}
        self.env.update(
            PATH=f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            TMPDIR=str(self.tmp),
            TILECAST_ANDROID_KEYSTORE_PATH=str(self.root / "unused.jks"),
            TILECAST_ANDROID_KEYSTORE_PASSWORD="test",
            TILECAST_ANDROID_KEY_ALIAS="test",
            TILECAST_ANDROID_KEY_PASSWORD="test",
            ANDROID_HOME=str(self.root / "sdk"),
            ANDROID_BUILD_TOOLS_VERSION="35.0.0",
        )
        self.script(self.android / "gradlew", 'test -x "$TILECAST_RELEASE_VERIFIER"\n'
                    'printf "%s" "$TILECAST_RELEASE_VERIFIER" > gradle-started\nexit 23')

    def script(self, path, body):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("#!/usr/bin/env bash\nset -euo pipefail\n" + body + "\n")
        path.chmod(0o755)

    def build(self):
        return subprocess.run(
            ["bash", "scripts/build-player-release.sh"], cwd=self.root,
            env=self.env, capture_output=True, text=True,
        )

    def test_default_verifier_is_built_before_gradle_and_cleaned_up(self):
        self.script(self.bin / "go", 'test "$CGO_ENABLED" = 0\n'
                    'test "$*" = "build -o $TILECAST_RELEASE_VERIFIER ./cmd/tilecast-release-verify"\n'
                    'printf "#!/bin/bash\\nexit 0\\n" > "$3"\nchmod +x "$3"')
        result = self.build()
        self.assertEqual(result.returncode, 23, result.stderr)
        verifier = Path((self.android / "gradle-started").read_text())
        self.assertEqual(verifier.parent.parent, self.tmp)
        self.assertFalse(verifier.parent.exists())

    def test_failed_verifier_build_stops_before_gradle(self):
        self.script(self.bin / "go", "exit 42")
        result = self.build()
        self.assertEqual(result.returncode, 42, result.stderr)
        self.assertFalse((self.android / "gradle-started").exists())
        self.assertEqual(list(self.tmp.iterdir()), [])

    def test_supplied_verifier_is_reused(self):
        self.script(self.bin / "go", "exit 42")
        verifier = self.bin / "provided-verifier"
        self.script(verifier, "exit 0")
        self.env["TILECAST_RELEASE_VERIFIER"] = "bin/provided-verifier"
        result = self.build()
        self.assertEqual(result.returncode, 23, result.stderr)
        self.assertEqual((self.android / "gradle-started").read_text(), str(verifier))
        self.assertTrue(verifier.exists())

    def test_missing_supplied_verifier_stops_before_gradle(self):
        self.env["TILECAST_RELEASE_VERIFIER"] = str(self.bin / "missing")
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("TILECAST_RELEASE_VERIFIER must point to an executable", result.stderr)
        self.assertFalse((self.android / "gradle-started").exists())

    @unittest.skipUnless(have_go() and shutil.which("openssl") and shutil.which("jq"),
                         "Go, OpenSSL and jq are required")
    def test_legacy_android_manifest_is_signed_under_the_embedded_policy(self):
        # Only simulate Android tooling; compile and run the real release verifier
        # from the source checkout, with its unmodified embedded policy.
        self.env["REAL_GO"] = GO
        self.script(self.bin / "go", 'cd -P .\nexec "$REAL_GO" "$@"')
        self.script(self.android / "gradlew",
                    "mkdir -p app/build/outputs/apk/release\n"
                    "printf 'synthetic apk' > app/build/outputs/apk/release/app-release.apk")
        (self.android / "app/build.gradle.kts").write_text('versionCode = 46\nversionName = "0.25.0"\n')
        (self.android / "ci").mkdir()
        (self.android / "ci/check-native-alignment.py").write_text("pass\n")
        tools = self.root / "sdk/build-tools/35.0.0"
        self.script(tools / "apksigner", f"echo 'Signer #1 certificate SHA-256 digest: {'a' * 64}'")
        self.script(tools / "aapt", '''echo "package: name='org.tilecast.player' versionCode='46' versionName='0.25.0'"
echo "sdkVersion:'23'"''')
        private = self.root / "private.pem"
        public = self.root / "public.pem"
        subprocess.check_call(["openssl", "genpkey", "-algorithm", "Ed25519", "-out", str(private)])
        subprocess.check_call(["openssl", "pkey", "-in", str(private), "-pubout", "-out", str(public)])
        self.env.update(TILECAST_UPDATE_MANIFEST_PRIVATE_KEY=str(private),
                        TILECAST_UPDATE_MANIFEST_PUBLIC_KEY_FILE=str(public))
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = self.root / "release-output/tilecast-player-update.json"
        self.assertEqual(json.loads(manifest.read_text())["versionCode"], 46)
        signature = base64.b64decode(manifest.with_suffix(".json.sig").read_text().strip(), validate=True)
        self.assertEqual(len(signature), 64)
        raw_signature = self.root / "signature"
        raw_signature.write_bytes(signature)
        subprocess.check_call(["openssl", "pkeyutl", "-verify", "-rawin", "-pubin",
                               "-inkey", str(public), "-in", str(manifest), "-sigfile", str(raw_signature)])
        self.assertEqual(list(self.tmp.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
