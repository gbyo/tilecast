#!/usr/bin/env bash
# Tilecast Server installer. The docs build embeds the production Compose file
# below, so installing does not require Git or a second configuration download.
set -euo pipefail

fail() {
  printf 'Tilecast: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'HELP'
Install Tilecast Server with Docker Compose (new installations only).

Usage: bash tilecast-install.sh [options]
  --url URL         Address browsers and Players will use (default: http://localhost:8080)
                    HTTP: localhost or a private IPv4 address; HTTPS: configure your own proxy.
  --port PORT       Host port (default: HTTP URL port, or 8080 for HTTPS).
  --directory PATH  New installation directory (default: $HOME/tilecast).
  --version TAG     stable (default) or a published X.Y.Z version.
  --help            Show this help.

Requires Docker Engine, Docker Compose v2, and OpenSSL. No sudo, Docker
installation, firewall changes, or automatic upgrades are performed.
HELP
}

# This literal is replaced from deploy/docker/compose.yml at docs build time.
write_compose() {
  cat <<'TILECAST_COMPOSE_YAML'
# @TILECAST_COMPOSE_YAML@
TILECAST_COMPOSE_YAML
}

port_valid() {
  [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && (( 10#$1 <= 65535 ))
}

private_ipv4() {
  local address=$1 a b c d octet
  [[ $address =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  IFS=. read -r a b c d <<< "$address"
  for octet in "$a" "$b" "$c" "$d"; do
    [[ $octet =~ ^(0|[1-9][0-9]{0,2})$ ]] && (( 10#$octet <= 255 )) || return 1
  done
  (( a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) ))
}

main() {
  local url='' port='' directory="${HOME:-}/tilecast" version=stable
  while (($#)); do
    case "$1" in
      --help|-h) usage; return 0 ;;
      --url|--port|--directory|--version)
        [[ $# -ge 2 && -n $2 && $2 != --* ]] || fail "Missing value for $1."
        case "$1" in
          --url) url=$2 ;;
          --port) port=$2 ;;
          --directory) directory=$2 ;;
          --version) version=$2 ;;
        esac
        shift 2 ;;
      *) fail "Unknown option $1. Run with --help." ;;
    esac
  done

  [[ -n ${HOME:-} || $directory != /tilecast ]] || fail 'Set HOME or supply --directory.'
  [[ $version == stable || $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
    fail 'Choose stable or a published numeric version (X.Y.Z).'
  [[ -n $directory && $directory != *$'\n'* && $directory != *$'\r'* ]] ||
    fail 'Choose a valid installation directory.'
  [[ $directory == /* ]] || directory="$PWD/$directory"
  [[ ! -e $directory && ! -L $directory ]] ||
    fail "Installation directory already exists: $directory. Existing installations must be updated manually."

  command -v docker >/dev/null || fail 'Install Docker Engine and Docker Compose v2 first: https://docs.docker.com/engine/install/'
  local compose_version
  compose_version=$(docker compose version --short 2>/dev/null) ||
    fail 'Docker Compose v2 is required: https://docs.docker.com/compose/install/'
  [[ $compose_version =~ ^v?[2-9][0-9]*\. || $compose_version =~ ^v?[1-9][0-9]+\. ]] ||
    fail 'Docker Compose v2 or later is required.'
  docker info >/dev/null 2>&1 ||
    fail 'Cannot reach the Docker daemon. Start Docker and use an account with access to it.'
  command -v openssl >/dev/null || fail 'Install OpenSSL first to generate a database password.'

  # The shell environment takes precedence over .env in Compose. Do not let a
  # previous deployment's variables silently replace the new configuration.
  local variable
  while IFS= read -r variable; do
    case "$variable" in
      TILECAST_*|POSTGRES_*|COMPOSE_*|CLOUDFLARE_TUNNEL_TOKEN)
        fail "Unset $variable before running the installer."
        ;;
    esac
  done < <(compgen -e)

  local containers project_volumes volumes
  containers=$(docker ps -a --filter label=com.docker.compose.project=tilecast --quiet) ||
    fail 'Could not inspect existing Docker containers.'
  project_volumes=$(docker volume ls --filter label=com.docker.compose.project=tilecast --quiet) ||
    fail 'Could not inspect existing Docker volumes.'
  volumes=$(docker volume ls --quiet) || fail 'Could not inspect existing Docker volumes.'
  if [[ -n $containers || -n $project_volumes ]] ||
    grep -qxE 'tilecast_(postgres_data|tilecast_data)' <<< "$volumes"; then
    fail 'An existing Tilecast Docker project or data volume was found. Nothing was changed. Use the update instructions at https://tilecast.org/administration/server-updates/'
  fi

  if [[ -z $url ]]; then
    [[ -z $port ]] || port_valid "$port" || fail 'Port must be between 1 and 65535.'
    local default_url="http://localhost:${port:-8080}"
    # Prompt on a real terminal even when the installer arrives via curl | bash.
    # Without a terminal the local-only default is safe for unattended runs.
    if ( : </dev/tty ) 2>/dev/null; then
      printf '%s\n' 'Tilecast Server' 'Enter the address Studio and Players will use.' \
        'For a trusted LAN, use this host’s private IPv4 address (for example http://192.168.1.10:8080).' \
        'For remote access, use your HTTPS hostname and configure a reverse proxy.' >&2
      printf 'Server address [%s]: ' "$default_url" >&2
      read -r url </dev/tty || fail 'No address entered.'
    fi
    url=${url:-$default_url}
  fi

  # Restrict values to an origin (no user info, path, query, whitespace or
  # shell/Compose metacharacters). HTTP is allowed only on explicit local
  # addresses. HTTPS terminates at an operator-managed reverse proxy.
  url=${url%/}
  [[ $url =~ ^(https?)://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)(:([0-9]{1,5}))?$ ]] ||
    fail 'Use an HTTP or HTTPS origin without a path, query, or credentials.'
  local scheme=${BASH_REMATCH[1]} host=${BASH_REMATCH[2]} public_port=${BASH_REMATCH[5]}
  local bind=127.0.0.1 secure=true
  [[ -z $public_port ]] || port_valid "$public_port" || fail 'Invalid port in the server address.'
  if [[ $scheme == http ]]; then
    secure=false
    if [[ $host == localhost || $host == 127.0.0.1 ]]; then
      bind=127.0.0.1
    elif private_ipv4 "$host"; then
      bind=$host
    else
      fail 'Plain HTTP requires localhost or a private IPv4 address. Use HTTPS for a public hostname.'
    fi
    public_port=${public_port:-80}
    [[ -z $port || $port == "$public_port" ]] ||
      fail 'For direct HTTP access, --port must match the server URL port.'
    port=$public_port
  else
    port=${port:-8080}
  fi
  port_valid "$port" || fail 'Port must be between 1 and 65535.'

  local compose password
  compose=$(write_compose)
  [[ $compose == 'name: tilecast'* && $compose != *'@TILECAST_COMPOSE_YAML@'* ]] ||
    fail 'The installer package is incomplete. Download it from https://tilecast.org/install.sh.'
  password=$(openssl rand -hex 32) || fail 'Could not generate a database password.'
  [[ $password =~ ^[a-f0-9]{64}$ ]] || fail 'Could not generate a valid database password.'

  umask 077
  mkdir -- "$directory" || fail "Could not create $directory. Choose a new directory with an existing parent."
  printf '%s\n' "$compose" > "$directory/compose.yml"
  {
    printf 'TILECAST_VERSION=%s\n' "$version"
    printf 'POSTGRES_PASSWORD=%s\n' "$password"
    printf 'TILECAST_BIND_ADDRESS=%s\n' "$bind"
    printf 'TILECAST_PORT=%s\n' "$port"
    printf 'TILECAST_PUBLIC_URL=%s\n' "$url"
    printf 'TILECAST_COOKIE_SECURE=%s\n' "$secure"
  } > "$directory/.env"
  unset password

  printf '\nStarting Tilecast Server (%s) in %s\n' "$version" "$directory"
  local -a dc=(docker compose --project-name tilecast --project-directory "$directory" --env-file "$directory/.env" -f "$directory/compose.yml")
  if ! "${dc[@]}" config --quiet || ! "${dc[@]}" pull server postgres ||
    ! "${dc[@]}" up -d --wait --wait-timeout 180 server postgres; then
    printf 'Tilecast could not start or did not become ready. Your configuration and any data have been preserved.\n' >&2
    printf 'Inspect the logs: cd %q && docker compose logs\n' "$directory" >&2
    exit 1
  fi

  printf '\nTilecast Server is ready.\n'
  if [[ $scheme == https ]]; then
    printf 'Configure your TLS reverse proxy to forward to http://127.0.0.1:%s before visiting Studio.\n' "$port"
  elif [[ $bind == 127.0.0.1 ]]; then
    printf 'Studio is accessible only on this host. For network access, configure a reachable address or HTTPS proxy.\n'
  else
    printf 'HTTP is unencrypted. Keep this address on a trusted LAN; do not forward the port to the internet.\n'
  fi
  printf 'Open %s to create your organization and first Owner account.\n' "$url"
  printf 'Configuration: %s/.env (keep this file private and back it up securely).\n' "$directory"
  printf 'Manage the services: cd %q && docker compose ps\n' "$directory"
  printf 'Documentation: https://tilecast.org/installation/\n'
}

# Keep the invocation last so a truncated streamed download cannot start an
# installation with a partially received function or Compose file.
main "$@"
