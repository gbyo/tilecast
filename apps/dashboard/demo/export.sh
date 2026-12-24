#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d /tmp/tilecast-export.XXXXXXXX)
trap 'if [[ -n "${pid:-}" ]]; then kill "$pid" || true; wait "$pid" || true; fi; pg_ctl -D "$tmp/db" -m fast stop || true; rm -rf "$tmp"' EXIT
(cd ../../server && go build -o "$tmp/server" ./cmd/tilecast-server)
initdb -D "$tmp/db" -A trust -U demo >/dev/null
pg_ctl -D "$tmp/db" -l "$tmp/postgres.log" -o "-k $tmp -h ''" start
port=$(node -e 'const s = require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
url="http://127.0.0.1:$port"
env -i PATH="$PATH" HOME="$tmp" TILECAST_ENV=demo TILECAST_DEMO_SCENARIO=ninety-six \
  TILECAST_HTTP_ADDR="127.0.0.1:$port" TILECAST_PUBLIC_URL="$url" TILECAST_MDNS_ENABLED=false \
  TILECAST_DATABASE_URL="postgres://demo@/postgres?host=$tmp&sslmode=disable" \
  TILECAST_MEDIA_ROOT="$tmp/media" TILECAST_UPDATE_ROOT="$tmp/updates" TILECAST_BACKUP_ROOT="$tmp/backups" \
  TILECAST_FFMPEG_PATH="$(command -v ffmpeg)" TILECAST_FFPROBE_PATH="$(command -v ffprobe)" \
  TILECAST_SECRETS_KEY_FILE="$tmp/key" TILECAST_MEDIA_RESERVED_FREE_BYTES=1 TILECAST_LOG_LEVEL=warn "$tmp/server" &
pid=$!
for i in {1..120}; do
  kill -0 "$pid"
  if curl -fs "$url/readyz" >/dev/null; then
    node export.mjs "$url"
    exit
  fi
  sleep 1
done
exit 1
