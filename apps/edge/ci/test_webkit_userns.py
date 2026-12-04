"""The migration and Wayland fixtures must never alter host security policy."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


CI = Path(__file__).parent


class WebKitUsernsTest(unittest.TestCase):
    def run_script(self, script, policy):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            docker = root / "docker"
            docker.write_text("""#!/usr/bin/env bash
set -eu
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  create|run|start|rm) exit 0 ;;
  exec)
    case "$3" in
      systemctl) echo running ;;
      sh)
        if [ "$TEST_POLICY" = error ]; then exit 1; fi
        printf '%s' "$TEST_POLICY"
        ;;
      python3|journalctl) exit 0 ;;
      *) echo "unexpected Docker command: $*" >&2; exit 99 ;;
    esac
    ;;
  kill) exit 0 ;;
  *) exit 99 ;;
esac
""")
            docker.chmod(0o755)
            log = root / "docker.log"
            result = subprocess.run(
                ["bash", str(CI / script)],
                env={**os.environ, "PATH": f"{root}:{os.environ['PATH']}",
                     "DOCKER_LOG": str(log), "TEST_POLICY": policy, "KEEP": "0"},
                capture_output=True, text=True, timeout=10,
            )
            return result, log.read_text()

    def test_fixtures_refuse_restricted_or_unreadable_policy_and_clean_up(self):
        for script in ("run-migrate-e2e.sh", "run-wayland-preflight-e2e.sh"):
            for policy in ("1", "error"):
                with self.subTest(script=script, policy=policy):
                    result, log = self.run_script(script, policy)
                    self.assertNotEqual(result.returncode, 0, result)
                    self.assertNotIn("python3", log)
                    self.assertNotIn("sysctl -w", log)
                    self.assertIn("rm -f", log)

    def test_fixtures_run_with_existing_permission_or_without_kernel_toggle(self):
        for script in ("run-migrate-e2e.sh", "run-wayland-preflight-e2e.sh"):
            for policy in ("0", ""):
                with self.subTest(script=script, policy=policy):
                    result, log = self.run_script(script, policy)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIn("python3", log)
                    self.assertNotIn("sysctl -w", log)
                    self.assertIn("rm -f", log)


if __name__ == "__main__":
    unittest.main()
