import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("server-attestation.sh")


class ServerAttestation(unittest.TestCase):
    def test_signing_and_resume(self):
        for existing, recorded, verified, api, expected in (
            ("", "", "no", "error", "sign=true"),
            ("digest", "digest", "yes", "error", "sign=false"),
            ("digest", "digest", "no", "empty", None),
            ("digest", "", "yes", "error", "sign=false"),
            # A tag this run did not build is never signed, even when GitHub
            # holds no attestation for it.
            ("digest", "", "no", "empty", None),
            ("digest", "", "no", "present", None),
            ("digest", "", "no", "error", None),
        ):
            with self.subTest(existing=existing, recorded=recorded, verified=verified, api=api):
                with tempfile.TemporaryDirectory() as root:
                    output = Path(root) / "output"
                    output.write_text("")
                    gh = Path(root) / "gh"
                    gh.write_text("""#!/usr/bin/env bash
if [[ $1 == attestation ]]; then
    [[ $* == *"--source-digest $GITHUB_SHA"* && $* == *"--bundle-from-oci"* && $VERIFIED == yes ]]
else
    case "$API" in
        empty) echo '{"attestations":[]}' ;;
        present) echo '{"attestations":[{}]}' ;;
        *) exit 1 ;;
    esac
fi
""")
                    gh.chmod(0o755)
                    result = subprocess.run(
                        ["bash", str(SCRIPT), "check"],
                        env={**os.environ, "PATH": root + os.pathsep + os.environ["PATH"],
                             "GITHUB_OUTPUT": str(output), "IMAGE": "ghcr.io/gbyo/tilecast-server@sha256:" + "a" * 64,
                             "GITHUB_REPOSITORY": "gbyo/tilecast", "GITHUB_SHA": "b" * 40,
                             "EXISTING_DIGEST": existing, "RECORDED_DIGEST": recorded,
                             "VERIFIED": verified, "API": api},
                        text=True, capture_output=True,
                    )
                    if expected is None:
                        self.assertNotEqual(result.returncode, 0)
                        self.assertEqual(output.read_text(), "")
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertEqual(output.read_text().strip(), expected)
