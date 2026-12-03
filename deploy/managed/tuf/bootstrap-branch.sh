#!/usr/bin/env bash
# First production bootstrap only. Creates a public, root-only orphan branch.
# The signed root remains outside the checkout until the explicit anchor PR.
set -euo pipefail
root="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
repo="https://github.com/gbyo/tilecast.git"
uv run --directory deploy/managed/tuf --locked python repository.py verify-root "$root"
jq -e '.signed.version == 1' "$root" >/dev/null
if git ls-remote --exit-code --heads "$repo" refs/heads/managed-tuf; then
  echo 'managed-tuf already exists: restore its history instead of reinitializing.' >&2
  exit 1
else
  [[ $? == 2 ]] || exit 1
fi
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
git init -q -b managed-tuf "$scratch"
mkdir "$scratch/metadata"
cp "$root" "$scratch/metadata/1.root.json"
git -C "$scratch" add metadata/1.root.json
git -C "$scratch" commit -m 'Initialize signed Tilecast Managed trust root'
git -C "$scratch" push "$repo" HEAD:refs/heads/managed-tuf
echo 'Public root-only branch created. Create the anchor PR next.'
