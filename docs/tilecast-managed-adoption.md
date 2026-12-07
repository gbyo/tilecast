# Tilecast Managed adoption and recovery

Status: Phase 6 (development, qualification pending). Tilecast Managed is
not a public install option.

This document specifies the host transactions of Phase 6: adoption of a
Tilecast Container installation, the return to Tilecast Container (detach
and attach), and the restore of an installation onto a fresh Managed host.
It also states the transaction rules that all Supervisor host changes
share. The threat model is in
[`tilecast-managed-threat-model.md`](tilecast-managed-threat-model.md#adoption-detach-and-recovery-phase-6).
The qualification record is
[`tilecast-managed-phase6-qualification.md`](tilecast-managed-phase6-qualification.md).

## Shared transaction rules

Package `internal/txn` holds the primitives. It does not run steps, retry,
or schedule. The job manager runs each operation. Each operation keeps its
own phases, its own rollback, and its own rule for when a failure rolls
forward.

| Primitive      | Contract                                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Header`       | Every record embeds it: ID, kind, job ID, phase, decision, and times. It contains no secret.                                                                    |
| `Journal[R]`   | One durable record of one kind. `Begin` refuses a second record. A successful store has reached stable storage. An unreadable record counts as pending.         |
| `Decision`     | Undecided, `commit`, or `rollback`. Deciding the same outcome again succeeds. Changing a decision fails.                                                        |
| `Vault[P]`     | The protected rollback payload. It is a root-only file of the secret store, written once before the first change. A second `Seal` with different content fails. |
| `Guard`        | The ordered list of transaction checks. Any pending transaction refuses other host changes. The order is the order of startup recovery.                         |
| `StateRecord`  | A journal backend in the bbolt state file.                                                                                                                      |
| `SecretRecord` | A journal backend in a root-only secret file, for records that carry a secret.                                                                                  |

The rules:

1. Write the phase before the step that it names. After a crash, the phase
   tells what may have happened.
2. Make the commit decision durable before the first effect that a
   rollback cannot undo without loss of acknowledged work. After a commit
   decision, recovery goes forward only. A rollback decision is final in
   the same way. If a Server transaction commits independently, its
   durable outcome is authoritative. Record that outcome before starting
   the Server or discarding the rollback vault.
3. Remove the record last. Until then, other host changes are refused.
4. Every step is idempotent. A step checks what already happened, so a
   rollback or a roll-forward that a crash interrupted runs again from the
   start.

Updates, adoption, detach, and installation restore use `Journal`.
Adoption and installation restore also use `Vault`. Network and settings
changes keep their Phase 3 and Phase 4 records and take part through the
`Guard`.

## Package responsibilities

| Package               | Responsibility                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `internal/txn`        | Transaction primitives. No Docker, no network, no policy.                                                                                                     |
| `internal/adoption`   | Pure discovery, classification, plan, and translation from a typed `Snapshot`. No Docker calls, no file reads, no Compose execution.                          |
| `internal/runtime`    | Typed Docker Engine inspection through Moby to build a `Snapshot`, and the stop, remove, and create steps on containers of one named Compose project.         |
| `internal/deployment` | The compiled Compose template, `DesiredState` validation, and the project check. compose-go loads only the rendered template, never a file from the host.     |
| `internal/supervisor` | The adoption, detach, attach, and restore transactions, recovery at startup, the recovery session, and the guard.                                             |
| `internal/api`        | The management socket (local administrators) and the restricted link socket (the Server). The link has only the recovery operations that this document lists. |
| `internal/admincli`   | `tilecast-admin` commands. It talks only to the management socket.                                                                                            |

## Adoption

Adoption makes a running Tilecast Container installation a Managed
installation. It keeps the database and data volumes.

### Discovery

`tilecast-admin adopt discover` reads the Docker Engine. It never reads
the administrator's `compose.yml` or `.env` and never runs Compose
configuration from the host. Compose labels are facts about a container;
a label alone never makes a container Tilecast.

A container is a Tilecast Server when it runs the Server entry point with a
database setting. A candidate project is adoptable only when it has:

- exactly one Server, created by Docker Compose, from the approved
  repository, with a registry digest;
- one PostgreSQL container of its own with a named volume and no published
  port;
- the data volume at `/data` and no other mount;
- no extra service, privilege, device, host namespace, custom command,
  entry point, user, or security option, and at most one tunnel connector;
- a running Server.

Each failed condition is a blocker with a code, for example
`extra_service` or `published_database`. Discovery also reports Tilecast
data volumes that no container mounts. It never adopts them.

### Plan

`tilecast-admin adopt plan [project]` returns a plan without secrets:

- the release: the signed inventory whose Server digest equals the digest
  of the running image. A tag is never trusted. Versions before 0.28.0 are
  refused; update the Container installation first.
- the source identity, read from the running Server;
- the translation from container settings to `DesiredState`, with the
  names of dropped variables. The plan keeps a valid custom Player release
  public signing policy (`TILECAST_PLAYER_RELEASE_ML_DSA_POLICY`). The Server
  still enforces its embedded trust policy;
- the acknowledgements that the plan needs;
- a fingerprint of the facts the plan depends on. Verification times and
  live volume usage are not part of the fingerprint. Apply still checks
  that sufficient storage is available.

| Acknowledgement       | Meaning                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `narrow-binding`      | Managed publishes Tilecast on fewer addresses than the source.                            |
| `studio-origin`       | The Studio origin changes.                                                                |
| `discovery`           | LAN discovery changes.                                                                    |
| `dropped-credentials` | A credential that Managed does not support is not carried over.                           |
| `dropped-environment` | Variables that Managed does not support are not carried over. The plan lists their names. |

### Apply

`tilecast-admin adopt apply [project] --fingerprint <hex> [--acknowledge ID]...`
builds the plan again and refuses a different fingerprint or a missing
acknowledgement. The phases, each recorded before its step:

| Phase               | Step                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `prepared`          | Seal the vault: the creation configuration of each source container and the value of each imported secret. |
| `importing-secrets` | Create the secrets. An existing secret must hold the same value; any other value stops the adoption.       |
| `generation-stored` | Store the fenced Managed generation.                                                                       |
| `stopping-source`   | Stop the source containers.                                                                                |
| `removing-source`   | Remove the source containers. Volumes stay.                                                                |
| `backup-running`    | Make a verified archive of the stopped installation with its own Server image.                             |
| `starting`          | Start the fenced Managed deployment on the same volumes.                                                   |
| `verified`          | The Managed Server is ready with the same installation identity.                                           |
| `committing`        | Store the commit decision with the unfenced generation, then remove the fence.                             |

Before the commit decision, a failure or a crash restores the source: the
Managed services stop, the source containers are created again from the
vault, the imported secrets are removed, and the host is no longer a
Managed installation. The archive stays as evidence. After the decision,
recovery finishes the Managed installation.

`tilecast-admin adopt status` shows an unresolved adoption.
`tilecast-admin adopt recover` resolves it in a job.

### Installer

`install.sh` looks for a Compose project named `tilecast` that the
Supervisor does not manage.

- With a terminal, it asks whether to adopt. On yes, it starts the
  Supervisor, shows the plan, and applies it with the shown fingerprint.
- Without a terminal, it stops unless `--adopt` is given. `--adopt` takes
  `--acknowledge ID` for each required acknowledgement. It refuses
  `--bind`, `--public-url`, `--channel`, and `--development-images`,
  because adoption keeps the source settings.
- On a detached installation, it points to `tilecast-admin attach`.

## Detach and attach

`tilecast-admin detach plan` lists what a return to Tilecast Container
exports, by variable name. `tilecast-admin detach apply` needs a local
administrator. No Studio or Server operation can start it.

| Phase       | Step                                                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `exporting` | Write `compose.yml` and `.env` to `/etc/tilecast/container`, root only. Each file is written to a temporary name and renamed. |
| `stopping`  | Stop the Managed services. Volumes stay.                                                                                      |
| `detached`  | Commit: the installation method is `detached`. Nothing reconciles, and every other host change is refused.                    |

A rollback before the commit starts the Managed services again and removes
the exported `.env` and `compose.yml` files. After the commit, the operator starts the project with
`docker compose` in that directory.

`tilecast-admin attach` returns a detached installation without change.
The Container project must be stopped. Attach starts only PostgreSQL
first and checks its schema against the saved Server image. If the
schema is newer, or the check fails, the installation stays detached.
Attach needs a Server image that supports the database status command.
On success, the exported files are removed so another detach can run.
Re-adoption of a detached
installation is not supported in Phase 6.

## Installation restore

An installation restore replaces a fresh Managed installation with an
installation from a backup. It is the first-run choice of a fresh host and
the disaster recovery of a replacement host. It is the only restore that
replaces the installation identity. Ordinary restores keep refusing an
identity mismatch.

### Sources

- **Local archive.** An archive in the Server backup root. To bring one
  from the host, run `tilecast-admin recovery import <file>`. The Server
  verifies and registers the archive in its catalog. Studio cannot
  upload an archive. The Presentation Network key of the archive is
  optional, from the Container `.env`; without it, Players must receive
  stored Wi-Fi credentials again.
- **Plugin secret keys.** The keys of plugin secrets stay on the old host.
  When the restore plan names missing keys, the Supervisor restores with
  `--confirm-unreadable-secrets` and records `plugin-secrets` as
  credentials to enter again. It needs the Server feature
  `restore-unreadable-secrets`. See
  [`plugin-secrets.md`](plugin-secrets.md).
- **Off-site repository.** The newest archive of an installation in a
  Restic repository. The repository holds a recovery document per
  installation. The document is untrusted until it parses completely: its
  identities are UUIDs, its key is 32 bytes of hex, its archive name is
  valid, and its deployment passes validation. Listings never return the
  key.

### Authorization

A local administrator can restore at any time before first-run setup with
`tilecast-admin recovery installations` and `tilecast-admin recovery restore`.

Studio uses a recovery session:

1. The Server verifies the setup code without consuming it.
2. The Server asks the Supervisor for a session on the restricted socket.
3. The Supervisor issues `tc_recovery_` and 64 hex characters, returns it
   once, and stores only its SHA-256 hash with the installation ID and an
   expiry of two hours. A new session replaces the previous one.
4. Studio sends the token in the `X-Tilecast-Recovery` header. The Server
   checks its format and whether setup is still required. The Supervisor
   checks the hash in constant time, the installation ID, expiry, and
   first-run setup state. Read-only job polling checks the session without
   requiring the Server to answer the setup probe.

Every recovery operation also requires a fresh Managed installation, no
unresolved transaction, and a Server that still waits for first-run setup.

### Server API

All routes are under `/api/v1/setup/recovery`. They are available only
when the setup code is required and the Supervisor link supports
`recovery-session`. `GET /api/v1/auth/status` reports this as
`restoreAvailable`.

| Route                   | Purpose                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `POST session`          | Exchange the setup code for a recovery session. Login rate limit.                          |
| `DELETE session`        | End the session.                                                                           |
| `GET archives`          | Local archives by catalog ID.                                                              |
| `GET offsite`           | The configured off-site repository, without credentials.                                   |
| `PUT offsite`           | Connect an existing repository. The password is required. No repository is created.        |
| `POST offsite/host-key` | Scan an SFTP host key for confirmation.                                                    |
| `GET installations`     | Installations that the repository can restore.                                             |
| `POST restore`          | Start the restore. Needs `confirm: "RESTORE"`. A local archive is named by its catalog ID. |
| `GET jobs/{id}`         | Follow the restore job.                                                                    |

The request and response schemas are in `docs/openapi/core.yaml`.

### Transaction

An off-site restore first stages the archive into the backup root. This
changes nothing that the fresh installation uses. An import never replaces
an archive. If an earlier import stopped after it published the archive and
before it registered it, a new import of the same bytes completes the
registration. An import of different bytes with the same name fails with
`archive_exists`. Then the transaction starts:

| Phase       | Step                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| `prepared`  | Seal the vault with the current Presentation Network key and the key to install. Begin the record.     |
| `restoring` | Restore with `--expect-installation-id`. On failure, the restore command puts the fresh database back. |
| `restored`  | Commit decision. Install the key and the identity, end the recovery session, and start the Server.     |

If the restore command fails or its result is lost, the Supervisor asks
the Server maintenance command to settle any interrupted database and file
restore under its exclusive database lock. The persisted installation
identity (which is absent before normal setup) establishes whether the
archive committed. The Supervisor records that decision before starting
the Server or removing the vault. If the outcome cannot be verified, the
record and vault stay in place for another recovery attempt.
After the commit, recovery installs the key and recreates the Server if
its secret files changed. A restore cannot roll back after the decision; the fresh
installation had no accounts to lose. `tilecast-admin recovery recover`
resolves an interrupted restore.

When the session ends because the restore committed, Studio reads
`/api/v1/auth/status`. When setup is no longer required, it shows that the
installation was restored and returns to sign-in.

## Research

Phase 6 reviewed the adoption and recovery models of comparable
self-hosted platforms in their public documentation.

| Project        | Pattern                                                                      | Decision                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Home Assistant | Onboarding offers a restore from a backup before the first account exists.   | Adopted: the first-run restore offer. Rejected: a restore that anyone who reaches a fresh instance can start; Tilecast requires the setup code. |
| Home Assistant | An emergency kit holds the backup encryption key apart from the backup.      | Adopted: the recovery document and the recovery material of Phase 5.                                                                            |
| YunoHost       | A restore onto a fresh server is an alternative to the post-install step.    | Adopted: restore onto a fresh installation only. Rejected: per-application shell restore scripts.                                               |
| Runtipi        | Applications are Compose files from application store repositories.          | Rejected: Managed never runs Compose configuration that it did not compile.                                                                     |
| CasaOS         | Existing containers appear in the dashboard and can be managed there.        | Rejected: marking existing containers as managed. Adopted: inspect what runs before any change.                                                 |
| Coolify        | Database backups go to S3-compatible storage and restore from the dashboard. | Adopted: S3-compatible off-site repositories. Rejected: arbitrary Compose deployments.                                                          |

## Limitations

- No real Debian or Ubuntu VM, reboot, or physical-host test has run.
- Re-adoption after a detach is not supported. Use `attach`.
- Studio cannot upload an archive. Use `tilecast-admin recovery import`.
- A restore cannot roll back after its commit decision.
- Adoption needs a Server of version 0.28.0 or later with a digest that a
  signed release names. Verified adoption needs the first signed release
  inventory.
