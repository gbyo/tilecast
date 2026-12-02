# Managed Phase 6 qualification

This record tracks the Phase 6 requirements in the
[Managed ADR](adr/tilecast-managed.md#phases). The contracts are in
[`tilecast-managed-adoption.md`](tilecast-managed-adoption.md). Source
inspection is not qualification. Do not mark a test as passed until it runs.

## Checks that ran

| Area                 | Evidence                                                                                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared transactions  | `internal/txn` unit tests, a Rapid state-machine test of the journal and decision rules, and `FuzzJournalLoad`.                                                                                             |
| Discovery and plans  | `internal/adoption` unit tests on typed snapshots, a Rapid property test that plans never encode credentials, and `FuzzTranslate`.                                                                                         |
| Adoption transaction | `internal/supervisor` tests of each phase, rollback before the commit decision, roll-forward after it, crash recovery, and a Rapid test that every outcome is all or nothing.                                           |
| Installation restore | `internal/supervisor` tests of sessions, expiry, refusal on a set-up installation, rollback before the decision, roll-forward after it, `FuzzParseRecoveryMaterial`, and `testing/synctest` session expiry. |
| tilecast-admin       | testscript acceptance tests for `adopt`, `detach`, `attach`, and `recovery` against a fake Supervisor on a Unix socket.                                                                                     |
| Installer            | `scripts/release/test_managed_installer.py`: the adoption offer, the noninteractive refusal, `--adopt` with acknowledgements, refused options, and the detached-host message.                               |
| Server API           | PostgreSQL integration tests: the setup code is required, a restore ends with setup, and a Container installation offers no restore.                                                                        |
| OpenAPI              | Lint, and compatibility against `feat/managed-updates` with no breaking change. Regenerated TypeScript and Go clients.                                                                                      |
| Studio               | Typecheck, lint, and Vitest of the setup and System pages.                                                                                                                                                  |

## Remaining qualification

| Requirement             | Remaining work                                                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adoption on a real host | Install a Container release on Debian 12, Debian 13, Ubuntu 22.04, and Ubuntu 24.04 VMs. Adopt it. Check data, media checksums, accounts, Player credentials, and the installation identity. |
| Rollback on a real host | Interrupt adoption at each phase with a Supervisor kill and with a host reboot. Confirm that the Container installation returns, with the same volumes.                                      |
| Detach and attach       | Detach, start the exported project with `docker compose`, stop it, and attach. Confirm that no secret is outside `/etc/tilecast/container`.                                                  |
| Disaster recovery       | Copy an archive off-site from one VM. Install a fresh Managed host on a second VM. Restore from Studio with the setup code. Confirm that the original Players reconnect without pairing.                  |
| Docker integration      | Run adoption and restore in the Testcontainers integration suite with a real Server image.                                                                                                   |
| Studio                  | Browser test of the restore wizard on phone and desktop widths, keyboard use, and the nine locales.                                                                                          |

No Lima VM, real Linux host, or reboot test has run for Phase 6. The
release trust blockers of the ADR also block a verified adoption: without a
TUF repository, no running Server digest matches a signed release.

## Real-host acceptance procedure

Use disposable hosts. Never test adoption on a production installation.

1. On the source VM, install Tilecast Container. Create an Owner, a
   playlist, and a media file. Pair one Player. Record the media checksum,
   the installation ID, and the Player credential ID.
2. Run the Managed installer without a terminal. Confirm that it stops and
   names `--adopt`.
3. Run it with a terminal. Review the plan, accept it, and wait for the job.
   Confirm the data, the media checksum, the installation ID, and that the
   Player reconnects without pairing.
4. On a second source VM, kill the Supervisor in `removing-source` and in
   `starting`. Confirm that recovery restores the Container installation.
   Repeat with a host reboot.
5. Detach the adopted installation. Start the exported project. Confirm
   that it serves the same data. Stop it and attach.
6. Copy an archive off-site. Install a fresh Managed host. Open Studio,
   choose restore, enter the setup code, connect the repository, and
   restore. Confirm the identity and that the Player reconnects.

Record the host distribution, architecture, release versions, image
digests, job results, and logs.
