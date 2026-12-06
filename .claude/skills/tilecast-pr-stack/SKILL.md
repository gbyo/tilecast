---
name: tilecast-pr-stack
description: Plan or maintain stacked Tilecast pull requests, determine merge readiness, resolve dependent branch conflicts, and identify redundant or superseded pull requests.
---

# Maintain PR stacks

1. Enumerate the requested PRs with actual base/head branches and SHAs, open/draft status, review state, required checks, and mergeability. Draw the dependency order. A green child does not make its parent merge-ready, and a PR based on a feature branch is not a standalone change.
2. Read [REVIEW.md](../../../REVIEW.md) and compare each PR against its own merge base. Distinguish already merged, superseded, independent, and stacked work using commit and behavior evidence rather than titles. Check whether the purported replacement really includes tests, docs and behavior.
3. For authorized conflict resolution, work from the bottom of the stack upward, integrating the actual new parent. Detect whether the parent merged by squash, merge or rebase before retargeting; verify the child's resulting diff contains only its intended behavior. Preserve child-only changes and do not duplicate parent review fixes. For shared migration-sequence collisions or generated contracts, reconcile the owning source against the actual base and regenerate; never rewrite shipped migrations. Re-fetch branch heads before pushing; do not force-push without explicit authorization.
4. Use [Testing and CI](../../../docs/testing.md) and the CI workflow for each resulting revision. Recheck existing findings and required statuses at the current head, including any new run after the parent changes or merge-queue validation where configured. Do not equate a clean merge with compatibility, approval or a valid current check result.
5. Report a table with PR, parent, blockers, evidence and recommended order. Identify independent work separately from the stack.

If explicitly asked to merge or close, act only on the requested scope after checking current head, base, reviews, checks, dependencies and supersession evidence. Process one parent before its dependent children; inspect their new bases and review state again. Do not merge a draft or bypass protection, and do not close a PR merely because it is conflicting or old.
