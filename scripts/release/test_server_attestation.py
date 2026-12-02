import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("server-attestation.sh")
DIGEST = "sha256:" + "a" * 64
OTHER_DIGEST = "sha256:" + "b" * 64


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
    [[ $* == *"--source-digest $GITHUB_SHA"* && $* == *"--bundle-from-oci"* && $VERIFIED == yes ]] || exit 1
    printf '[{"verificationResult":{"signature":{"certificate":{"buildConfigURI":"https://github.com/%s/.github/workflows/release.yml@refs/heads/main"}}}}]\n' "$GITHUB_REPOSITORY"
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

    def test_reuse_requires_a_verifiable_attestation(self):
        with tempfile.TemporaryDirectory() as root:
            gh = Path(root) / "gh"
            gh.write_text("""#!/usr/bin/env bash
set -euo pipefail
[[ $* == "attestation verify oci://$IMAGE --bundle-from-oci --repo $GITHUB_REPOSITORY "* ]]
[[ $* == *"--cert-identity https://github.com/$GITHUB_REPOSITORY/.github/workflows/server-release.yml@refs/heads/main "* ]]
[[ $* == *"--source-ref refs/heads/main --source-digest $GITHUB_SHA --predicate-type https://slsa.dev/provenance/v1 --format json" ]]
[[ $VERIFY_STATUS == 0 ]] || exit "$VERIFY_STATUS"
printf '[{"verificationResult":{"signature":{"certificate":{"buildConfigURI":"https://github.com/%s/.github/workflows/%s@refs/heads/main"}}}}]\n' "$GITHUB_REPOSITORY" "$CALLER"
""")
            gh.chmod(0o755)
            for status, caller, expected in (
                (0, "release.yml", 0),
                (1, "release.yml", 1),
                (0, "other.yml", 1),
            ):
                with self.subTest(status=status, caller=caller):
                    result = subprocess.run(
                        ["bash", str(SCRIPT), "verify"],
                        env={**os.environ, "PATH": root + os.pathsep + os.environ["PATH"],
                             "IMAGE": f"ghcr.io/gbyo/tilecast-server@{DIGEST}",
                             "GITHUB_REPOSITORY": "gbyo/tilecast", "GITHUB_SHA": "b" * 40,
                             "VERIFY_STATUS": str(status), "CALLER": caller},
                        text=True, capture_output=True,
                    )
                    self.assertEqual(result.returncode, expected, result.stderr)
