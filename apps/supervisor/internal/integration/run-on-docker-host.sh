#!/usr/bin/env bash
# Runs TestNetworkingOnDockerHost on the Docker host.
#
# The network test needs what a Managed host has: the published ports, the
# Caddy admin socket, netlink, and mDNS of the machine that runs Docker. With
# Docker Desktop, colima, or a remote Engine that is not this machine, so the
# test binary runs in a container on the Docker host with host networking,
# the Docker socket, and its own D-Bus and Avahi daemons.
#
#   docker build -f deploy/docker/Dockerfile -t tilecast/server:managed-it .
#   apps/supervisor/internal/integration/run-on-docker-host.sh tilecast/server:managed-it
set -euo pipefail

server_image=${1:?usage: run-on-docker-host.sh SERVER_IMAGE}
here=$(cd "$(dirname "$0")" && pwd)
module=$(cd "$here/../.." && pwd)
work=${TILECAST_IT_WORK:-$HOME/.cache/tilecast-it}
mkdir -p "$work"

case $(docker info --format '{{.Architecture}}') in
  x86_64 | amd64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "unsupported Docker Engine architecture" >&2; exit 1 ;;
esac
(cd "$module" && GOWORK=off GOOS=linux GOARCH=$arch CGO_ENABLED=0 go test -c -o "$work/integration.test" ./internal/integration/)

docker build -q -t tilecast-it-host - >/dev/null <<'DOCKERFILE'
FROM debian:13-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      avahi-daemon avahi-utils dbus ca-certificates procps iproute2 && rm -rf /var/lib/apt/lists/*
DOCKERFILE

# The run directory is a path on the Docker host. The Supervisor creates
# the proxy admin socket there, and the proxy container mounts it.
run_dir=/run/tilecast-it
docker run --rm --network host \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$run_dir:$run_dir" \
  -v "$work:/work:ro" \
  -e TILECAST_SUPERVISOR_DOCKER=1 -e TILECAST_IT_ON_HOST=1 \
  -e TILECAST_IT_SERVER_IMAGE="$server_image" -e TILECAST_IT_RUN_DIR="$run_dir" \
  -e DOCKER_HOST=unix:///var/run/docker.sock -e TESTCONTAINERS_RYUK_DISABLED=true \
  tilecast-it-host sh -ec '
    mkdir -p /run/dbus /run/avahi-daemon
    dbus-daemon --system --fork
    avahi-daemon --daemonize --no-drop-root --no-rlimits
    exec /work/integration.test -test.run TestNetworkingOnDockerHost -test.v -test.timeout 45m
  '
