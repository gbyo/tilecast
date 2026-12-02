#!/usr/bin/env bash
# Guest half of the Tilecast Managed qualification harness. qualify.py
# copies this file and the artifacts under test into a disposable Lima VM
# and runs one step at a time as root:
#
#   bash guest.sh STEP
#
# Every step prints result lines, which qualify.py collects:
#
#   TCQ-RESULT|<scenario id>|<passed|failed|blocked|not-run>|<detail>
#
# Secrets that a step creates (the setup code, the Owner password, the
# session) stay in /root/tcq, which is mode 0700, and never reach a result
# line. Never run this file on a host you care about.
set -uo pipefail

WORK=/root/tcq
INPUT=/var/tmp/tcq
PORT=8080
TUF=127.0.0.1:8700
umask 077
mkdir -p "$WORK"
chmod 0700 "$WORK"

# Seconds since boot. Deadlines use it because the wall clock of a fresh
# VM can jump when time synchronization starts, and bash SECONDS follows
# the wall clock.
now() { local up; read -r up _ </proc/uptime; echo "${up%.*}"; }

result() { printf 'TCQ-RESULT|%s|%s|%s\n' "$1" "$2" "${3//|//}"; }
pass() { result "$1" passed "$2"; }
fail() { result "$1" failed "$2"; }
blocked() { result "$1" blocked "$2"; }

# The values qualify.py passes for this run.
# shellcheck disable=SC1091
. "$INPUT/run.env"

lan_address() {
  ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") {print $(i + 1); exit}}'
}

installer() {
  bash "$INPUT/install.sh" "$@" </dev/null
}

# The development installation: the package and images under test, which
# are not part of a published release.
development_args() {
  DEV=(--package-file "$INPUT/$PACKAGE" --development-images "$SERVER_IMAGE,$(cat "$WORK/postgres-image" 2>/dev/null)")
}

ready() {
  curl -fsS -o /dev/null --max-time 5 "http://$1:$PORT/readyz" 2>/dev/null
}

wait_ready() {
  local deadline=$(($(now) + ${2:-300}))
  until ready "$1"; do
    (($(now) < deadline)) || return 1
    sleep 3
  done
}

package_installed() {
  dpkg-query -W -f '${Status}' tilecast-supervisor 2>/dev/null | grep -q 'install ok installed'
}

# --- steps ----------------------------------------------------------------

# Debian 11 is not supported. The real installer runs in a private mount
# namespace that shows it the os-release file of Debian 11.
step_unsupported() {
  local id=install.unsupported-host-refused fake output status=0
  fake=$WORK/os-release-debian-11
  printf '%s\n' 'PRETTY_NAME="Debian GNU/Linux 11 (bullseye)"' 'NAME="Debian GNU/Linux"' 'VERSION_ID="11"' \
    'VERSION="11 (bullseye)"' 'VERSION_CODENAME=bullseye' 'ID=debian' >"$fake"
  output=$(unshare --mount --propagation private bash -c "mount --bind '$fake' \"\$(readlink -f /etc/os-release)\" && bash '$INPUT/install.sh' --yes" 2>&1 </dev/null) || status=$?
  printf '%s\n' "$output" >"$WORK/unsupported.log"
  if ((status != 0)) && grep -q 'is not supported' <<<"$output" && ! package_installed && ! command -v docker >/dev/null; then
    pass $id "Debian 11 refused before any change: $(grep -m1 'not supported' <<<"$output")"
  else
    fail $id "exit $status; see unsupported.log"
  fi
}

# Without Docker and without --install-docker, a run that cannot ask
# stops and changes nothing.
step_no_docker_refused() {
  local output status=0
  development_args
  output=$(installer --yes "${DEV[@]}" 2>&1) || status=$?
  printf '%s\n' "$output" >"$WORK/no-docker.log"
  if ((status != 0)) && grep -q 'Docker Engine is not installed' <<<"$output" && ! package_installed; then
    echo "TCQ-NOTE|noninteractive-docker-refusal|ok"
  else
    echo "TCQ-NOTE|noninteractive-docker-refusal|unexpected exit $status"
  fi
}

# The installer's own Docker installation (install_docker in install.sh)
# on a host without Docker. The images under test are not published, so
# they are loaded right after.
step_docker() {
  local id=install.clean-host-without-docker output status=0
  if command -v docker >/dev/null; then
    fail $id "Docker was already present on the fresh VM"
    return
  fi
  output=$(bash -c "source '$INPUT/install.sh'; INSTALL_DOCKER=yes ASSUME_YES=yes; detect_host && ensure_prerequisites && ensure_docker" 2>&1 </dev/null) || status=$?
  printf '%s\n' "$output" >"$WORK/docker.log"
  if ((status != 0)); then
    fail $id "the installer could not install Docker Engine; see docker.log"
    return
  fi
  local version groups
  version=$(docker version --format '{{.Server.Version}}')
  groups=$(getent group docker | cut -d: -f4)
  docker load -i "$INPUT/server.tar" >/dev/null || {
    fail $id "the Server image under test did not load"
    return
  }
  docker image inspect "$SERVER_IMAGE" >/dev/null || {
    fail $id "$SERVER_IMAGE does not resolve after docker load"
    return
  }
  docker pull -q "$POSTGRES_TAG" >/dev/null || {
    blocked $id "docker pull $POSTGRES_TAG failed"
    return
  }
  docker image inspect "$POSTGRES_TAG" --format '{{index .RepoDigests 0}}' | sed 's|^postgres@|docker.io/library/postgres@|' >"$WORK/postgres-image"
  echo "TCQ-NOTE|docker|Docker Engine $version from download.docker.com; docker group members: ${groups:-none}"
  # The installer step is checked with the installation run below.
  echo "$version" >"$WORK/docker-version"
  systemctl show docker.service -p ActiveEnterTimestampMonotonic --value >"$WORK/docker-started"
}

# Something unrelated that the installation must not touch.
step_unrelated() {
  # A long-running container from an image that is already on the host.
  docker run -d --name tcq-unrelated --restart unless-stopped -v tcq-unrelated-data:/data \
    --entrypoint /bin/sh "$(cat "$WORK/postgres-image")" -c 'echo keep > /data/marker; exec sleep infinity' >"$WORK/unrelated-id"
  sleep 2
  docker exec tcq-unrelated cat /data/marker >/dev/null && echo "TCQ-NOTE|unrelated|container $(cut -c1-12 "$WORK/unrelated-id") started"
}

unrelated_intact() {
  local id state marker
  id=$(docker inspect tcq-unrelated --format '{{.Id}}' 2>/dev/null) || return 1
  state=$(docker inspect tcq-unrelated --format '{{.State.Status}}')
  marker=$(docker exec tcq-unrelated cat /data/marker 2>/dev/null)
  [[ $id == "$(cat "$WORK/unrelated-id")" && $state == running && $marker == keep ]]
}

step_port_conflict() {
  local id=install.port-conflict-refused output status=0 listener
  python3 -m http.server "$PORT" --bind 0.0.0.0 >/dev/null 2>&1 &
  listener=$!
  sleep 1
  output=$(development_args; installer --yes "${DEV[@]}" 2>&1) || status=$?
  kill "$listener" 2>/dev/null
  wait "$listener" 2>/dev/null
  printf '%s\n' "$output" >"$WORK/port-conflict.log"
  if ((status != 0)) && grep -q "Port $PORT .* is already in use" <<<"$output" && ! package_installed; then
    pass $id "refused before the package was installed: $(grep -m1 'already in use' <<<"$output" | sed 's/^Tilecast: //')"
  else
    fail $id "exit $status; see port-conflict.log"
  fi
}

# The Supervisor package refuses release metadata it cannot reach, an
# unattested Server image, and every fault of the signed flow, before it
# creates any state. The disposable repository (qualify.py builds it from
# apps/supervisor/internal/release/releasetest/qualification) signs one
# release that names the images under test.
step_signed_flow() {
  if ! DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$INPUT/$PACKAGE" >/dev/null; then
    blocked install.release-metadata-unavailable "the package did not install"
    return
  fi
  local repo=$WORK/tuf
  rm -rf "$repo"
  mkdir -p "$repo"
  "$INPUT/tuf-repository" --dir "$repo" --listen "$TUF" --version "$RELEASE_VERSION" --commit "$COMMIT" \
    --server-image "$SERVER_IMAGE" --server-platforms "linux/$ARCH" --postgres-image "$(cat "$WORK/postgres-image")" \
    --packages "$INPUT/$PACKAGE" >"$WORK/tuf.log" 2>&1 &
  echo $! >"$WORK/tuf.pid"
  local deadline=$(($(now) + 30))
  until curl -fsS -o /dev/null "http://$TUF/metadata/timestamp.json"; do
    (($(now) < deadline)) || {
      blocked install.release-metadata-unavailable "the disposable TUF repository did not start"
      return
    }
    sleep 1
  done
  verified_init() {
    tilecast-supervisor init --channel stable --version "$RELEASE_VERSION" --bind "127.0.0.1:$PORT" \
      --trust-root "$repo/root.json" --trust-metadata-url "http://$TUF/metadata/" --trust-targets-url "http://$TUF/targets/" 2>&1
  }
  control() { curl -fsS -X POST "http://$TUF/_control/$1" >/dev/null; }
  nothing_created() { [[ ! -e /var/lib/tilecast/supervisor.db ]] && [[ -z $(docker ps -aq --filter label=org.tilecast.managed=true) ]]; }
  check() {
    local id=$1 pattern=$2 output status=0
    output=$(verified_init) || status=$?
    printf '%s\n' "$output" >"$WORK/$id.log"
    if ((status != 0)) && grep -Eqi "$pattern" <<<"$output" && nothing_created; then
      pass "$id" "init refused, nothing created: $(grep -Eim1 "$pattern" <<<"$output")"
    else
      fail "$id" "exit $status; see $id.log"
    fi
  }
  control unavailable
  check install.release-metadata-unavailable 'cannot be reached|unreachable|unavailable'
  control available
  # The signed metadata verifies; the Server image of this branch has no
  # GitHub build provenance, so the verified path must stop there.
  check trust.unattested-server-image-refused 'provenance|attestation'
  control rotate-root
  check trust.root-rotation-followed 'provenance|attestation'
  control publish
  check trust.refresh-after-publish 'provenance|attestation'
  control rollback
  check trust.rollback-refused 'does not verify|rollback|version'
  control publish
  control tamper
  check trust.tampered-target-refused 'does not verify|hash|length'
  control expire
  check trust.expired-metadata-refused 'expired'
  kill "$(cat "$WORK/tuf.pid")" 2>/dev/null
  # The trust state of these attempts must not carry into the installation.
  rm -rf /var/lib/tilecast/release
}

# The installation run. It is interrupted once, after provisioning, and
# run again unchanged.
step_install() {
  local first status=0 output
  development_args; installer --yes "${DEV[@]}" >"$WORK/install-interrupted.log" 2>&1 &
  first=$!
  local deadline=$(($(now) + 600))
  until [[ -e /var/lib/tilecast/supervisor.db ]] && systemctl is-active --quiet tilecast-supervisor.service; do
    if ! kill -0 "$first" 2>/dev/null || (($(now) >= deadline)); then
      break
    fi
    sleep 0.5
  done
  if kill -0 "$first" 2>/dev/null; then
    pkill -KILL -P "$first" 2>/dev/null
    kill -KILL "$first" 2>/dev/null
    echo "TCQ-NOTE|interrupt|installer killed after provisioning, while waiting for readiness"
  else
    echo "TCQ-NOTE|interrupt|the first run ended before it could be interrupted"
  fi
  wait "$first" 2>/dev/null
  output=$(development_args; installer --yes "${DEV[@]}" 2>&1) || status=$?
  printf '%s\n' "$output" | sed -E 's/(Setup code: *)[^ ]+/\1<redacted>/' >"$WORK/install.log"
  sed -n 's/^ *Setup code: \([^ ]*\).*/\1/p' <<<"$output" | head -n1 >"$WORK/setup-code"

  if ((status == 0)) && grep -q 'Resuming' <<<"$output"; then
    pass install.interrupted-and-rerun "the second run resumed the interrupted installation and completed"
  else
    fail install.interrupted-and-rerun "rerun exit $status; see install.log"
  fi
  if ((status == 0)); then
    pass install.noninteractive "--yes with no terminal completed without a question"
  else
    fail install.noninteractive "exit $status"
  fi
  if ((status == 0)) && grep -q 'Docker Engine: API' <<<"$output" &&
    [[ $(docker version --format '{{.Server.Version}}') == "$(cat "$WORK/docker-version")" ]] &&
    [[ $(systemctl show docker.service -p ActiveEnterTimestampMonotonic --value) == "$(cat "$WORK/docker-started")" ]]; then
    pass install.existing-docker-engine "the installer used the running Docker Engine $(cat "$WORK/docker-version") without reinstalling or restarting it"
    pass install.clean-host-without-docker "Docker Engine came from the installer's install_docker on a host without Docker; the installation completed"
  else
    fail install.existing-docker-engine "Docker changed during the installation, or the installation failed"
    fail install.clean-host-without-docker "the installation did not complete"
  fi
  if unrelated_intact; then
    pass install.unrelated-containers-preserved "the unrelated container, its volume and data are unchanged"
  else
    fail install.unrelated-containers-preserved "the unrelated container changed"
  fi
  if [[ -s $WORK/setup-code ]] && grep -q 'expires at' <<<"$output$(cat "$WORK/install-interrupted.log")"; then
    pass install.setup-code-issued "the installer printed a one-time setup code"
  else
    fail install.setup-code-issued "no setup code in the installer output"
  fi
  local lan
  lan=$(lan_address)
  if wait_ready 127.0.0.1 60 && wait_ready "$lan" 60; then
    pass install.no-manual-configuration "Tilecast answers on 127.0.0.1 and $lan:$PORT with no step after the installer"
    pass network.local-access "readyz answers on the LAN address $lan of the default route (checked from the guest)"
  else
    fail install.no-manual-configuration "readyz did not answer on 127.0.0.1 and $lan"
    fail network.local-access "readyz did not answer on $lan"
  fi
}

api() {
  local method=$1 path=$2 body=${3:-}
  local args=(-sS -o "$WORK/api-body" -w '%{http_code}' -X "$method" -b "$WORK/cookies" -c "$WORK/cookies"
    -H 'Content-Type: application/json' -H "Origin: http://127.0.0.1:$PORT")
  [[ -s $WORK/csrf ]] && args+=(-H "X-CSRF-Token: $(cat "$WORK/csrf")")
  [[ -n $body ]] && args+=(--data "$body")
  curl "${args[@]}" "http://127.0.0.1:$PORT/api/v1$path"
}

step_onboarding() {
  local id=install.studio-onboarding code password status
  code=$(cat "$WORK/setup-code")
  password=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 24)
  printf '%s' "$password" >"$WORK/owner-password"
  rm -f "$WORK/cookies" "$WORK/csrf"
  status=$(api POST /auth/setup "$(jq -nc --arg c "$code" --arg p "$password" \
    '{organizationName:"Qualification",ownerName:"Qualification Owner",username:"owner",password:$p,setupCode:$c}')")
  if [[ $status != 201 ]]; then
    fail $id "setup answered $status: $(jq -r '.error.code? // empty' "$WORK/api-body")"
    return
  fi
  jq -r .data.csrfToken "$WORK/api-body" >"$WORK/csrf"
  local again
  again=$(curl -sS -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
    --data "$(jq -nc --arg c "$code" '{organizationName:"X",ownerName:"X",username:"x",password:"xxxxxxxxxxxxxxxx",setupCode:$c}')" \
    "http://127.0.0.1:$PORT/api/v1/auth/setup")
  if [[ $again == 409 ]] && [[ $(api GET /playlists) == 200 ]]; then
    pass $id "the setup code created the Owner; a second setup answered 409; the Owner session reads Studio data"
  else
    fail $id "second setup answered $again"
  fi
}

login() {
  rm -f "$WORK/cookies" "$WORK/csrf"
  local status
  status=$(api POST /auth/login "$(jq -nc --arg p "$(cat "$WORK/owner-password")" '{username:"owner",password:$p}')")
  [[ $status == 200 ]] || return 1
  jq -r '.data.csrfToken // empty' "$WORK/api-body" >"$WORK/csrf"
}

step_services() {
  local id=install.services-socket-and-watchdog unit watchdog pid before after
  for unit in tilecast-supervisor.socket tilecast-supervisor-server.socket tilecast-supervisor.service; do
    systemctl is-active --quiet "$unit" || {
      fail $id "$unit is not active"
      return
    }
  done
  watchdog=$(systemctl show tilecast-supervisor.service -p WatchdogUSec --value)
  pid=$(systemctl show tilecast-supervisor.service -p MainPID --value)
  before=$(systemctl show tilecast-supervisor.service -p NRestarts --value)
  # A hung Supervisor stops sending watchdog keep-alives; systemd must
  # restart it. systemd 257 resets NRestarts when the restart also restarts
  # the sockets (PartOf=), so the evidence is a watchdog timeout in the
  # journal and a new main process.
  local since current timedout=no
  since=$(date +%s)
  kill -STOP "$pid"
  local deadline=$(($(now) + 240))
  until current=$(systemctl show tilecast-supervisor.service -p MainPID --value) &&
    [[ $current != 0 && $current != "$pid" ]] && systemctl is-active --quiet tilecast-supervisor.service; do
    (($(now) < deadline)) || break
    sleep 2
  done
  # Let a process that systemd never replaced run again for later steps.
  kill -CONT "$pid" 2>/dev/null || true
  after=$(systemctl show tilecast-supervisor.service -p NRestarts --value)
  local waited=$(($(now) - deadline + 240))
  # Read the journal first: with pipefail, grep -q closing the pipe early
  # would fail the pipeline.
  local journal
  journal=$(journalctl -u tilecast-supervisor.service --since "@$since" --no-pager 2>/dev/null || true)
  grep -q "Watchdog timeout" <<<"$journal" && timedout=yes
  if [[ $timedout == yes && $current != "$pid" ]] && tilecast-admin --quiet status >/dev/null 2>&1 && ready 127.0.0.1; then
    pass $id "three units active; watchdog $watchdog restarted a stopped Supervisor (process $pid -> $current, NRestarts $before -> $after); Tilecast kept answering"
  else
    fail $id "watchdog $watchdog; timeout logged: $timedout; process $pid -> ${current:-none}; NRestarts $before -> $after after ${waited}s"
  fi
}

# The current network settings, as Studio reads them.
network_view() {
  [[ $(api GET /system/managed/network) == 200 ]] && jq -c .data "$WORK/api-body"
}

# Requests a network change built by a jq filter over the current
# settings and prints the job answer. The loopback recovery binding on
# 127.0.0.1:$PORT stays published through every change.
network_change() {
  local view body status
  # A change that rolled back restarts the Server.
  wait_ready 127.0.0.1 180 && login || return 1
  view=$(network_view) || return 1
  # network_wait ignores the result of an earlier change.
  jq -r '.lastResult.id // empty' <<<"$view" >"$WORK/network-previous"
  body=$(jq -c "{revision, network: (.network | $1), tokenAction: \"keep\", confirm: true, acknowledgePasskeys: true}" <<<"$view")
  # The Supervisor allows one network change every 30 seconds.
  local _
  for _ in 1 2 3; do
    status=$(api POST /system/managed/network/changes "$body")
    [[ $status == 429 ]] || break
    sleep 31
  done
  [[ $status == 202 ]] || {
    echo "change answered $status: $(jq -r '.error.code? // empty' "$WORK/api-body")"
    return 1
  }
}

# Waits until the transaction reaches a phase in $1 (a regular
# expression) and prints the view.
network_wait() {
  local deadline=$(($(now) + ${2:-240})) view phase
  while (($(now) < deadline)); do
    if view=$(network_view); then
      phase=$(jq -r --arg old "$(cat "$WORK/network-previous" 2>/dev/null)" \
        '.transaction.phase // (.lastResult | select(. != null and .id != $old) | .phase) // empty' <<<"$view")
      if [[ $phase =~ ^($1)$ ]]; then
        printf '%s\n' "$view"
        return 0
      fi
    else
      # The Server restarts while the change applies.
      login >/dev/null 2>&1 || true
    fi
    sleep 3
  done
  echo "timed out in phase ${phase:-unknown}" >&2
  return 1
}

# Confirms a pending change from the new Studio origin, as Studio does
# after the browser reaches the new address.
network_confirm() {
  local id=$1 origin=$2
  curl -sS -o "$WORK/api-body" -w '%{http_code}' -X POST -b "$WORK/cookies" -c "$WORK/cookies" \
    -H 'Content-Type: application/json' -H "Origin: $origin" -H "X-CSRF-Token: $(cat "$WORK/csrf")" \
    --data "$(jq -nc --arg id "$id" '{id: $id}')" "http://127.0.0.1:$PORT/api/v1/system/managed/network/transaction/confirm"
}

step_network() {
  local lan view id status
  lan=$(lan_address)
  login || {
    blocked network.change-confirmed "the Owner could not sign in"
    blocked network.change-rolled-back "the Owner could not sign in"
    return
  }

  # Discovery needs no confirmation: the Studio origin does not change.
  if network_change '.discovery.enabled = true' >"$WORK/network-discovery.log" 2>&1 &&
    view=$(network_wait 'committed|rolled-back|rollback-failed|rejected') &&
    [[ $(jq -r '.transaction.phase // .lastResult.phase' <<<"$view") == committed ]]; then
    echo "TCQ-NOTE|discovery|enabled through the Studio network API; discovery state $(jq -r '.discovery.state' <<<"$view")"
  else
    echo "TCQ-NOTE|discovery|could not be enabled; see network-discovery.log"
  fi

  # A port change moves the Studio origin, so it waits for the Owner to
  # confirm from the new address.
  local next=8090
  if ! network_change ".local.port = $next" >"$WORK/network-confirm.log" 2>&1; then
    fail network.change-confirmed "$(cat "$WORK/network-confirm.log")"
  elif ! view=$(network_wait 'awaiting-confirmation|committed|rolled-back|rollback-failed|rejected' 2>>"$WORK/network-confirm.log"); then
    fail network.change-confirmed "no confirmation request; see network-confirm.log"
  elif [[ $(jq -r '.transaction.phase // empty' <<<"$view") != awaiting-confirmation ]]; then
    fail network.change-confirmed "the change ended as $(jq -r '.transaction.phase // .lastResult.phase // empty' <<<"$view") without confirmation"
  else
    id=$(jq -r '.transaction.id' <<<"$view")
    curl -fsS -o /dev/null --max-time 5 "http://$lan:$next/readyz" 2>/dev/null || echo "the candidate address did not answer" >>"$WORK/network-confirm.log"
    login
    status=$(network_confirm "$id" "$(jq -r '.transaction.candidateOrigin' <<<"$view")")
    if [[ $status == 200 ]] && view=$(network_wait 'committed|rolled-back|rollback-failed' 2>>"$WORK/network-confirm.log") &&
      [[ $(jq -r '.transaction.phase // .lastResult.phase' <<<"$view") == committed ]] &&
      [[ $(jq -r '.network.local.port' <<<"$view") == "$next" ]] &&
      PORT=$next wait_ready "$lan" 180; then
      pass network.change-confirmed "port $PORT -> $next applied, confirmed from the new Studio origin $(jq -r '.studioOrigin' <<<"$view"), committed; readyz answers there and the loopback recovery port stays"
    else
      fail network.change-confirmed "confirm answered $status; final phase $(jq -r '.transaction.phase // .lastResult.phase // empty' <<<"$view")"
    fi
  fi

  # A change that the Owner cancels returns to the previous settings.
  local before=$next other=8091
  if ! network_change ".local.port = $other" >"$WORK/network-cancel.log" 2>&1; then
    fail network.change-rolled-back "$(cat "$WORK/network-cancel.log")"
  elif ! view=$(network_wait 'awaiting-confirmation|committed|rolled-back|rollback-failed|rejected' 2>>"$WORK/network-cancel.log") ||
    [[ $(jq -r '.transaction.phase // empty' <<<"$view") != awaiting-confirmation ]]; then
    fail network.change-rolled-back "no confirmation request; see network-cancel.log"
  else
    id=$(jq -r '.transaction.id' <<<"$view")
    login
    status=$(api POST /system/managed/network/transaction/cancel "$(jq -nc --arg id "$id" '{id: $id}')")
    if [[ $status == 200 ]] && view=$(network_wait 'committed|rolled-back|rollback-failed' 2>>"$WORK/network-cancel.log") &&
      [[ $(jq -r '.transaction.phase // .lastResult.phase' <<<"$view") == rolled-back ]] &&
      [[ $(jq -r '.network.local.port' <<<"$view") == "$before" ]] &&
      PORT=$before wait_ready "$lan" 180 &&
      ! curl -fsS -o /dev/null --max-time 5 "http://$lan:$other/readyz" 2>/dev/null; then
      pass network.change-rolled-back "port $before -> $other cancelled before confirmation; rolled back to $before, which answers again"
    else
      fail network.change-rolled-back "cancel answered $status; final phase $(jq -r '.transaction.phase // .lastResult.phase // empty' <<<"$view"), port $(jq -r '.network.local.port' <<<"$view")"
    fi
  fi

  # Return to the default port for the later steps.
  if network_change ".local.port = $PORT" >>"$WORK/network-confirm.log" 2>&1 &&
    view=$(network_wait 'awaiting-confirmation' 2>>"$WORK/network-confirm.log"); then
    login
    network_confirm "$(jq -r '.transaction.id' <<<"$view")" "$(jq -r '.transaction.candidateOrigin' <<<"$view")" >/dev/null
    network_wait 'committed|rolled-back|rollback-failed' >/dev/null 2>>"$WORK/network-confirm.log"
  fi
  wait_ready "$lan" 120 || echo "TCQ-NOTE|network|the LAN address did not answer on $PORT after the changes"
}

step_avahi() {
  local id=network.avahi-discovery
  if ! DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends avahi-daemon avahi-utils >/dev/null 2>&1; then
    blocked $id "avahi-daemon could not be installed"
    return
  fi
  local deadline=$(($(now) + 90)) found=''
  until [[ -n $found ]]; do
    found=$(avahi-browse -rpt _tilecast._tcp 2>/dev/null | grep '^=' | head -n1)
    (($(now) < deadline)) || break
    [[ -n $found ]] || sleep 5
  done
  if [[ -n $found ]] && grep -q 'base-url=' <<<"$found"; then
    pass $id "with avahi-daemon installed (a Recommends the installer skips), _tilecast._tcp is advertised: $(grep -o '"base-url=[^"]*"' <<<"$found")"
  else
    fail $id "no _tilecast._tcp record within 90 seconds of starting avahi-daemon"
  fi
}

step_backup_restore() {
  local id=updates.offline-restore archive
  login || {
    fail $id "the Owner could not sign in"
    return
  }
  if ! tilecast-admin backup create --yes >"$WORK/backup-create.log" 2>&1; then
    fail $id "backup create failed; see backup-create.log"
    return
  fi
  archive=$(tilecast-admin --json backup list 2>/dev/null | jq -r '[.[]? // .archives[]? | select(.status == "complete")] | sort_by(.createdAt) | last | .fileName // empty')
  [[ -n $archive ]] || {
    fail $id "the new archive is not in the catalog"
    return
  }
  if ! wait_ready 127.0.0.1 180 || ! login; then
    fail $id "Tilecast did not come back after the backup"
    return
  fi
  local created
  created=$(api POST /playlists '{"name":"after the backup","description":"","sourceType":"static"}')
  [[ $created == 201 ]] || {
    fail $id "creating a playlist answered $created"
    return
  }
  if ! tilecast-admin backup restore "$archive" --yes >"$WORK/restore.log" 2>&1; then
    fail $id "restore failed; see restore.log"
    return
  fi
  if ! wait_ready 127.0.0.1 300 || ! login; then
    fail $id "the Owner could not sign in after the restore"
    return
  fi
  local listed
  listed=$(api GET /playlists)
  # The list is a page: {"data": {"items": [...]}}.
  if [[ $listed != 200 ]] || ! jq -e '.data.items | type == "array"' "$WORK/api-body" >/dev/null; then
    fail $id "listing playlists after the restore answered $listed"
    return
  fi
  if ! jq -e '[.data.items[] | select(.name == "after the backup")] | length == 0' "$WORK/api-body" >/dev/null; then
    fail $id "the playlist created after the backup survived the restore"
    return
  fi
  pass $id "backup create, a change, and restore of $archive with the Server stopped; the change is gone and the Owner signs in"
}

# Before and after a real guest reboot (qualify.py reboots the VM).
step_boot_id() { cat /proc/sys/kernel/random/boot_id; }

step_after_reboot() {
  local lan
  lan=$(lan_address)
  # The step can start while systemd is still starting the units, so wait
  # for them. A unit that fails stops the wait.
  local units_ok=no unit state deadline=$(($(now) + 300))
  while (($(now) < deadline)); do
    units_ok=yes
    for unit in tilecast-supervisor.socket tilecast-supervisor-server.socket tilecast-supervisor.service; do
      state=$(systemctl is-active "$unit" 2>/dev/null || true)
      [[ $state == failed ]] && deadline=0
      [[ $state == active ]] || units_ok=no
    done
    [[ $units_ok == yes ]] && break
    sleep 2
  done
  if [[ $units_ok == yes ]] && wait_ready 127.0.0.1 600 && wait_ready "$lan" 120 && login; then
    pass install.guest-reboot-recovers "after a kernel reboot (new boot_id) the units started, Tilecast answered, and the Owner signed in"
    pass network.guest-reboot "after the reboot Tilecast answered on the LAN address $lan"
  else
    fail install.guest-reboot-recovers "units active: $units_ok; see journal"
    fail network.guest-reboot "Tilecast did not answer on $lan after the reboot"
  fi
  if unrelated_intact; then
    echo "TCQ-NOTE|unrelated-after-reboot|unchanged"
  else
    fail install.unrelated-containers-preserved "the unrelated container changed across the reboot"
  fi
}

step_collect() {
  local out=$WORK/collect
  rm -rf "$out"
  mkdir -p "$out"
  cp "$WORK"/*.log "$out/" 2>/dev/null
  journalctl -u tilecast-supervisor.service -u tilecast-supervisor.socket --no-pager -o short-iso >"$out/journal.log" 2>&1
  tilecast-admin --json status >"$out/status.json" 2>&1
  tilecast-admin doctor >"$out/doctor.log" 2>&1
  {
    uname -a
    cat /etc/os-release
    docker version 2>&1
    dpkg-query -W tilecast-supervisor docker-ce containerd.io 2>&1
    docker image ls --digests 2>&1
  } >"$out/versions.log"
  # Redact what must never leave the VM.
  local code password csrf
  code=$(cat "$WORK/setup-code" 2>/dev/null)
  password=$(cat "$WORK/owner-password" 2>/dev/null)
  csrf=$(cat "$WORK/csrf" 2>/dev/null)
  for secret in "$code" "$password" "$csrf"; do
    [[ -n $secret ]] && grep -rlF -- "$secret" "$out" | xargs -r sed -i "s|$secret|<redacted>|g"
  done
  sed -i -E 's/(Setup code: *)[A-Za-z0-9-]+/\1<redacted>/; s/(tc_device_)[A-Za-z0-9._-]+/\1<redacted>/g' "$out"/*
  tar -C "$out" -czf /var/tmp/tcq/collect.tgz .
  chmod 0644 /var/tmp/tcq/collect.tgz
}

"step_$1"
