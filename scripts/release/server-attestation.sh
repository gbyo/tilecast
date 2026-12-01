#!/usr/bin/env bash
# A release resume may verify and reuse a signature, but never re-sign a
# recorded digest. A tag-only resume can issue its first attestation.
set -euo pipefail

verify() {
  gh attestation verify "oci://$IMAGE" --bundle-from-oci \
    --repo "$GITHUB_REPOSITORY" \
    --cert-identity "https://github.com/$GITHUB_REPOSITORY/.github/workflows/server-release.yml@refs/heads/main" \
    --source-ref refs/heads/main --source-digest "$GITHUB_SHA" \
    --predicate-type https://slsa.dev/provenance/v1
}

case "${1:-}" in
  verify) verify ;;
  check)
    if [[ -z $EXISTING_DIGEST ]]; then
      echo 'sign=true' >> "$GITHUB_OUTPUT"
    elif verify; then
      echo 'sign=false' >> "$GITHUB_OUTPUT"
    elif [[ -n $RECORDED_DIGEST ]]; then
      echo "Cannot verify the recorded image's attestation. Investigate before resuming; it will not be re-signed." >&2
      exit 1
    else
      # The build may have stopped after publishing but before signing.
      # Require a successful, empty GitHub attestation lookup. If a
      # signature exists but OCI verification failed, stop instead.
      remaining=$(gh api "repos/$GITHUB_REPOSITORY/attestations/${IMAGE##*@}?predicate_type=provenance&per_page=1" |
        jq -er '.attestations | arrays | length')
      if [[ $remaining != 0 ]]; then
        echo "An attestation exists but could not be verified from the registry. Refusing to re-sign." >&2
        exit 1
      fi
      echo 'sign=true' >> "$GITHUB_OUTPUT"
    fi
    ;;
  *) echo 'Usage: server-attestation.sh check|verify' >&2; exit 2 ;;
esac
