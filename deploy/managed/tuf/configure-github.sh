#!/usr/bin/env bash
# Run by a repository administrator with modern gh and jq.
# This changes only the signing/publishing environments and immutable release setting.
# Do not run with production secrets until the reviewed PR is merged.
set -euo pipefail
repo=gbyo/tilecast
reviewer="${1:?Usage: configure-github.sh REVIEWER /absolute/private/key-directory}"
keydir="${2:?specify the directory containing release.pem and online.pem}"
[[ -f "$keydir/release.pem" && -f "$keydir/online.pem" ]]
[[ "$keydir" = /* ]]
case "$(cd "$keydir" && pwd)" in "$(git rev-parse --show-toplevel)"*) echo 'Keys must be outside the repository' >&2; exit 1;; esac
id="$(gh api "users/$reviewer" --jq .id)"
[[ "$id" =~ ^[0-9]+$ ]]
for env in tuf-release tuf-online release-publish; do
  # Refuse to disturb an unrelated existing protection; repeat safely
  # only when the policy matches the intended main-only branch.
  if gh api "repos/$repo/environments/$env" >/dev/null 2>&1; then
    policies="$(gh api "repos/$repo/environments/$env/deployment-branch-policies" --jq '.branch_policies[] | select(.name != "main" or .type != "branch")')"
    if [[ -n "$policies" ]]; then
      echo "Review existing unexpected branch policy for $env first." >&2
      exit 1
    fi
  fi
  reviewers='[]'
  self=false
  if [[ "$env" = tuf-release ]]; then
    reviewers="$(jq -cn --argjson id "$id" '[{type:"User",id:$id}]')"
    self=true
  fi
  jq -cn --argjson reviewers "$reviewers" --argjson self "$self" \
    '{can_admins_bypass:false,wait_timer:0,prevent_self_review:$self,reviewers:$reviewers,
      deployment_branch_policy:{protected_branches:false,custom_branch_policies:true}}' |
    gh api -X PUT "repos/$repo/environments/$env" --input - >/dev/null
  if ! gh api "repos/$repo/environments/$env/deployment-branch-policies" \
       --jq '.branch_policies[] | select(.name == "main" and .type == "branch") | .id' | grep -q .; then
    gh api -X POST "repos/$repo/environments/$env/deployment-branch-policies" -f name=main -f type=branch >/dev/null
  fi
done
# Check the exact deployed policy before installing secrets.
for env in tuf-release tuf-online release-publish; do
  gh api "repos/$repo/environments/$env" | jq -e --arg env "$env" --argjson id "$id" '
    .can_admins_bypass == false and
    .deployment_branch_policy == {protected_branches:false,custom_branch_policies:true} and
    (if $env == "tuf-release" then
      any(.protection_rules[]; .type == "required_reviewers" and .prevent_self_review == true and
          (.reviewers | length) == 1 and .reviewers[0].reviewer.id == $id)
     else all(.protection_rules[]; .type != "required_reviewers") end)' >/dev/null
  gh api "repos/$repo/environments/$env/deployment-branch-policies" | jq -e '
    .total_count == 1 and .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"' >/dev/null
done
gh api -X PUT "repos/$repo/immutable-releases" --silent
gh api "repos/$repo/immutable-releases" --jq .enabled | grep -qx true
gh secret set TUF_RELEASE_PRIVATE_KEY --repo "$repo" --env tuf-release < "$keydir/release.pem"
gh secret set TUF_ONLINE_PRIVATE_KEY --repo "$repo" --env tuf-online < "$keydir/online.pem"
if ! gh secret list --repo "$repo" --env release-publish --json name --jq '.[].name' | grep -qx RELEASE_IMMUTABILITY_READ_TOKEN; then
  echo 'Before publishing Managed, create a fine-grained token for only this repository (Administration: read, Metadata: read) and set it with:'
  echo '  gh secret set RELEASE_IMMUTABILITY_READ_TOKEN --repo gbyo/tilecast --env release-publish'
fi
echo 'Protected signing/publishing environments and immutable releases configured. Verify main and managed-tuf rulesets separately.'
