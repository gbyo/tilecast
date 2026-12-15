---
name: tilecast-fix-ci
description: Diagnose and fix Tilecast GitHub Actions failures, including failed PR checks, flaky jobs, stacked branches, merge-base problems, and failures on main.
---

# Fix Tilecast CI

## Diagnose

1. Identify the PR's actual base, head SHA, and failed workflow run. For main, identify the failing push SHA. Fetch the required refs before comparing them. Read the failed step and its first causal error, not just the aggregate failure.
2. Use [Testing and CI](../../../docs/testing.md) and the workflow under `.github/workflows/`. Determine whether this is a required PR check or Extended validation. Check whether the same failure exists on the base at a comparable revision.
3. Run the affected-area classifier from the root with the real base and head: `node scripts/ci/affected.mjs --base <base-ref> --head HEAD`. Do not substitute main for a stacked PR's parent. Check both the selected area and its consumers.
4. Reproduce the exact failing step using the versions, environment, and fixture setup in its workflow. Use `make doctor AREA=<area>` for missing prerequisites. Distinguish a reproducible code error from missing hardware, a service outage, or an inherited failure.
5. For build OOMs, timeouts or slow jobs, identify the actual process and cgroup/runner limit, capture peak RSS, elapsed time, parallelism, swap and cold/warm cache behavior. Separate TypeScript checking, bundling, Go/Rust compilation and container build steps. Compare equivalent runs using `scripts/ci/timing.mjs` when available. Measure before changing heap limits, runner size or concurrency; keep caches keyed to their actual inputs and preserve release reproducibility.

## Repair and verify

- Fix the owning code, contract, or generator; regenerate outputs with existing targets. Never skip a required check, weaken assertions, relax screenshot tolerances, or change a lockfile merely to make CI green.
- Resolve merge conflicts against the actual PR parent only when needed and authorized. Preserve unrelated changes and avoid rewriting published commits without authorization.
- Run focused checks first, then the selected workflow's full relevant checks. For CI infrastructure changes, run `npm run test:ci` and inspect the required aggregate's fail-closed behavior.
- Recheck the latest head's status after pushing an authorized fix. Do not count old runs, skipped selected jobs, or queued checks as passing.
- Treat advisory diagnostics (including React Doctor) separately from required validation. For Agent Skills changes, use `node scripts/ci/agent-skills.mjs --sync`, then `--check` and `node --test scripts/ci/agent-skills.test.mjs`; do not edit generated mirrors by hand.

Report the failing job, root cause, base/head evidence, exact checks, and remaining failures. If the base is broken, isolate its fix rather than duplicating it across dependent PRs.
