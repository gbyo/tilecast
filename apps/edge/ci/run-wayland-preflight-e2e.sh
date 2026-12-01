#!/usr/bin/env bash
# Run after run-migrate-e2e.sh has built the signed release's test inputs.
set -euo pipefail
target=${1:-tilecast-edge-target}
name=tilecast-wayland-preflight-e2e
docker run -d --name "$name" --privileged --tmpfs /run --tmpfs /run/lock \
  -v "$PWD:/src:ro" -v "$target:/target:ro" "${TILECAST_MIGRATE_IMAGE:-tilecast-edge-migrate-e2e}" >/dev/null
userns_setting=
cleanup() {
  if [ -n "$userns_setting" ]; then
    docker exec "$name" sysctl -w "kernel.apparmor_restrict_unprivileged_userns=$userns_setting" >/dev/null 2>&1 || true
  fi
  docker rm -f "$name" >/dev/null
}
trap cleanup EXIT
for _ in $(seq 1 45); do
  state=$(docker exec "$name" systemctl is-system-running 2>/dev/null || true)
  case "$state" in running|degraded) break ;; esac
  sleep 1
done
case "$state" in
  running|degraded)
    # The signed playback check runs WebKit with bubblewrap enabled.
    userns_setting=$(docker exec "$name" sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || true)
    if [ -n "$userns_setting" ]; then
      docker exec "$name" sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 >/dev/null
    fi
    if ! docker exec "$name" python3 /src/apps/edge/ci/wayland_preflight_e2e.py; then
      docker exec "$name" journalctl --no-pager -b -n 80 \
        -u tilecast-renderer-wayland-probe.service -u tilecast-renderer-wayland-probe.socket \
        -u tilecast-renderer.service -u tilecast-edge.service || true
      exit 1
    fi
    ;;
  *) echo "the preflight container did not boot: $state" >&2; exit 1 ;;
esac
