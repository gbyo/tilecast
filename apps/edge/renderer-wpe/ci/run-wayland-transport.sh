#!/usr/bin/env bash
# Run in a disposable tilecast-edge-dev container with user namespaces enabled.
set -euo pipefail
cd /src/apps/edge
cmake -S renderer-wpe -B /target/renderer-prod -G Ninja -DTILECAST_ALLOW_UNSANDBOXED_WEBKIT=OFF
cmake --build /target/renderer-prod
cmake -S session-bridge -B /target/bridge -G Ninja
cmake --build /target/bridge
renderer-wpe/assemble-runtime.sh /target/wayland-runtime
python3 renderer-wpe/tests/wayland_transport_e2e.py \
  --renderer /target/renderer-prod/tilecast-renderer-wpe \
  --connector /target/bridge/tilecast-wayland-connector \
  --logind /target/renderer-prod/wayland-logind-fixture \
  --runtime /target/wayland-runtime \
  --gst /target/renderer-prod/gstreamer-1.0
