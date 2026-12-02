#!/usr/bin/env bash
# Tilecast Managed installer.
#
# This script prepares a supported Debian or Ubuntu host, installs the
# tilecast-supervisor package of one Tilecast release, and hands the
# installation to the Supervisor. The Supervisor verifies the release
# against the signed Tilecast Managed release metadata (TUF) and the Server
# image against its Sigstore attestation before anything runs.
#
# The release workflow writes the release version and the SHA-256 of each
# package into the values below. Every Tilecast release publishes its own
# copy of this script with a Sigstore attestation. Download and inspect
# the installer from the release before running it.
#
# Running this script again is safe: it resumes an interrupted
# installation and never replaces existing secrets, data, or a working
# Docker Engine. On a host that runs Tilecast Container, it offers to
# adopt that installation and changes nothing without consent: --adopt on
# the command line or a yes on a terminal.
set -euo pipefail

TILECAST_VERSION='@TILECAST_VERSION@'
TILECAST_PACKAGE_SHA256_AMD64='@TILECAST_PACKAGE_SHA256_AMD64@'
TILECAST_PACKAGE_SHA256_ARM64='@TILECAST_PACKAGE_SHA256_ARM64@'
TILECAST_RELEASES='https://github.com/gbyo/tilecast/releases/download'

MIN_MEMORY_MB=1800
MIN_DISK_GB=10
DOCKER_MIN_API=1.44

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
warn() { printf 'Tilecast: warning: %s\n' "$*" >&2; }
fail() {
  printf 'Tilecast: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'HELP'
Install Tilecast Managed on this Debian or Ubuntu host.

Usage: sudo bash install.sh [options]

  --channel CHANNEL   Updates follow stable (default) or beta.
  --port PORT         Host port for Tilecast (default: 8080).
  --bind ADDR:PORT    Publish Tilecast on this host address. Repeat for more.
                      Default: 127.0.0.1 and the private LAN address of the
                      default route. A public address is never chosen.
  --public-url URL    Address that browsers and Players use.
  --install-docker    Install Docker Engine from Docker's official repository
                      when it is missing, without asking.
  --adopt             Move the Tilecast Container installation on this host to
                      Tilecast Managed without asking. Without this option,
                      only a yes on a terminal adopts it.
  --acknowledge ID    Accept a change that the adoption plan lists. Repeat for
                      more. The plan names each one.
  --yes               Do not ask questions. Without --install-docker, a
                      missing Docker Engine stops the installation.
  --help              Show this help.

Built for Debian 12 and 13 and Ubuntu 22.04 and 24.04, amd64 and arm64.
A release is qualified only on the platforms that its release notes and
https://tilecast.org/administration/managed/ list; the tilecast.org
bootstrap installs on no other. Download and inspect the installer of a
published Tilecast release first.
The installer never replaces a working Docker installation, never adds an
account to the docker group, never changes firewall rules, and never
modifies other Docker projects. It changes a Tilecast Container
installation only when you agree to adopt it, and never removes its
volumes.
HELP
}

# --- host checks ---------------------------------------------------------

require_root() {
  [[ ${EUID:-$(id -u)} -eq 0 ]] || fail "Run the installer as root, for example with sudo."
}

detect_host() {
  [[ -r /etc/os-release ]] || fail "This host has no /etc/os-release. Tilecast Managed supports Debian and Ubuntu."
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_ID=${ID:-}
  OS_VERSION=${VERSION_ID:-}
  OS_CODENAME=${VERSION_CODENAME:-}
  case "$OS_ID:$OS_VERSION" in
    debian:12 | debian:13 | ubuntu:22.04 | ubuntu:24.04) ;;
    *) fail "${PRETTY_NAME:-This system} is not supported. Tilecast Managed supports Debian 12 and 13 and Ubuntu 22.04 and 24.04. Tilecast Container works on other hosts: https://tilecast.org/installation/" ;;
  esac
  command -v dpkg >/dev/null || fail "dpkg is missing."
  ARCH=$(dpkg --print-architecture)
  case "$ARCH" in
    amd64) PACKAGE_SHA256=$TILECAST_PACKAGE_SHA256_AMD64 ;;
    arm64) PACKAGE_SHA256=$TILECAST_PACKAGE_SHA256_ARM64 ;;
    *) fail "The $ARCH architecture is not supported. Tilecast Managed supports amd64 and arm64." ;;
  esac
  [[ -d /run/systemd/system ]] || fail "systemd is not running as the init system. Tilecast Managed needs systemd."
  say "Host: ${PRETTY_NAME:-$OS_ID $OS_VERSION} ($ARCH)"
}

check_resources() {
  local memory_kb disk_kb
  memory_kb=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
  ((memory_kb / 1024 >= MIN_MEMORY_MB)) || fail "This host has $((memory_kb / 1024)) MB of memory. Tilecast needs at least 2 GB."
  mkdir -p /var/lib
  disk_kb=$(df -Pk /var/lib | awk 'NR == 2 {print $4}')
  ((disk_kb / 1024 / 1024 >= MIN_DISK_GB)) || fail "Only $((disk_kb / 1024 / 1024)) GB is free in /var/lib. Tilecast needs at least $MIN_DISK_GB GB for images, the database, and media."
  local url
  for url in https://ghcr.io/v2/ https://github.com/; do
    curl -fsS -o /dev/null --max-time 20 -I "$url" 2>/dev/null ||
      curl -sS -o /dev/null --max-time 20 -w '%{http_code}' "$url" 2>/dev/null | grep -qE '^(2|3|401)' ||
      fail "This host cannot reach $url. Check the network, proxy, and DNS settings."
  done
}

ensure_prerequisites() {
  local packages=()
  command -v curl >/dev/null || packages+=(curl)
  command -v ip >/dev/null && command -v ss >/dev/null || packages+=(iproute2)
  command -v jq >/dev/null || packages+=(jq)
  [[ -s /etc/ssl/certs/ca-certificates.crt ]] || packages+=(ca-certificates)
  if ((${#packages[@]})); then
    say "Installing required host tools: ${packages[*]}"
    if ! apt-get update -qq ||
      ! DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${packages[@]}" >/dev/null; then
      fail "Could not install the required host tools (${packages[*]}). Check apt with: sudo apt-get update; then run the installer again."
    fi
  fi
}

# --- Docker Engine -------------------------------------------------------

version_at_least() {
  [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" == "$2" ]]
}

ensure_docker() {
  if command -v docker >/dev/null 2>&1; then
    local api
    if ! api=$(docker version --format '{{.Server.APIVersion}}' 2>/dev/null); then
      fail "Docker is installed, but its Engine does not answer. Start it (systemctl start docker) and run the installer again. The installer does not replace an existing Docker installation."
    fi
    version_at_least "$api" "$DOCKER_MIN_API" ||
      fail "Docker Engine API $api is older than $DOCKER_MIN_API (Docker 25). Update Docker with your package manager, then run the installer again."
    say "Docker Engine: API $api"
    return
  fi
  if [[ $INSTALL_DOCKER != yes ]]; then
    if [[ $ASSUME_YES == yes ]] || ! { : </dev/tty; } 2>/dev/null; then
      fail "Docker Engine is not installed. Run the installer again with --install-docker to install it from Docker's official repository."
    fi
    local answer
    printf 'Docker Engine is not installed. Install it from download.docker.com now? [y/N] ' >/dev/tty
    read -r answer </dev/tty || answer=
    [[ $answer == y || $answer == Y || $answer == yes ]] || fail "Install Docker Engine, then run the installer again."
  fi
  install_docker
}

# Docker's documented apt repository installation. The repository key is
# checked against Docker's published fingerprint before apt trusts it.
docker_key_matches() {
  local listing primary
  listing=$(gpg --batch --show-keys --with-colons "$1" 2>/dev/null) || return 1
  # Count primary keys, not subkeys, and accept only Docker's primary key.
  primary=$(awk -F: '$1 == "pub" {primary=1; count++} $1 == "fpr" && primary {print $10; primary=0} END {if (count != 1) exit 1}' <<<"$listing") || return 1
  [[ $primary == "$2" ]]
}

install_docker() {
  local keyring=/etc/apt/keyrings/docker.asc fingerprint=9DC858229FC7DD38854AE2D88D81803C0EBFCD88
  say "Installing Docker Engine from download.docker.com"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends ca-certificates curl gnupg >/dev/null
  install -m 0755 -d /etc/apt/keyrings
  local downloaded
  downloaded=$(mktemp /etc/apt/keyrings/docker.XXXXXX)
  if ! curl -fsSL "https://download.docker.com/linux/$OS_ID/gpg" -o "$downloaded" ||
    ! docker_key_matches "$downloaded" "$fingerprint"; then
    rm -f "$downloaded"
    fail "The Docker repository key does not have Docker's published fingerprint. Nothing was installed."
  fi
  chmod 0644 "$downloaded"
  mv "$downloaded" "$keyring"
  printf 'Types: deb\nURIs: https://download.docker.com/linux/%s\nSuites: %s\nComponents: stable\nSigned-By: %s %s\n' \
    "$OS_ID" "$OS_CODENAME" "$keyring" "$fingerprint" >/etc/apt/sources.list.d/docker.sources
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends docker-ce docker-ce-cli containerd.io >/dev/null
  systemctl enable --now docker.service >/dev/null
  docker version --format '{{.Server.APIVersion}}' >/dev/null || fail "Docker Engine did not start."
  note "Docker Engine installed. No account was added to the docker group."
}

# --- existing installations ----------------------------------------------

STATE_FILE=/var/lib/tilecast/supervisor.db
# Exists only while a Managed installation is returned to Tilecast
# Container (tilecast-admin detach).
DETACHED_ENV=/etc/tilecast/container/.env

# container_installation prints the containers of Compose project
# "tilecast" that the Supervisor does not own: a Tilecast Container
# installation.
container_installation() {
  docker ps -a --filter label=com.docker.compose.project=tilecast \
    --format '{{.ID}}\t{{.Label "org.tilecast.managed"}}' 2>/dev/null |
    awk -F '\t' '$2 != "true" {print $1}' || true
}

check_existing() {
  local container
  container=$(container_installation)
  if [[ -f $DETACHED_ENV ]]; then
    [[ -n $container ]] &&
      fail "This Tilecast Managed installation was returned to Tilecast Container, which runs now. To manage it again, stop it with: docker compose --project-directory /etc/tilecast/container down; then run: sudo tilecast-admin attach"
    fail "This Tilecast Managed installation was returned to Tilecast Container. Start it with: docker compose --project-directory /etc/tilecast/container up -d; or manage it again with: sudo tilecast-admin attach"
  fi
  if [[ -n $container ]]; then
    offer_adoption
    return
  fi
  if [[ -f $STATE_FILE ]]; then
    RESUME=yes
    say "Found an existing Tilecast Managed installation. Resuming it."
    return
  fi
  if docker volume inspect tilecast_postgres_data >/dev/null 2>&1; then
    fail "This host has the data of a Tilecast Container installation (Docker volume tilecast_postgres_data) and no running installation. Start the Container installation, then run the installer again to adopt it."
  fi
}

offer_adoption() {
  say "Found a Tilecast Container installation (Docker Compose project \"tilecast\")."
  note "Tilecast Managed can adopt it and keep its users, Players, content, history,"
  note "and settings. A backup is taken first. Until the move commits, a failure"
  note "restores the Container installation as it was. Its volumes are never removed."
  if [[ $ADOPT == yes ]]; then
    MODE=adopt
    return
  fi
  if [[ $ASSUME_YES == yes || ! -t 0 ]]; then
    fail "Nothing was changed. To adopt this installation without questions, run the installer again with --adopt."
  fi
  local answer=''
  read -r -p "    Install the Supervisor and review an adoption plan? Nothing changes until you accept the plan. [y/N] " answer || true
  [[ $answer == [yY] || $answer == [yY][eE][sS] ]] ||
    fail "Nothing was changed. Keep using Tilecast Container, or run the installer again to adopt it."
  MODE=adopt
}

# --- network --------------------------------------------------------------

private_ipv4() {
  local a b c d
  [[ $1 =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  a=${BASH_REMATCH[1]} b=${BASH_REMATCH[2]} c=${BASH_REMATCH[3]} d=${BASH_REMATCH[4]}
  ((a <= 255 && b <= 255 && c <= 255 && d <= 255)) || return 1
  ((a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) || (a == 100 && b >= 64 && b <= 127)))
}

choose_bindings() {
  if ((${#BINDINGS[@]} > 0)); then
    return
  fi
  BINDINGS=("127.0.0.1:$PORT")
  local lan
  lan=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") {print $(i + 1); exit}}' || true)
  if [[ -n $lan ]] && private_ipv4 "$lan"; then
    BINDINGS+=("$lan:$PORT")
  elif [[ -n $lan ]]; then
    warn "$lan is a public address. Tilecast stays on 127.0.0.1 until you finish setup and configure access."
  fi
}

check_ports() {
  [[ $RESUME == yes ]] && return
  local binding address port listeners exact
  for binding in "${BINDINGS[@]}"; do
    [[ $binding =~ ^(\[[0-9A-Fa-f:.]+\]|[0-9.]+):([1-9][0-9]{0,4})$ ]] ||
      fail "--bind must be a numeric ADDRESS:PORT, for example [::1]:8080."
    address=${binding%:*}
    port=${binding##*:}
    ((10#$port <= 65535)) || fail "--bind port is outside 1–65535."
    # Let ss parse the IP address, including compressed/expanded IPv6.
    exact=$(ss -Hltn "src $binding") || fail "Could not check TCP listeners for $binding."
    listeners=$(ss -Hltn "sport = :$port") || fail "Could not check TCP listeners for port $port."
    if [[ -n $exact ]] || awk -v port="$port" '$4 == "*:" port || $4 == "0.0.0.0:" port || $4 == "[::]:" port {found=1} END {exit !found}' <<<"$listeners"; then
      fail "Port $port on $address is already in use. Choose another port with --port."
    fi
  done
}

# --- package --------------------------------------------------------------

install_package() {
  local installed
  installed=$(dpkg-query -W -f '${Status} ${Version}' tilecast-supervisor 2>/dev/null || true)
  if [[ -n $PACKAGE_FILE ]]; then
    warn "Installing the local package $PACKAGE_FILE without release verification (development only)."
    apt_install "$PACKAGE_FILE"
    return
  fi
  [[ $TILECAST_VERSION != @* && $PACKAGE_SHA256 != @* ]] ||
    fail "This copy of the installer has no release values. Download the installer of a published release."
  if [[ $installed == "install ok installed ${TILECAST_VERSION/-/\~}" ]]; then
    say "tilecast-supervisor $TILECAST_VERSION is already installed"
    return
  fi
  local name="tilecast-supervisor_${TILECAST_VERSION}_${ARCH}.deb"
  DOWNLOAD_DIR=$(mktemp -d)
  trap 'rm -rf "$DOWNLOAD_DIR"' EXIT
  say "Downloading tilecast-supervisor $TILECAST_VERSION"
  curl -fsSL --proto '=https' --tlsv1.2 -o "$DOWNLOAD_DIR/$name" "$TILECAST_RELEASES/v$TILECAST_VERSION/$name"
  echo "$PACKAGE_SHA256  $DOWNLOAD_DIR/$name" | sha256sum --check --status ||
    fail "The downloaded package does not match this release. Nothing was installed."
  apt_install "$DOWNLOAD_DIR/$name"
  # Keep the verified package: a later Supervisor update rolls back to it.
  # The Supervisor downloads and verifies it again from the signed
  # inventory when it is missing.
  install -d -m 0700 /var/lib/tilecast/packages
  install -m 0600 "$DOWNLOAD_DIR/$name" "/var/lib/tilecast/packages/tilecast-supervisor_${TILECAST_VERSION/-beta./~beta.}_${ARCH}.deb"
}

apt_install() {
  say "Installing the Tilecast Supervisor package"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$(realpath "$1")" >/dev/null
}

# --- provisioning ---------------------------------------------------------

provision() {
  local arguments=(init --channel "$CHANNEL")
  local binding
  for binding in "${BINDINGS[@]}"; do
    arguments+=(--bind "$binding")
  done
  [[ -n $PUBLIC_URL ]] && arguments+=(--public-url "$PUBLIC_URL")
  if [[ -n $DEVELOPMENT_IMAGES ]]; then
    arguments+=(--allow-unverified-images --version "$TILECAST_VERSION"
      --server-image "${DEVELOPMENT_IMAGES%%,*}" --postgres-image "${DEVELOPMENT_IMAGES#*,}")
  else
    arguments+=(--version "$TILECAST_VERSION")
  fi
  say "Verifying the release and provisioning the deployment"
  # The setup code exists only in this output. It is kept in memory and
  # shown again at the end.
  local output
  if ! output=$(tilecast-supervisor "${arguments[@]}" 2>&1); then
    printf '%s\n' "$output" >&2
    # The Supervisor finishes an interrupted adoption, detach, or restore
    # when it starts; init refuses to run over one.
    if [[ $RESUME == yes ]]; then
      systemctl start tilecast-supervisor.socket tilecast-supervisor-server.socket tilecast-supervisor.service 2>/dev/null || true
    fi
    fail "Provisioning failed. Fix the problem above and run the installer again."
  fi
  printf '%s\n' "$output" | grep -v '^Setup code:' | sed 's/^/    /'
  SETUP_CODE=$(printf '%s\n' "$output" | sed -n 's/^Setup code: //p')
}

start_and_wait() {
  say "Starting Tilecast"
  systemctl enable --now tilecast-supervisor.socket tilecast-supervisor-server.socket tilecast-supervisor.service >/dev/null
  local deadline=$((SECONDS + 1200)) status output
  while :; do
    status=0
    output=$(tilecast-admin --quiet --timeout 30s repair --yes 2>&1) || status=$?
    case $status in
      0) break ;;
      3 | 4) ;; # Supervisor starting, or its startup reconcile is running.
      *)
        printf '%s\n' "$output" >&2
        tilecast-admin doctor || true
        fail "Tilecast did not become ready. The details are above; see also: journalctl -u tilecast-supervisor"
        ;;
    esac
    ((SECONDS < deadline)) || fail "Tilecast did not become ready in 20 minutes. Check: tilecast-admin status"
    sleep 5
  done
  note "Tilecast Server is ready."
}

# --- adoption -------------------------------------------------------------

adopt() {
  say "Starting the Tilecast Supervisor"
  systemctl enable --now tilecast-supervisor.socket tilecast-supervisor-server.socket tilecast-supervisor.service >/dev/null
  local deadline=$((SECONDS + 120)) status output
  while :; do
    status=0
    output=$(tilecast-admin --quiet --timeout 30s adopt discover 2>&1) || status=$?
    ((status == 0)) && break
    if ((status != 3)) || ((SECONDS >= deadline)); then
      printf '%s\n' "$output" >&2
      fail "The Supervisor is not available. Check: journalctl -u tilecast-supervisor"
    fi
    sleep 2
  done
  say "Planning the adoption. Nothing changes yet."
  status=0
  output=$(tilecast-admin adopt plan tilecast 2>&1) || status=$?
  printf '%s\n' "$output" | sed 's/^/    /'
  ((status == 0)) || fail "Tilecast Managed cannot adopt this installation yet. Nothing was changed."
  # Apply exactly the plan shown above. The Supervisor refuses it if the
  # host changed in between.
  local fingerprint ack
  fingerprint=$(printf '%s\n' "$output" | sed -n 's/^Fingerprint \([0-9a-f]\{64\}\)$/\1/p')
  [[ -n $fingerprint ]] || fail "The adoption plan has no fingerprint. Nothing was changed."
  local arguments=(adopt apply tilecast --fingerprint "$fingerprint")
  for ack in "${ACKNOWLEDGEMENTS[@]}"; do
    arguments+=(--acknowledge "$ack")
  done
  # --adopt is the consent of a noninteractive run. Otherwise
  # tilecast-admin asks on this terminal.
  [[ $ADOPT == yes ]] && arguments+=(--yes)
  say "Adopting the installation"
  tilecast-admin "${arguments[@]}" ||
    fail "The installation was not adopted. Check: sudo tilecast-admin adopt status"
  SETUP_DONE=yes
}

ensure_setup_code() {
  [[ -n $SETUP_CODE ]] && return
  local output status deadline=$((SECONDS + 300))
  # A resumed installation can find the Supervisor still busy with the job
  # that the interrupted run started. Wait for it (exit 4 is busy, 3 is
  # starting) instead of finishing without a code.
  while :; do
    status=0
    output=$(tilecast-admin --quiet setup-code --yes 2>&1) || status=$?
    if ((status != 3 && status != 4)) || ((SECONDS >= deadline)); then
      break
    fi
    sleep 5
  done
  if ((status == 0)); then
    SETUP_CODE=$(printf '%s\n' "$output" | sed -n 's/^Setup code: //p')
  elif grep -q 'already complete' <<<"$output"; then
    SETUP_DONE=yes
  else
    warn "Could not issue a setup code: $output"
  fi
}

summary() {
  local origin status=0 document tunnel
  document=$(tilecast-admin status --json) || status=$?
  ((status == 0 || status == 6)) || fail "Could not read the installed deployment. Run tilecast-admin status."
  origin=$(jq -er '.deployment.publicUrl | strings | select(length > 0)' <<<"$document") ||
    fail "The installed deployment has no public URL. Run tilecast-admin status."
  tunnel=$(jq -er '
    def loopback: .address == "::1" or (.address | startswith("127.")) or (.address | startswith("::ffff:127."));
    .deployment.bindings | if length > 0 and all(.[]; loopback) then
      .[0] | "\(.port):\(if .address | contains(":") then "[\(.address)]" else .address end):\(.port)"
    else "" end' <<<"$document") || fail "Could not read the installed bindings."
  echo
  say "Tilecast is installed."
  echo
  if [[ $SETUP_DONE == yes ]]; then
    note "Open $origin and sign in."
  else
    note "Open $origin to create your organization and Owner account."
    [[ -n $SETUP_CODE ]] && note "Setup code: $SETUP_CODE   (valid for 24 hours, used once)"
    note "Lost the code? Run: sudo tilecast-admin setup-code"
  fi
  if [[ -n $tunnel ]]; then
    note "Tilecast listens only on loopback. If the public URL is not reachable, open an SSH tunnel:"
    note "  ssh -L $tunnel <user>@<this-host>   then open http://localhost:${tunnel%%:*}"
  fi
  echo
  note "Status: sudo tilecast-admin status    Diagnostics: sudo tilecast-admin doctor"
}

main() {
  CHANNEL=stable PORT=8080 PUBLIC_URL='' INSTALL_DOCKER=no ASSUME_YES=no RESUME=no
  PACKAGE_FILE='' DEVELOPMENT_IMAGES='' SETUP_CODE='' SETUP_DONE=no DOWNLOAD_DIR=''
  ADOPT=no MODE=install
  BINDINGS=() ACKNOWLEDGEMENTS=()
  while (($#)); do
    case "$1" in
      --help | -h)
        usage
        return 0
        ;;
      --install-docker) INSTALL_DOCKER=yes ;;
      --yes | -y) ASSUME_YES=yes ;;
      --adopt) ADOPT=yes ;;
      --channel | --port | --bind | --public-url | --package-file | --development-images | --acknowledge)
        [[ $# -ge 2 && -n $2 && $2 != --* ]] || fail "Missing value for $1."
        case "$1" in
          --channel) CHANNEL=$2 ;;
          --port) PORT=$2 ;;
          --bind) BINDINGS+=("$2") ;;
          --public-url) PUBLIC_URL=$2 ;;
          --package-file) PACKAGE_FILE=$2 ;;
          --development-images) DEVELOPMENT_IMAGES=$2 ;;
          --acknowledge) ACKNOWLEDGEMENTS+=("$2") ;;
        esac
        shift
        ;;
      *) fail "Unknown option $1. Run with --help." ;;
    esac
    shift
  done
  [[ $CHANNEL == stable || $CHANNEL == beta ]] || fail "--channel must be stable or beta."
  if ! [[ $PORT =~ ^[1-9][0-9]{0,4}$ ]] || ((10#$PORT > 65535)); then
    fail "--port must be a port number."
  fi
  if [[ -n $DEVELOPMENT_IMAGES && ( -z $PACKAGE_FILE || $DEVELOPMENT_IMAGES != *,* ) ]]; then
    fail "--development-images SERVER,POSTGRES is for development and needs --package-file."
  fi
  if [[ -n $PACKAGE_FILE && $TILECAST_VERSION == @* ]]; then
    TILECAST_VERSION=${TILECAST_DEVELOPMENT_VERSION:-0.0.0}
  fi

  require_root
  detect_host
  ensure_prerequisites
  check_resources
  ensure_docker
  check_existing
  if [[ $MODE == adopt ]]; then
    # The plan keeps the addresses, port, and settings of the Container
    # installation; installation options do not apply.
    [[ ${#BINDINGS[@]} -eq 0 && -z $PUBLIC_URL && $CHANNEL == stable && -z $DEVELOPMENT_IMAGES ]] ||
      fail "--bind, --public-url, --channel, and --development-images do not apply to an adoption. Change them in Studio after the move."
    install_package
    adopt
    summary
    return
  fi
  if ((${#ACKNOWLEDGEMENTS[@]} > 0)) || [[ $ADOPT == yes ]]; then
    fail "--adopt and --acknowledge apply only on a host that runs Tilecast Container."
  fi
  choose_bindings
  check_ports
  install_package
  if [[ $RESUME == yes ]]; then
    # init holds the state file lock. The containers keep running while
    # the Supervisor is stopped.
    systemctl stop tilecast-supervisor.socket tilecast-supervisor-server.socket tilecast-supervisor.service 2>/dev/null || true
  fi
  provision
  start_and_wait
  ensure_setup_code
  summary
}

if [[ -z ${BASH_SOURCE[0]:-} || ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
