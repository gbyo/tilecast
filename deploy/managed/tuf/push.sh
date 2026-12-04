#!/usr/bin/env bash
# Only call after verification. A competing writer rejects the normal
# fast-forward push; never force-push metadata or drop old root versions.
set -euo pipefail
state="$1"
checkout="$2"
[[ -d "$state/metadata" && -d "$state/targets" ]]
[[ "$(git -C "$checkout" branch --show-current)" == managed-tuf ]]
cp -R "$state/metadata" "$state/targets" "$checkout/"
git -C "$checkout" add -- metadata targets
if ! git -C "$checkout" diff --cached --quiet; then
  git -C "$checkout" -c user.name='github-actions[bot]' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit -m 'Publish signed Tilecast Managed metadata'
  git -C "$checkout" push origin HEAD:refs/heads/managed-tuf
  gh workflow run docs-pages.yml --ref main
fi
