#!/usr/bin/env bash
# The function must be read in full before it runs, including when piped.
tilecast_edge_bootstrap() (
  set -euo pipefail
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
  unset TAR_OPTIONS ZSTD_CLEVEL ZSTD_NBTHREADS
  umask 077

  fail() { printf 'Tilecast Edge: %s\n' "$*" >&2; exit 1; }
  say() { printf 'Tilecast Edge: %s\n' "$*"; }
  confirm() {
    local reply
    printf '%s [y/N] ' "$1" >&2
    read -r reply </dev/tty || return 1
    [[ $reply == y || $reply == Y ]]
  }
  usage() {
    cat <<'EOF'
Install Tilecast Edge for dedicated Linux signage.
  --check              Run preliminary host and Server checks without changes
  --migrate            Migrate the existing Legacy Player and keep its pairing
  --kiosk NAME         Select the Legacy Player's local login account
  --desktop NAME       Opt in to the experimental Wayland desktop profile
  --seat NAME          Select the Wayland seat (default: seat0)
  --take-display       Authorize takeover of the display manager and tty1
  --install-deps       Authorize installing the named missing Debian packages
  --non-interactive    Disable prompts. Dedicated installs require --take-display
  --server URL         Use this Tilecast Server instead of the embedded address
EOF
  }

  local server="__TILECAST_SERVER_URL__" mode=install kiosk="" desktop="" seat=seat0 seat_given=0 take=0 deps=0 quiet=0
  local arch kernel sys_major os_name os_version command package missing=()
  while (($#)); do
    case "$1" in
      --check|--migrate)
        [[ $mode == install ]] || fail "Choose one of --check and --migrate."
        mode=$1 ;;
      --kiosk) [[ $# -ge 2 ]] || fail "--kiosk needs a name."; kiosk=$2; shift ;;
      --desktop) [[ $# -ge 2 && $2 =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || fail "--desktop needs a local account name."; desktop=$2; shift ;;
      --seat) [[ $# -ge 2 && $2 =~ ^seat[a-zA-Z0-9_-]{0,28}$ ]] || fail "--seat needs a valid logind seat."; seat=$2; seat_given=1; shift ;;
      --server) [[ $# -ge 2 ]] || fail "--server needs a URL."; server=$2; shift ;;
      --take-display) take=1 ;;
      --install-deps) deps=1 ;;
      --non-interactive) quiet=1 ;;
      --help|-h) usage; exit ;;
      *) fail "Unknown option. Run with --help." ;;
    esac
    shift
  done
  [[ -z $kiosk || $mode == --migrate ]] || fail "--kiosk requires --migrate."
  [[ -z $kiosk || $kiosk =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || fail "Enter a valid local kiosk account name."
  [[ -n $desktop || $seat_given == 0 ]] || fail "--seat requires --desktop."
  [[ -z $desktop || $take == 0 ]] || fail "--desktop and --take-display are mutually exclusive."
  if [[ -n $desktop ]]; then
    say "Experimental Wayland profile for $desktop on $seat. The desktop and tty1 will not be taken over."
  fi
  [[ $(uname -s) == Linux ]] || fail "Use a dedicated Debian 13 Linux host."
  arch=$(uname -m)
  [[ $arch == x86_64 || $arch == aarch64 ]] || fail "Supported release architectures are x86_64 and aarch64."
  kernel=$(uname -r)
  [[ $kernel =~ ^([0-9]+)\.([0-9]+) ]] || fail "Could not determine the Linux kernel version."
  (( BASH_REMATCH[1] > 5 || (BASH_REMATCH[1] == 5 && BASH_REMATCH[2] >= 6) )) ||
    fail "Linux kernel 5.6 or later is required."
  os_name=$(sed -n 's/^ID=//p' /etc/os-release | tr -d '"')
  os_version=$(sed -n 's/^VERSION_ID=//p' /etc/os-release | tr -d '"')
  [[ $os_name == debian && $os_version == 13 ]] || fail "This installer expects Debian 13. Check the release notes for other distributions."
  for command in curl python3 systemctl dpkg-query timeout; do
    command -v "$command" >/dev/null || fail "Install the $command command and run this installer again."
  done
  [[ -d /run/systemd/system ]] || fail "Boot the host with systemd as its system manager."
  sys_major=$(systemctl --version | sed -n '1s/^systemd \([0-9]*\).*/\1/p')
  if [[ ! $sys_major =~ ^[0-9]+$ ]] || ((sys_major < 248)); then
    fail "systemd 248 or later is required."
  fi

  local status connected=0
  for status in /sys/class/drm/card*-*/status; do
    [[ -r $status ]] || continue
    if [[ $(<"$status") == connected ]]; then connected=1; break; fi
  done
  [[ -n $desktop ]] || ((connected)) || fail "Connect and power on a display. This installer needs a connected DRM/KMS output."
  if [[ -r /proc/sys/kernel/unprivileged_userns_clone && $(</proc/sys/kernel/unprivileged_userns_clone) == 0 ]] ||
     [[ -r /proc/sys/user/max_user_namespaces && $(</proc/sys/user/max_user_namespaces) == 0 ]]; then
    fail "Allow unprivileged user namespaces for WebKit's sandbox and run the checks again."
  fi

  for package in __TILECAST_EDGE_SYSTEM_BASELINE__ bubblewrap xdg-dbus-proxy openssl zstd; do
    if [[ $(dpkg-query -W -f='${db:Status-Status}' -- "$package" 2>/dev/null || true) != installed ]]; then
      missing+=("$package")
    fi
  done
  if ((${#missing[@]})); then say "Missing Debian packages: ${missing[*]}"; fi

  server=${server%/}
  python3 -I - "$server" <<'PY' || fail "Enter an HTTPS Server URL, or an HTTP URL on a trusted local network."
import ipaddress
import sys
import urllib.parse

value = sys.argv[1]
if len(value) > 2048 or any(ord(c) < 33 or ord(c) == 127 for c in value):
    sys.exit(1)
url = urllib.parse.urlsplit(value)
if (not url.hostname or "@" in url.netloc or url.path or "?" in value or "#" in value or "\\" in value
        or (url.port is not None and url.port == 0)):
    sys.exit(1)
if url.scheme == "https":
    sys.exit(0)
if url.scheme != "http":
    sys.exit(1)
host = url.hostname
try:
    ip = ipaddress.ip_address(host)
except ValueError:
    sys.exit(0 if host == "localhost" or host.endswith((".local", ".localhost")) else 1)
local = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "169.254.0.0/16"]
sys.exit(0 if any(ip in ipaddress.ip_network(net) for net in local) else 1)
PY
  fetch() {
    local target=$1 maximum=$2 limit=$3
    # No personal curl configuration, credentials, URL globbing, or redirects.
    curl --disable --fail --silent --show-error --globoff --proto '=https,http' \
      --connect-timeout 10 --max-time "$limit" --max-filesize "$maximum" "$target"
  }
  local meta release_id url
  meta=$(fetch "$server/api/v1/install/edge/latest/$arch" 4096 20) ||
    fail "Cannot read a Stable $arch release. Check the Server address and cache a verified release in Studio under Settings → Player Updates."
  release_id=$(python3 -I -c 'import json,sys,uuid
data = json.load(sys.stdin)["data"]
assert data["architecture"] == sys.argv[1]
print(uuid.UUID(data["releaseId"]))' "$arch" <<<"$meta") || fail "The Server returned invalid release metadata."
  url="$server/api/v1/install/edge/releases/$release_id"
  say "Found a cached Stable Edge release for $arch."

  free_space() {
    local location=$1 required=$2 available
    available=$(df -Pk -- "$location" | awk 'NR == 2 {print $4}')
    if [[ ! $available =~ ^[0-9]+$ ]] || (( available * 1024 < required )); then
      fail "Free more disk space on the filesystem at $location before installing."
    fi
  }
  for command in /var/tmp /opt /var/lib; do free_space "$command" $((512 * 1024 * 1024)); done
  if [[ $mode == --check ]]; then
    say "This is a preliminary check. The installed release runs the signed renderer self-test and, for migration, checks cached content before takeover."
    [[ -z $desktop ]] || say "The signed preflight will check the selected active, unlocked Wayland session, output and compositor presentation feedback."
    ((${#missing[@]} == 0)) || fail "Install the missing packages before proceeding. Your Debian package repositories must be reachable."
    say "Preliminary checks passed."
    exit
  fi
  ((EUID == 0)) || fail "Run with sudo to install. Use --check without sudo for preliminary checks."
  [[ -n $desktop ]] || ((quiet == 0 || take == 1)) || fail "Unattended dedicated installation requires --take-display."

  local lock_dir=/run/tilecast-edge-bootstrap
  mkdir -m 0700 -- "$lock_dir" 2>/dev/null || true
  [[ ! -L $lock_dir && -d $lock_dir && $(stat -c '%u:%a' -- "$lock_dir") == 0:700 ]] ||
    fail "The installation lock directory is not private to root."
  exec 9>"$lock_dir/lock"
  flock -n 9 || fail "Another installation is running."
  if systemctl is-active --quiet tilecast-edge.service tilecast-renderer.service tilecast-renderer.socket tilecast-edge-migrate.service ||
     systemctl is-enabled --quiet tilecast-edge.service tilecast-renderer.service tilecast-renderer.socket ||
     [[ -e /var/lib/tilecast-edge/identity/device-credential ]]; then
    fail "Edge is already active, paired, or migrating. Use Studio for Edge updates or the migrator status command to inspect an attempt."
  fi

  local candidates
  candidates=$(timeout --kill-after=2 12 python3 -I - <<'PY'
import os
import pathlib
import re
import subprocess

with open("/etc/passwd", "rb") as f:
    records = f.read((4 << 20) + 1)
if len(records) > (4 << 20):
    raise SystemExit("Local account list exceeds the inspection limit")
for line in records.decode("utf-8", errors="replace").splitlines():
    fields = line.split(":")
    if len(fields) != 7:
        continue
    name, _, uid, _, _, home, _ = fields
    if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", name) or not uid.isascii() or not uid.isdecimal():
        continue
    if int(uid) < 1000 or int(uid) == 65534 or not re.fullmatch(r"/[^/]+(?:/[^/]+)*", home) or len(home) > 1024:
        continue
    base = pathlib.Path(home)
    if ".." in base.parts or "." in home.split("/"):
        continue
    standard = any(os.path.lexists(base / marker) for marker in (
        ".config/systemd/user/tilecast-player.service",
        ".config/systemd/user/tilecast-player.service.d",
        "tilecast/tilecast-player.AppImage",
        ".local/share/tilecast-player/credential.json",
    ))
    if standard:
        print(name)
    elif os.path.exists(f"/run/user/{int(uid)}/bus"):
        with subprocess.Popen(
            ["/usr/bin/timeout", "--kill-after=1", "2", "/usr/bin/systemctl", "--user",
             f"--machine={name}@.host", "show", "--property=LoadState", "--value", "tilecast-player.service"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
        ) as command:
            state = command.stdout.read(64)
            if state == b"loaded\n":
                print(name)
PY
  ) || fail "Could not finish inspecting local accounts. Review the Legacy installation before continuing."
  if [[ $mode == --migrate ]]; then
    if [[ -z $kiosk ]]; then
      [[ -n $candidates ]] || fail "No standard Legacy installation found. Use --kiosk NAME for a custom installation."
      [[ $candidates != *$'\n'* ]] || fail "Several Legacy accounts were found. Rerun with --kiosk NAME."
      kiosk=$candidates
    fi
    say "Selected Legacy kiosk account $kiosk. The migrator will validate the account and its state."
  elif [[ -n $candidates ]]; then
    fail "A Legacy installation was found. Rerun with --migrate to keep its pairing."
  fi
  if [[ -z $desktop ]]; then
    ((take)) || { ((quiet == 0)) && confirm "Allow Edge to take over the display manager and tty1?"; } ||
      fail "Display takeover was declined. Run with --take-display to authorize it explicitly."
  fi
  if ((${#missing[@]})); then
    say "Your configured Debian package repositories must be reachable."
    ((deps)) || { ((quiet == 0)) && confirm "Install these missing packages?"; } ||
      fail "Install the missing packages or pass --install-deps to authorize their installation."
    apt-get install --yes --no-install-recommends --no-upgrade -- "${missing[@]}" ||
      fail "Package installation failed. Check the Debian repositories and package indexes."
  fi

  local stage key_file=/etc/tilecast-edge/release-signing-key
  stage=$(mktemp -d /var/tmp/tilecast-edge-install.XXXXXXXX) || fail "Could not create a private staging directory."
  trap 'rm -rf -- "$stage"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if ! fetch "$url/envelope" 16384 20 >"$stage/envelope" ||
     ! fetch "$url/signature" 4608 20 >"$stage/signature"; then
    fail "The selected release is unavailable. Restart the installation after checking the cache."
  fi
  # The untrusted version code selects the required signature algorithm; the
  # entire envelope (including that code) must verify before it is used.
  local code cutoff="__TILECAST_EDGE_PQ_CUTOFF__"
  code=$(python3 -I - "$stage/envelope" <<'PYCODE'
import json
import sys

with open(sys.argv[1], "rb") as f:
    code = json.load(f)["versionCode"]
assert type(code) is int and 0 < code < 2100000000
print(code)
PYCODE
  ) || fail "The release version code is invalid."
  if ((cutoff > 0 && code > cutoff)); then
    # Debian 13 OpenSSL supports ML-DSA-65; fail closed if it is unavailable.
    python3 -I - "$stage/signature" "$stage/signature.bin" "$stage/key.der" <<'PYPQ' || fail "The release requires a valid ML-DSA-65 signature."
import base64
import sys

with open(sys.argv[1], "rb") as f:
    signature = f.read().strip()
prefix = b"ML-DSA-65:"
assert signature.startswith(prefix)
encoded = signature[len(prefix):]
raw = base64.b64decode(encoded, validate=True)
assert len(raw) == 3309 and base64.b64encode(raw) == encoded
with open(sys.argv[2], "wb") as f:
    f.write(raw)
with open(sys.argv[3], "wb") as f:
    f.write(base64.b64decode("__TILECAST_EDGE_PQ_KEY_DER__", validate=True))
PYPQ
    openssl pkeyutl -verify -rawin -pubin -keyform DER -inkey "$stage/key.der" -in "$stage/envelope" \
      -sigfile "$stage/signature.bin" >/dev/null || fail "The ML-DSA-65 release signature did not verify."
  else
  python3 -I - "$key_file" >"$stage/key.pem" <<'PY' || fail "The local release signing key could not be read securely."
import base64
import os
import stat
import sys

try:
    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
except FileNotFoundError:
    key = base64.b64decode("__TILECAST_EDGE_PUBLIC_KEY__", validate=True)
else:
    with os.fdopen(fd, "rb") as f:
        mode = os.fstat(f.fileno())
        if mode.st_uid != 0 or mode.st_mode & 0o022 or not stat.S_ISREG(mode.st_mode):
            sys.exit(1)
        raw = f.read(1025)
        if len(raw) > 1024:
            sys.exit(1)
        key = base64.b64decode(raw.strip(), validate=True)
if len(key) != 32:
    sys.exit(1)
print("-----BEGIN PUBLIC KEY-----")
print(base64.b64encode(bytes.fromhex("302a300506032b6570032100") + key).decode("ascii"))
print("-----END PUBLIC KEY-----")
PY
  if ! openssl base64 -d -A -in "$stage/signature" -out "$stage/signature.bin" ||
     ! openssl pkeyutl -verify -rawin -pubin -inkey "$stage/key.pem" -in "$stage/envelope" \
       -sigfile "$stage/signature.bin" >/dev/null; then
    fail "The Edge release signature did not verify with the trusted release key."
  fi
  fi

  local envelope size hash version current=/opt/tilecast-edge/current
  envelope=$(python3 -I - "$stage/envelope" "$arch" <<'PY'
import json
import re
import sys

with open(sys.argv[1], "rb") as f:
    e = json.load(f)
arch = sys.argv[2]
assert (e["schemaVersion"], e["product"], e["platform"], e["playerFamily"], e["channel"], e["arch"]) == (
    1, "tilecast-edge", "linux", "edge", "stable", arch)
version = e["versionName"]
assert re.fullmatch(r"(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){2}", version)
assert e["artifactAssetName"] == f"tilecast-edge-{version}-{arch}.tar.zst"
size = e["artifactSizeBytes"]
assert type(size) is int and 0 < size <= 4 * 1024**3
digest = e["artifactSha256"]
assert re.fullmatch("[0-9a-f]{64}", digest)
print(size, digest, version)
PY
  ) || fail "The signed release does not match this host or is invalid."
  read -r size hash version <<<"$envelope"
  if [[ -e $current || -L $current ]]; then
    local target
    target=$(readlink -- "$current") || fail "The existing Edge installation needs manual recovery."
    [[ $target == "$version" || $target == "/opt/tilecast-edge/$version" ]] ||
      fail "A different Edge release is already installed. Inspect the migration attempt or use the existing update workflow."
  fi
  free_space /var/tmp "$((size + 64 * 1024 * 1024))"
  say "Downloading signed Edge $version from Tilecast Server."
  fetch "$url/archive" "$size" 3600 >"$stage/archive" || fail "The archive download was interrupted. Restart the installation."
  [[ $(stat -c '%s' -- "$stage/archive") == "$size" &&
     $(sha256sum -- "$stage/archive" | cut -d ' ' -f 1) == "$hash" ]] ||
    fail "The downloaded archive did not match its signed size and SHA-256."
  # Only bootstrap the fixed executable. The shared Rust installer verifies
  # the complete tree, including file modes and hashes, before it activates it.
  (ulimit -v 524288; timeout --kill-after=5 120 tar --zstd -xOf "$stage/archive" \
    --occurrence=1 -- ./bin/tilecast-edge-migrate | head -c 33554433) >"$stage/migrator" ||
    fail "Could not read the migrator from the signed archive."
  local migrator_size
  migrator_size=$(stat -c '%s' -- "$stage/migrator")
  ((migrator_size > 0 && migrator_size <= 33554432)) || fail "The signed migrator has an invalid size."
  chmod 0700 -- "$stage/migrator"
  "$stage/migrator" install-archive --help >/dev/null 2>&1 ||
    fail "This release predates the Server installer. Use the manual Edge installation guide or cache a newer Stable release."
  if [[ -n $desktop ]]; then
    # Do not silently use an old DRM-only migrator.
    local action_help
    action_help=$("$stage/migrator" clean-install --help) || fail "Could not inspect the signed migrator."
    [[ $action_help == *--desktop* ]] || fail "This signed release does not support desktop installation. Cache a newer compatible release."
  fi
  "$stage/migrator" install-archive --archive "$stage/archive" --envelope "$stage/envelope" --signature "$stage/signature" ||
    fail "The signed release could not be installed. Review the migrator error and retry."

  local installed="$current/bin/tilecast-edge-migrate"
  local action=(clean-install)
  if [[ $mode == --migrate ]]; then action=(migrate --kiosk "$kiosk"); fi
  if [[ -n $desktop ]]; then action+=(--desktop "$desktop" --seat "$seat"); fi
  say "Running the signed self-test and ${action[0]}."
  "$installed" "${action[@]}" ||
    fail "Cutover did not finish successfully. Check $installed status and journalctl -u tilecast-edge-migrate.service before retrying."
  if [[ $mode == --migrate ]]; then
    say "Migration accepted. The screen keeps its existing pairing in Studio."
  else
    say "Edge is ready. Pair the screen with $server from the Edge setup screen and Studio."
  fi
)
tilecast_edge_bootstrap "$@"
