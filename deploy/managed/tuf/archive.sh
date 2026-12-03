#!/usr/bin/env bash
# A published branch must never be silently reset to root-only state.
set -euo pipefail
checkout="$1"
out="$2"
[[ "$(git -C "$checkout" rev-parse --is-shallow-repository)" == false ]]
if [[ ! -f "$checkout/metadata/timestamp.json" ]] &&
   [[ -n "$(git -C "$checkout" log -1 --format=%H -- metadata/timestamp.json)" ]]; then
  echo 'The publication state has been removed. Restore from branch history; never reinitialize.' >&2
  exit 1
fi
git -C "$checkout" archive HEAD | tar -x -C "$out"
