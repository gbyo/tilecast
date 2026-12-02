#!/usr/bin/env bash
# Bind the version tag to the digest selected by the release workflow.
set -euo pipefail

check() {
  local expected_digest="${EXISTING_DIGEST:-$BUILT_DIGEST}"
  if ! [[ "$expected_digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Missing or invalid Server image digest from the build or resume step." >&2
    return 1
  fi
  if [[ "$PUBLISHED_DIGEST" != "$expected_digest" ]]; then
    echo "The version tag names $PUBLISHED_DIGEST, not the expected $expected_digest." >&2
    return 1
  fi
  echo "digest=$expected_digest" >> "$GITHUB_OUTPUT"
}

verify() {
  local repository_url="https://github.com/$GITHUB_REPOSITORY"
  if ! gh attestation verify "oci://$IMAGE" --bundle-from-oci \
      --repo "$GITHUB_REPOSITORY" \
      --cert-identity "$repository_url/.github/workflows/server-release.yml@refs/heads/main" \
      --source-ref refs/heads/main --source-digest "$GITHUB_SHA" \
      --predicate-type https://slsa.dev/provenance/v1 --format json |
    jq -e --arg caller "$repository_url/.github/workflows/release.yml@refs/heads/main" \
      'any(.[]; .verificationResult.signature.certificate.buildConfigURI == $caller)' >/dev/null; then
    echo "No verified Server image attestation from the coordinated release workflow." >&2
    return 1
  fi
}

case "${1:-}" in
  verify) verify ;;
  check) check ;;
  *) echo 'Usage: server-attestation.sh check|verify' >&2; exit 2 ;;
esac
