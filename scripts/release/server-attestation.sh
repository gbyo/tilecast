#!/usr/bin/env bash
# A release resume may verify and reuse a signature, but never signs an image
# it did not build: neither a recorded digest nor an adopted tag.
set -euo pipefail

# The attestation must come from this workflow on main, called by the
# coordinated release workflow.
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
  check)
    if [[ -z $EXISTING_DIGEST ]]; then
      echo 'sign=true' >> "$GITHUB_OUTPUT"
    elif verify; then
      echo 'sign=false' >> "$GITHUB_OUTPUT"
    elif [[ -n $RECORDED_DIGEST ]]; then
      echo "Cannot verify the recorded image's attestation. Investigate before resuming; it will not be re-signed." >&2
      exit 1
    else
      # A tag that this run did not build is adopted only when its existing
      # attestation verifies. Its annotations are not proof of origin: anyone
      # who can push to the package could have set them. Signing it here would
      # attest an image this workflow cannot show it built.
      echo "The published tag has no verifiable attestation, and this run did not build it. Refusing to sign it." >&2
      echo "Delete the package version $IMAGE and dispatch the release again to rebuild it." >&2
      exit 1
    fi
    ;;
  *) echo 'Usage: server-attestation.sh check|verify' >&2; exit 2 ;;
esac
