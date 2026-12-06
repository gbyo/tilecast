---
name: tilecast-managed
description: Implement or review Tilecast Managed installation, Supervisor, adoption, network configuration, update transactions, backup and restore, rollback, repair, and interrupted recovery.
---

# Work on Tilecast Managed

Read [Managed](../../../docs/tilecast-managed.md), [decision record](../../../docs/adr/tilecast-managed.md), [threat model](../../../docs/tilecast-managed-threat-model.md), [updates and backups](../../../docs/tilecast-managed-updates.md), [adoption and recovery](../../../docs/tilecast-managed-adoption.md), [release trust](../../../docs/tilecast-managed-release-trust.md) and the relevant sections of [REVIEW.md](../../../REVIEW.md). Check the current release, installer pins, host matrix and launch gate evidence against [Release process](../../../docs/release-process.md); a signed package or public installer is not by itself host qualification. Treat phase records as dated evidence rather than current implementation plans.

1. Trace the transaction from request and authorization through durable intent, staging, validation, commit, external side effects, rollback material, and history. Identify which process owns state, secrets, system resources and installation identity.
2. Reuse the established transaction primitives, pending-operation guard, and state store. Trace desired, applied and known-good generations separately; preserve schema compatibility and avoid duplicated recovery logic. Check older persisted records and upgrade/adoption behavior.
3. Use an operation-by-operation crash matrix: interruption before/after each durable write, service action, or commit, then restart with the same persisted state. Check idempotent recovery, retry, cancellation where permitted, concurrent requests, stale records, and rollback failure.
4. Preserve existing installation identity, volumes, credentials, user-pinned configuration, permissions and rollback references. Never silently adopt an unmanaged installation, publish secrets, or weaken trust, update verification or network validation.
5. Keep Supervisor/Server/Studio, setup advisor and installer contracts aligned. Select Managed or Container according to current host support and operator needs. Test a fresh installation, adoption of an existing one, upgrade, failed activation, restart, reboot, recovery and rollback using disposable fixtures or hosts, never the operator's live deployment without explicit authorization. Use `tilecast-signing` for TUF, immutable inventories and provenance changes; do not substitute a registry tag for verified release selection.

Report the actual version and target branch, launch-gate evidence where relevant, test boundaries, and remaining system-level qualification. Do not dispatch releases, install on real hosts, or mutate production state solely because this skill was loaded.
