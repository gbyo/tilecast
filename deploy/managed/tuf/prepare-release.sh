#!/usr/bin/env bash
# Read only: authenticate the immutable coordinated release before it can
# enter the protected signing job. Never execute code from release assets.
set -euo pipefail
version="$1"
out="$2"
python3 scripts/release/release_version.py tag "v$version"
[[ "$GITHUB_REPOSITORY" = gbyo/tilecast && "$GITHUB_REF" = refs/heads/main ]]
tag="v$version"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# The tag is an immutable published coordinated release, and the release
# commit must still belong to main. Never build or attest in this workflow.
gh api "repos/$GITHUB_REPOSITORY/releases/tags/$tag" > "$tmp/release.json"
jq -e --arg tag "$tag" '.tag_name == $tag and .draft == false and .immutable == true' "$tmp/release.json" >/dev/null
git fetch --no-tags origin "refs/tags/$tag:refs/tags/$tag"
commit="$(git rev-parse "$tag^{commit}")"
git merge-base --is-ancestor "$commit" HEAD
mkdir "$tmp/assets"
gh release download "$tag" --repo "$GITHUB_REPOSITORY" --dir "$tmp/assets" \
  --pattern tilecast-release.json --pattern 'tilecast-supervisor_*' --pattern 'tilecast-managed-install.sh*'
manifest="$tmp/assets/tilecast-release.json"
jq -e --arg repo "$GITHUB_REPOSITORY" --arg commit "$commit" --arg version "$version" \
  '.repository == $repo and .commit == $commit and .version == $version' "$manifest" >/dev/null
jq -e --slurpfile release "$tmp/release.json" '(.channel == "beta") == $release[0].prerelease' "$manifest" >/dev/null
git show "$commit:deploy/managed/release.json" > "$tmp/managed.json"
python3 scripts/release/managed_release.py attest --version "$version" --assets "$tmp/assets" \
  --source-digest "$commit" --out "$tmp/attestations.json"
python3 scripts/release/managed_release.py verify --version "$version" --assets "$tmp/assets" \
  --attestations "$tmp/attestations.json" > "$tmp/verified.json"
jq -e '.components == ["managed-amd64","managed-arm64","managed-installer"] and .problems == []' "$tmp/verified.json" >/dev/null

# Verify the exact Server digest from the original build commit, including
# inherited images. Use the established release workflow identity check.
image="$(jq -er '.components[] | select(.id == "server" and .status == "available") | .image+"@"+.digest' "$manifest")"
[[ "$image" =~ ^ghcr\.io/gbyo/tilecast-server@sha256:[0-9a-f]{64}$ ]]
server_commit="$(jq -er '. as $r | .components[] | select(.id == "server") | if .origin == "inherited" then .source.commit else $r.commit end' "$manifest")"
[[ "$server_commit" =~ ^[0-9a-f]{40}$ ]]
IMAGE="$image" GITHUB_SHA="$server_commit" bash scripts/release/server-attestation.sh verify
# Read back actual platform support from the immutable OCI index. Ignore
# additional attestation manifests whose platform is unknown/unknown.
docker buildx imagetools inspect --raw "$image" > "$tmp/image.json"
platforms="$(jq -er '[.manifests[].platform | select(.os == "linux" and (.architecture == "amd64" or .architecture == "arm64")) | .os+"/"+.architecture] | unique | join(",") | select(length > 0)' "$tmp/image.json")"
gh release list --repo "$GITHUB_REPOSITORY" --limit 1000 --json tagName,isDraft,isPrerelease > "$tmp/releases.json"
python3 scripts/release/release_plan.py --tag "$tag" --releases "$tmp/releases.json" > "$tmp/plan.json"
jq -e '.state == "published"' "$tmp/plan.json" >/dev/null
channels="$(jq -r '[.aliases | to_entries[] | select(.value and .key != "latest") | .key] | join(",")' "$tmp/plan.json")"
python3 scripts/release/managed_inventory.py --release-json "$manifest" --managed "$tmp/managed.json" \
  --packages "$tmp/assets" --server-platforms "$platforms" --channels "$channels" --out "$out"
