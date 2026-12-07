#!/usr/bin/env bash
# One release signing policy for Android, Windows and both Edge manifests.
set -euo pipefail
manifest=${1:?Usage: sign-player-release.sh MANIFEST}
root=$(cd "$(dirname "$0")/../.." && pwd)
public=${TILECAST_UPDATE_MANIFEST_PUBLIC_KEY_FILE:?Set TILECAST_UPDATE_MANIFEST_PUBLIC_KEY_FILE}
legacy=${TILECAST_UPDATE_MANIFEST_PRIVATE_KEY:-}
pq=${TILECAST_PLAYER_RELEASE_ML_DSA_PRIVATE_KEY:-}
verifier=${TILECAST_RELEASE_VERIFIER:-}
if [[ -n $verifier ]]; then
  args=(--manifest "$manifest" --public-key "$public")
  keys=()
  [[ -z $legacy || ! -s $legacy ]] || keys+=(--legacy-sign-key "$legacy")
  [[ -z $pq || ! -s $pq ]] || keys+=(--sign-key "$pq")
  "$verifier" "${args[@]}" "${keys[@]}" > "$manifest.sig"
  "$verifier" "${args[@]}" --signature "$manifest.sig"
else
  # Keep the existing local builder usable before activation. Once a policy
  # is configured, a missing verifier must not silently produce Ed25519.
  if [[ -n ${TILECAST_PLAYER_RELEASE_ML_DSA_POLICY:-} || -n $pq || -n $(cat "$root/apps/server/internal/releasesignature/player-release-policy.txt") ]]; then
    echo 'A Player release policy requires TILECAST_RELEASE_VERIFIER.' >&2
    exit 1
  fi
  openssl pkeyutl -sign -rawin -inkey "${legacy:?Set TILECAST_UPDATE_MANIFEST_PRIVATE_KEY}" -in "$manifest" |
    openssl base64 -A > "$manifest.sig"
  openssl pkeyutl -verify -rawin -pubin -inkey "$public" -in "$manifest" \
    -sigfile <(openssl base64 -d -A -in "$manifest.sig")
fi
