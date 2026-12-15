---
name: tilecast-verify-change
description: Select and run Tilecast's relevant tests, generators, build, formatting, contract checks, and cross-platform verification before handing off a code change or pull request.
---

# Verify a Tilecast change

Read [Testing and CI](../../../docs/testing.md), the root `Makefile`, and the affected area's instructions. Use the actual PR base for stacked work or a valid comparison ref for local work.

1. Inspect tracked and untracked changes with `git status --short`, then determine affected consumers. Use `node scripts/ci/affected.mjs --base <base-ref> --head HEAD` for commits and `node scripts/ci/affected.mjs <changed-path> ...` for work in progress (include new and deleted paths).
2. Run the focused regression test first. For quick iteration use `make quick TILECAST_DEV_BASE=<base-ref>` or a focused workspace/package test. Check prerequisites with `make doctor AREA=<area>`.
3. Follow the selected workflows for merge-grade checks:
   - Studio: Vitest, lint, build, localization and architecture checks; Demo Mode journeys when behavior crosses the API.
   - Server/CLI: affected Go packages, route/contract parity, and database tests with an isolated `TEST_DATABASE_URL`.
   - Shared native Player: `make player-check player-test`, conformance fixtures and the affected host checks. Edge: `make edge-check edge-test`; Windows: `make windows-check windows-test`; Android: `make android-check`; macOS: `make macos-check macos-test`.
   - Extensions: `npm run extensions:check` and relevant runtime or package tests. Use the owning generator and `make generated-check` when generated outputs change.
   - Managed, Mosaic and setup relay: follow their own workflow and contract checks in [Managed](../../../docs/tilecast-managed.md), [Mosaic operations](../../../docs/mosaic-operations.md) and [Phone setup](../../../docs/phone-setup.md). Exercise release verification, consent and relay envelope/expiry boundaries where applicable, using isolated infrastructure. For trust-path changes use `tilecast-security` and `tilecast-signing` as applicable.
   - Docs: `make docs-check` and `npm run docs:build`; CI: `npm run test:ci`.
   - Agent Skills: `node scripts/ci/agent-skills.mjs --sync`, `node scripts/ci/agent-skills.mjs --check`, and `node --test scripts/ci/agent-skills.test.mjs`. Review the canonical diffs and generated mirrors; product builds are not needed for a skill-only change.
4. Run applicable broader checks from the guide, including `make check` when the toolchains are available. Do not change tests just to pass or treat a static check as proof of runtime behavior.
5. Inspect the final diff and status for accidental artifacts, drift, or unrelated changes.

Report each actual command, pass/fail/skip and reason, and scope of remaining emulator, OS, physical-device or release validation. Do not claim unrun checks passed.
