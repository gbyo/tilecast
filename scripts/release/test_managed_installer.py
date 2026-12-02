"""Exercise installer preflights and saved-deployment reporting without root."""
import os
import subprocess
import unittest
from pathlib import Path

INSTALLER = Path(__file__).resolve().parents[2] / "deploy" / "managed" / "install.sh"


def run(command, **env):
    env.setdefault("EXISTING", str(INSTALLER))
    return subprocess.run(
        ["bash", "-c", 'source "$1"; shift; ' + command, "test", str(INSTALLER)],
        env={**os.environ, **env}, capture_output=True, text=True,
        stdin=subprocess.DEVNULL,
    )


# A Docker host with one Tilecast Container installation (container c1)
# and, for MANAGED=yes, one container that the Supervisor owns.
FAKE_DOCKER = '''
docker() {
    case "$1" in
        ps) printf 'c1\\t\\n'; [[ $MANAGED == yes ]] && printf 'm1\\ttrue\\n'; return 0 ;;
        volume) return 0 ;;
    esac
}
'''


class ManagedInstaller(unittest.TestCase):
    def test_automatic_bindings_only_use_rfc1918_ipv4(self):
        for address, lan in (
            ("10.0.0.9", True), ("172.16.0.9", True), ("192.168.1.9", True),
            ("100.72.1.9", False), ("203.0.113.9", False),
        ):
            with self.subTest(address=address):
                result = run("""
PORT=8080
BINDINGS=()
ip() { echo "1.1.1.1 via 192.168.1.1 dev eth0 src $ADDRESS"; }
choose_bindings
printf '%s\n' "${BINDINGS[@]}"
""", ADDRESS=address)
                self.assertEqual(result.returncode, 0, result.stderr)
                expected = ["127.0.0.1:8080"]
                if lan:
                    expected.append(address + ":8080")
                self.assertEqual(result.stdout.splitlines(), expected)

    def test_explicit_shared_binding_is_not_changed(self):
        result = run("""
BINDINGS=('127.0.0.1:8080' '100.72.1.9:8080')
choose_bindings
printf '%s\n' "${BINDINGS[@]}"
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), ["127.0.0.1:8080", "100.72.1.9:8080"])

    def test_port_preflight(self):
        command = """
RESUME=no
BINDINGS=('[::1]:9090')
ss() {
    if [[ $* == *'src [::1]:9090'* && $CASE == exact ]]; then
        echo 'LISTEN 0 128 [::1]:9090 [::]:*'
    elif [[ $* == *'sport = :9090'* && $CASE == wildcard ]]; then
        echo 'LISTEN 0 128 [::]:9090 [::]:*'
    elif [[ $CASE == error ]]; then
        return 1
    fi
    return 0
}
check_ports
"""
        for case in ("exact", "wildcard", "error", "free"):
            with self.subTest(case=case):
                result = run(command, CASE=case)
                self.assertEqual(result.returncode == 0, case == "free", result.stderr)
                if case in ("exact", "wildcard"):
                    self.assertIn("already in use", result.stderr)

    def test_summary_uses_saved_state(self):
        for address, origin, tunnel in (
            ("192.168.1.42", "http://192.168.1.42:9090", ""),
            ("::1", "http://[::1]:9090", "9090:[::1]:9090"),
            ("127.0.0.2", "http://127.0.0.2:9090", "9090:127.0.0.2:9090"),
        ):
            with self.subTest(address=address):
                result = run("""
PORT=8080 PUBLIC_URL=https://ignored.example SETUP_DONE=yes SETUP_CODE=
tilecast-admin() {
    printf '{"deployment":{"publicUrl":"%s","bindings":[{"address":"%s","port":9090}]}}' "$ORIGIN" "$ADDRESS"
}
summary
""", ADDRESS=address, ORIGIN=origin)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("Open " + origin + " and sign in.", result.stdout)
                self.assertNotIn("ignored.example", result.stdout)
                self.assertEqual("SSH tunnel" in result.stdout, bool(tunnel))
                if tunnel:
                    self.assertIn(tunnel, result.stdout)

    def test_setup_code_waits_for_a_busy_supervisor(self):
        result = run("""
SETUP_CODE= SETUP_DONE=
COUNTER=$(mktemp)
sleep() { :; }
# Each call runs in a command substitution, so the count is kept in a file.
tilecast-admin() {
    echo x >>"$COUNTER"
    if (($(wc -l <"$COUNTER") < 3)); then
        echo "error: Another maintenance operation is running. Wait for it to finish." >&2
        return 4
    fi
    echo "Setup code: ABCD-EFGH-IJKL"
}
ensure_setup_code
echo "code=$SETUP_CODE calls=$(wc -l <"$COUNTER" | tr -d ' ')"
rm -f "$COUNTER"
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("code=ABCD-EFGH-IJKL calls=3", result.stdout)
        self.assertNotIn("Could not issue", result.stderr)

    def test_docker_key_requires_one_pinned_primary(self):
        result = run("""
gpg() { printf '%s\n' "$KEYS"; }
docker_key_matches unused PINNED
""", KEYS="pub:::::::::\nfpr:::::::::PINNED:\nsub:::::::::\nfpr:::::::::SUBKEY:")
        self.assertEqual(result.returncode, 0, result.stderr)
        for keys in (
            "pub:::::::::\nfpr:::::::::OTHER:\nsub:::::::::\nfpr:::::::::PINNED:",
            "pub:::::::::\nfpr:::::::::PINNED:\npub:::::::::\nfpr:::::::::OTHER:",
            "pub:::::::::\nfpr:::::::::OTHER:\npub:::::::::\nfpr:::::::::PINNED:",
        ):
            self.assertNotEqual(run('gpg() { printf "%s\\n" "$KEYS"; }; docker_key_matches unused PINNED', KEYS=keys).returncode, 0)

    def test_supervisor_package_never_installs_recommendations(self):
        result = run('apt-get() { printf "%s\\n" "$*" >&2; }; apt_install /tmp/tilecast.deb')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--no-install-recommends", result.stderr)

    def test_container_installation_is_never_adopted_silently(self):
        for options, interactive in (("ASSUME_YES=yes ADOPT=no", False), ("ASSUME_YES=no ADOPT=no", False)):
            with self.subTest(options=options):
                result = run(FAKE_DOCKER + options + """
STATE_FILE=/nonexistent DETACHED_ENV=/nonexistent MODE=install
check_existing
echo "mode=$MODE"
""")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("--adopt", result.stderr)
                self.assertIn("Nothing was changed", result.stderr)
                self.assertNotIn("mode=adopt", result.stdout)

    def test_adopt_option_is_consent(self):
        result = run(FAKE_DOCKER + """
ASSUME_YES=yes ADOPT=yes MODE=install STATE_FILE=/nonexistent DETACHED_ENV=/nonexistent
check_existing
echo "mode=$MODE"
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("mode=adopt", result.stdout)

    def test_managed_containers_are_not_a_container_installation(self):
        result = run("""
docker() { [[ $1 == ps ]] && printf 'm1\\ttrue\\n'; [[ $1 == volume ]]; }
ASSUME_YES=yes ADOPT=no MODE=install RESUME=no STATE_FILE=$EXISTING DETACHED_ENV=/nonexistent
check_existing
echo "mode=$MODE resume=$RESUME"
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("mode=install resume=yes", result.stdout)

    def test_detached_installation_points_to_attach(self):
        for managed in ("no", "yes"):
            result = run(FAKE_DOCKER + """
ADOPT=yes ASSUME_YES=yes STATE_FILE=$EXISTING DETACHED_ENV=$EXISTING
check_existing
""", MANAGED=managed)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("tilecast-admin attach", result.stderr)

    def test_adoption_applies_the_plan_it_shows(self):
        fingerprint = "ab" * 32
        result = run("""
systemctl() { :; }
sleep() { :; }
tilecast-admin() {
    printf '%s\n' "$*" >>"$CALLS"
    case "$*" in
        *'adopt plan'*) printf 'Project tilecast\nFingerprint %s\n' "$FINGERPRINT" ;;
    esac
}
ADOPT=yes ACKNOWLEDGEMENTS=(narrow-binding tunnel-image) SETUP_DONE=no
adopt
echo "setup=$SETUP_DONE"
""", CALLS="/dev/stderr", FINGERPRINT=fingerprint)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("setup=yes", result.stdout)
        self.assertIn("Fingerprint " + fingerprint, result.stdout)
        self.assertIn(
            "adopt apply tilecast --fingerprint " + fingerprint
            + " --acknowledge narrow-binding --acknowledge tunnel-image --yes",
            result.stderr,
        )

    def test_adoption_stops_on_a_blocked_plan(self):
        result = run("""
systemctl() { :; }
tilecast-admin() {
    case "$*" in
        *'adopt plan'*) echo 'Blocked: the Server is older than 0.28.0'; return 1 ;;
        *'adopt apply'*) echo APPLIED; return 0 ;;
    esac
}
ADOPT=yes ACKNOWLEDGEMENTS=()
adopt
""")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("older than 0.28.0", result.stdout)
        self.assertNotIn("APPLIED", result.stdout + result.stderr)

    def test_adoption_options_need_a_container_installation(self):
        result = run("main --adopt --help")
        self.assertEqual(result.returncode, 0)
        self.assertIn("--adopt", result.stdout)
        self.assertIn("--acknowledge ID", result.stdout)

    def test_help_does_not_advertise_container_installer(self):
        result = run("usage")
        self.assertIn("sudo bash install.sh", result.stdout)
        self.assertNotIn("tilecast.org/install.sh", result.stdout)
