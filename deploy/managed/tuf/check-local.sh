#!/usr/bin/env bash
# Independent read-back using the exact client shipped in Supervisor.
set -euo pipefail
state="$(cd "$1" && pwd)"
version="${2:-}"
anchor="${3:-$(pwd)/apps/supervisor/internal/release/trust/root.json}"
port_file="$(mktemp)"
python3 - "$state" "$port_file" <<'PY' &
import http.server
import sys
from functools import partial
with http.server.ThreadingHTTPServer(("127.0.0.1", 0), partial(http.server.SimpleHTTPRequestHandler, directory=sys.argv[1])) as server:
    with open(sys.argv[2], "w") as file:
        file.write(str(server.server_port))
    server.serve_forever()
PY
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -f "$port_file"' EXIT
for _ in {1..50}; do
  [[ -s "$port_file" ]] && break
  sleep 0.1
done
port="$(cat "$port_file")"
[[ "$port" =~ ^[0-9]+$ ]]
args=(--trust-root "$anchor" --metadata-url "http://127.0.0.1:$port/metadata/" --targets-url "http://127.0.0.1:$port/targets/" --warn 12h)
(
  cd apps/supervisor
  export GOWORK=off
  go run ./cmd/tilecast-tuf-check "${args[@]}"
  if [[ -n $version ]]; then
    go run ./cmd/tilecast-tuf-check "${args[@]}" --version "$version"
  fi
)
