#!/usr/bin/env bash
# Run after run-migrate-e2e.sh has built the signed release's test inputs.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/require-webkit-userns.sh"
target=${1:-tilecast-edge-target}
name=tilecast-wayland-preflight-e2e
docker run -d --name "$name" --privileged --tmpfs /run --tmpfs /run/lock \
  -v "$PWD:/src:ro" -v "$target:/target:ro" "${TILECAST_MIGRATE_IMAGE:-tilecast-edge-migrate-e2e}" >/dev/null
cleanup() {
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
    require_webkit_userns "$name"
    if ! docker exec "$name" python3 /src/apps/edge/ci/wayland_preflight_e2e.py; then
      docker exec "$name" journalctl --no-pager -b -n 80 \
        -u tilecast-renderer-wayland-probe.service -u tilecast-renderer-wayland-probe.socket \
        -u tilecast-renderer.service -u tilecast-edge.service || true
      exit 1
    fi
    ;;
  *) echo "the preflight container did not boot: $state" >&2; exit 1 ;;
esac
