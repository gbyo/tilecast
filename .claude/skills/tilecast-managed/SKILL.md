---
name: tilecast-managed
description: Implement or review Tilecast Managed installation, Supervisor, adoption, network configuration, update transactions, backup and restore, rollback, repair, and interrupted recovery.
---

# Work on Tilecast Managed

Managed development may be on a stacked feature branch rather than main. On the target branch, locate `docs/adr/tilecast-managed.md`, `docs/tilecast-managed.md`, `docs/tilecast-managed-threat-model.md`, the phase-specific qualification and operation documents, and the implementation and tests. If those paths are absent, locate the current equivalents rather than guessing. Read [Deployment](../../../docs/deployment.md), [Release process](../../../docs/release-process.md), and relevant Managed sections of [REVIEW.md](../../../REVIEW.md). Do not infer a shipped Managed feature from a branch plan.

1. Trace the transaction from request and authorization through durable intent, staging, validation, commit, external side effects, rollback material, and history. Identify which process owns state, secrets, system resources and installation identity.
2. Reuse the established transaction primitives, pending-operation guard, and state store in the target branch. Preserve phase/compatibility boundaries and avoid duplicated recovery logic. Check older persisted records and upgrade/adoption behavior.
3. Use an operation-by-operation crash matrix: interruption before/after each durable write, service action, or commit, then restart with the same persisted state. Check idempotent recovery, retry, cancellation where permitted, concurrent requests, stale records, and rollback failure.
4. Preserve existing installation identity, volumes, credentials, user-pinned configuration, permissions and rollback references. Never silently adopt an unmanaged installation, publish secrets, or weaken trust, update verification or network validation.
5. Keep Supervisor/Server/Studio contracts aligned. Test a fresh installation, adoption of an existing one, upgrade, failed activation, restart, recovery and rollback using disposable fixtures or containers, never the operator's live deployment without explicit authorization.

Report the actual target branch and applicable phase, test boundaries, and remaining system-level qualification. Do not dispatch releases, install on real hosts, or mutate production state solely because this skill was loaded.
