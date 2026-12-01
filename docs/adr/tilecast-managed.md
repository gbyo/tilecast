# ADR: Tilecast Managed

Status: accepted for Phase 1. Phases 2 to 7 are proposed in this record and
need their own changes. The threat model is in
[`tilecast-managed-threat-model.md`](../tilecast-managed-threat-model.md). The
engineering contract of the Supervisor is in
[`tilecast-managed.md`](../tilecast-managed.md).

## Context

Tilecast Server runs as a Docker Compose project. The installer in
`deploy/docker/install.sh` writes `compose.yml` and a private `.env`, starts
the project, and then stops. After installation, the administrator changes
`.env`, pulls images, takes backups, and recovers from a failed upgrade with
terminal commands.

The target administrators are schools, libraries, churches, local
governments, nonprofits, and small businesses. Many of them do not maintain
Docker projects. The installation must feel like an appliance: one command
installs it, Studio configures it, and updates and recovery do not require a
terminal.

Tilecast already has these parts. Managed extends them and does not replace
them:

| Existing part                          | Location                                                              | Use in Managed                                                                                                                 |
| -------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Canonical Compose project              | `deploy/docker/compose.yml`                                           | Data layout contract. Managed keeps its project name, volume names, and mount points. A test fails when the two layouts drift. |
| Installer                              | `deploy/docker/install.sh`                                            | Stays the Tilecast Container installer. The Managed bootstrap script is new and smaller (Phase 2).                             |
| Release channels and immutable digests | `docs/release-process.md`, `server-release.yml`                       | Source of the approved Server digests. Managed never follows the `stable` or `latest` tag.                                     |
| Sigstore verification                  | `apps/server/internal/extensions/trust/provenance.go`                 | Pattern and shared code for release verification (Phase 2).                                                                    |
| go-tuf v2                              | already an indirect dependency of the Server through sigstore-go      | Release metadata client (Phase 2).                                                                                             |
| ORAS Go                                | `oras.land/oras-go/v2` in the Server                                  | Registry descriptor reads (Phase 2). No second registry client.                                                                |
| Backups and restore                    | `apps/server/internal/backup`, `tilecast-server backup` and `restore` | The only consistency mechanism for the database and media. The Supervisor coordinates it (Phase 5).                            |
| Advisory lock `74211001`               | `backup.ServerAdvisoryLockID`                                         | Fences a restore against a running Server (Phase 5).                                                                           |
| Readiness                              | `/readyz`                                                             | The Supervisor verifies every change through it.                                                                               |
| mDNS with zeroconf                     | `apps/server/internal/discovery`                                      | Contract for the host-level Avahi advertiser (Phase 4).                                                                        |
| Capabilities                           | `internal/auth/capabilities.go`                                       | Studio System settings require `system.manage`; host operations are Owner-only (Phase 3).                                      |
| Remote CLI with Cobra                  | `apps/cli`                                                            | Unchanged. `tilecast-admin` is a separate local command.                                                                       |

## Decision

### Two installation methods

- **Tilecast Managed** is the recommended method on a supported Linux host.
  A host service, the Tilecast Supervisor, owns the Compose project, its
  secrets, its release life cycle, recovery, discovery, and diagnostics.
  Docker is an internal detail.
- **Tilecast Container** stays supported for administrators who manage their
  own Compose project, orchestrator, database, storage, or proxy. Its files
  and behavior do not change. Studio shows Managed controls only when an
  authenticated Supervisor connection exists.

Tilecast OS is not in scope. The Supervisor does not assume a specific
distribution beyond the support matrix, so a later appliance image can reuse
it.

### One Supervisor service

The Supervisor is one Go program, `apps/supervisor`, with narrow internal
packages. It is not a set of microservices.

| Package               | Responsibility                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `internal/deployment` | Typed desired state, the embedded Compose template, rendering through compose-go, and the closed project policy. |
| `internal/state`      | bbolt state file: installation record, deployment generations, jobs, issues.                                     |
| `internal/jobs`       | Durable jobs, one maintenance lock, phases, checkpoints, progress.                                               |
| `internal/runtime`    | Docker Compose SDK life cycle and Moby inspection.                                                               |
| `internal/secrets`    | Protected host secret files.                                                                                     |
| `internal/supervisor` | The closed set of operations, health checks, and repair issues.                                                  |
| `internal/api`        | Management protocol on a Unix socket with peer-credential authorization.                                         |
| `internal/host`       | systemd socket activation, notification, watchdog, journald, and read-only D-Bus unit state.                     |
| `internal/admincli`   | `tilecast-admin`.                                                                                                |

Release trust, updates, networking, backup coordination, and adoption are
added as packages in later phases.

### Desired state, not Compose files

The Supervisor stores a typed `DesiredState` as immutable generations. It
renders the Compose project from a template compiled into the binary. The
template is interpolated from a closed variable map. The process environment
is never read. Bindings, the platform, Compose labels, and secret values are
set as typed values after loading. A policy check then refuses any project
that contains a service, image repository, volume, network, mount, port,
capability, namespace, environment variable, or secret source that the
Supervisor did not intend.

Managed does not reuse the Container `compose.yml` as its template. The
Container file sets about 60 variables only to repeat Server defaults, and it
puts the database password in the container environment. The Managed
template sets only what Managed owns. The shared contract is the data layout,
and `TestManagedLayoutMatchesTilecastContainer` enforces it.

### Secrets as files

The Supervisor keeps generated secrets in `/etc/tilecast/secrets`, mode 0700,
one file for each secret, mode 0600. Access goes through `os.Root`, so a
symbolic link cannot redirect a read or a write. A secret is never replaced.

Compose receives each secret value in the in-memory project environment and
copies it into the container as `/run/secrets/<name>` with the owner and mode
of the consuming process (PostgreSQL uid 70, Server uid 100). The value never
appears in a container environment, a label, the state file, or a log. The
Server reads `TILECAST_DATABASE_URL_FILE`, `TILECAST_PRESENTATION_NETWORK_KEY_FILE`,
`TILECAST_SMTP_PASSWORD_FILE`, `TILECAST_GITHUB_TOKEN_FILE`, and
`TILECAST_RELEASE_PUBLISH_TOKEN_FILE`. This change adds that support.

Compose 5.8.1 also bind-mounts a `content:` secret (it skips only
`environment:` secrets when it builds mounts), so the Supervisor uses
`environment:` sources. A fix belongs upstream in `docker/compose`.

The Server image now declares the `tilecast` account as uid 100 and gid 101.
Earlier images received these values by allocation. Existing volumes are
owned by them, and the secret owner depends on them.

### Management protocol

The management protocol is JSON over HTTP on `/run/tilecast/supervisor.sock`,
with the Server response envelope. The kernel reports the peer uid with
`SO_PEERCRED`. Root and members of `tilecast-admin` are allowed. Socket file
permissions are a second barrier, not the only one. The operations are a
closed set: status, doctor, issues, jobs, reconcile, start, stop, restart,
and logs. Nothing accepts a command, a path, an image, a Compose document, or
a unit name.

Studio reaches the Supervisor through the Server on a separate socket with a
narrower operation set and a per-installation credential (Phase 3). The
protocol is the same.

### Jobs and recovery

One maintenance job runs at a time. A job records its phase, checkpoints
before and after each consequential step, and the progress events that the
Compose SDK `EventProcessor` reports. At start, the Supervisor marks every
unfinished job `interrupted`, then reconciles the desired generation. A
reconcile is idempotent: Compose recreates only containers whose
configuration differs. A generation becomes known-good only after the Server
readiness check passes.

## Dependency decisions

Versions were checked against the Go module proxy and upstream release notes
on 2026-12-01.

| Dependency                                    | Version               | License                                        | Decision                                                                                                                                                          |
| --------------------------------------------- | --------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github.com/docker/compose/v5`                | v5.8.1                | Apache-2.0                                     | Life cycle (`Pull`, `Up`, `Start`, `Stop`, `Restart`, `Down`) and `EventProcessor` progress. Embedded, so no global Compose CLI is required.                      |
| `github.com/docker/cli`                       | v29.10.1+incompatible | Apache-2.0                                     | Required by the Compose SDK. Compose 5.8.1 requires v29.10.1, so the `v28.5.2+incompatible` workaround in the SDK documentation is obsolete for this combination. |
| `github.com/compose-spec/compose-go/v2`       | v2.17.0               | Apache-2.0                                     | Loads and validates the template. Includes, extends, and remote resources are disabled.                                                                           |
| `github.com/moby/moby/client` and `api`       | v0.6.3, v1.57.0       | Apache-2.0                                     | Inspection: version, health, digests, logs, volumes. The same client instance backs the Compose SDK.                                                              |
| `github.com/coreos/go-systemd/v22`            | v22.7.0               | Apache-2.0                                     | `sd_notify`, watchdog, socket activation, journald, read-only D-Bus unit state.                                                                                   |
| `go.etcd.io/bbolt`                            | v1.5.0                | MIT                                            | Supervisor state. Its exclusive file lock also prevents two Supervisors on one host.                                                                              |
| `github.com/spf13/cobra`                      | v1.10.2               | Apache-2.0                                     | Same version as the remote CLI.                                                                                                                                   |
| `github.com/distribution/reference`           | v0.6.0                | Apache-2.0                                     | Image reference grammar of the Docker Engine. Already in the dependency graph of Compose.                                                                         |
| `github.com/testcontainers/testcontainers-go` | v0.45.0               | MIT                                            | Test only. Disposable registry, unrelated and foreign containers, provider checks.                                                                                |
| `github.com/theupdateframework/go-tuf/v2`     | v2.6.0 is current     | Apache-2.0                                     | Phase 2. The Server already resolves v2.4.2 through sigstore-go.                                                                                                  |
| `github.com/goreleaser/nfpm/v2`               | v2.49.0 is current    | MIT                                            | Phase 2, as a release-time tool, not a runtime dependency.                                                                                                        |
| Caddy, cloudflared, Avahi, Restic             | —                     | Apache-2.0, Apache-2.0, LGPL-2.1, BSD-2-Clause | Phases 4 and 5, as separate digest-pinned services or host packages. Not linked into the Supervisor.                                                              |

Docker Engine API 1.44 (Engine 25.0) is the minimum. Docker Engine 29.5.2
(API 1.54) is the version in the Phase 1 qualification. The Engine version is
independent of the SDK module versions.

The Supervisor is part of the AGPL-3.0-only core. It adds nothing to the
Apache-2.0 SDKs.

## Reference projects

| Project                                          | Adopted                                                                                                                                                                                     | Rejected                                                                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Home Assistant Supervisor                        | An independent life cycle manager; jobs with phases and a single maintenance lock; a resolution center with issues and repair actions; an observer that works when the application is down. | A plugin system for host services; a general add-on store; Docker access for add-ons.                                                                                          |
| Home Assistant OS Agent and Supervised installer | A small Go host agent that uses D-Bus read-only; a native package for the host service.                                                                                                     | A broad supported-host matrix. Home Assistant deprecated Supervised because generic hosts drift; Managed keeps a short Debian and Ubuntu matrix and refuses unsupported hosts. |
| ReCasaOS (CasaOS)                                | Go Compose integration; one-command installation; API version negotiation with the Engine.                                                                                                  | File management, Samba, terminal access, and a general application store.                                                                                                      |
| Runtipi                                          | Declarative service definitions; keeping configuration across updates.                                                                                                                      | Removing previous images before a new release is verified; continuing after an interrupted pull or migration. Managed keeps the working image until commit.                    |
| Coolify                                          | Host preflight checks before installation; health validation after each deployment.                                                                                                         | SSH-based deployment and broad host control.                                                                                                                                   |
| Cockpit                                          | Read-only systemd and journald presentation through D-Bus; clear service health.                                                                                                            | A general host administration console.                                                                                                                                         |
| YunoHost                                         | Package qualification for install, upgrade, backup, restore, and removal as acceptance criteria.                                                                                            | A full server distribution.                                                                                                                                                    |

## Phases

1. **Foundation (this change).** ADR and threat model, the Supervisor module,
   Compose SDK and compose-go, the Moby adapter, systemd integration, bbolt
   state, `tilecast-admin`, systemd units, Server `_FILE` secrets, and real
   Docker integration tests.
2. **Distribution.** nFPM Debian packages, the bootstrap script, TUF
   metadata, Sigstore verification of Server images, and the first-run
   bootstrap credential.
3. **Studio.** Server-to-Supervisor credential and socket, onboarding, System
   settings, real progress, and configuration ownership.
4. **Networking.** Avahi discovery, Caddy, Cloudflare Tunnel, existing proxies,
   mixed local and remote access, and transactional network changes.
5. **Updates and backups.** Verified Server updates with a pre-update backup
   and restore-based rollback, Supervisor upgrades, Restic, and repair.
6. **Adoption.** `tilecast-admin adopt`, migration, rollback, and restore
   during onboarding.
7. **Release readiness.** Documentation, the website, accessibility, VM
   qualification, catalog package definitions, and release gates.

## Consequences and blockers

- The Server image is published for `linux/amd64` only. Managed must not
  advertise arm64 until the release builds and verifies an arm64 Server
  image.
- Release Server images carry BuildKit provenance and an SBOM. They do not
  carry a Sigstore signature or attestation. Phase 2 must add one (for
  example `actions/attest-build-provenance` with `push-to-registry`) before
  Managed can verify a Server image.
- Managed requires a Server release that reads `*_FILE` secrets and declares
  uid 100. The release inventory must state this minimum version, and
  adoption of an older installation must update the Server first.
- Compose labels mark Supervisor resources. A container that claims the
  project name without the managed label blocks every change until the
  administrator adopts or removes it.
