# ADR: Tilecast Managed

Status: accepted for Phases 1 to 4. Phases 5 to 7 are proposed in this record
and need their own changes. The threat model is in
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

Studio reaches the Supervisor through the Server on a separate restricted
socket. The Server mounts only the socket directory, read-only. The kernel
peer uid and a per-installation credential are both required. Studio
sessions with `system.manage` can read status. Only Owners can request
repairs, restarts, logs, or mail relay changes; mutations require CSRF.
The restricted protocol negotiates its version, advertises operations,
and applies independent rate limits. The local administrator can rotate
the credential; the Server reconnects after restart. See the
[engineering contract](../tilecast-managed.md#restricted-server-protocol).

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

| Dependency                                    | Version               | License      | Decision                                                                                                                                                          |
| --------------------------------------------- | --------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github.com/docker/compose/v5`                | v5.8.1                | Apache-2.0   | Life cycle (`Pull`, `Up`, `Start`, `Stop`, `Restart`, `Down`) and `EventProcessor` progress. Embedded, so no global Compose CLI is required.                      |
| `github.com/docker/cli`                       | v29.10.1+incompatible | Apache-2.0   | Required by the Compose SDK. Compose 5.8.1 requires v29.10.1, so the `v28.5.2+incompatible` workaround in the SDK documentation is obsolete for this combination. |
| `github.com/compose-spec/compose-go/v2`       | v2.17.0               | Apache-2.0   | Loads and validates the template. Includes, extends, and remote resources are disabled.                                                                           |
| `github.com/moby/moby/client` and `api`       | v0.6.3, v1.57.0       | Apache-2.0   | Inspection: version, health, digests, logs, volumes. The same client instance backs the Compose SDK.                                                              |
| `github.com/coreos/go-systemd/v22`            | v22.7.0               | Apache-2.0   | `sd_notify`, watchdog, socket activation, journald, read-only D-Bus unit state.                                                                                   |
| `go.etcd.io/bbolt`                            | v1.5.0                | MIT          | Supervisor state. Its exclusive file lock also prevents two Supervisors on one host.                                                                              |
| `github.com/spf13/cobra`                      | v1.10.2               | Apache-2.0   | Same version as the remote CLI.                                                                                                                                   |
| `github.com/distribution/reference`           | v0.6.0                | Apache-2.0   | Image reference grammar of the Docker Engine. Already in the dependency graph of Compose.                                                                         |
| `github.com/testcontainers/testcontainers-go` | v0.45.0               | MIT          | Test only. Disposable registry, unrelated and foreign containers, provider checks.                                                                                |
| `github.com/theupdateframework/go-tuf/v2`     | v2.6.0 is current     | Apache-2.0   | Phase 2. The Server already resolves v2.4.2 through sigstore-go.                                                                                                  |
| `github.com/goreleaser/nfpm/v2`               | v2.48.0 is pinned     | MIT          | Phase 2, as a release-time tool, not a runtime dependency.                                                                                                        |
| Caddy (with CertMagic)                        | 2.11.9                | Apache-2.0   | Phase 4. The managed HTTPS proxy, as a digest-pinned image from the signed inventory. Not linked into the Supervisor.                                             |
| cloudflared                                   | 2026.11.2             | Apache-2.0   | Phase 4. The Cloudflare Tunnel connector, as a digest-pinned image. `--token-file` needs 2025.4.0 or later.                                                       |
| Avahi                                         | distribution package  | LGPL-2.1     | Phase 4. The host mDNS and DNS-SD daemon, used through its D-Bus API. A recommended package, not linked.                                                          |
| `github.com/godbus/dbus/v5`                   | v5.1.0                | BSD-2-Clause | Phase 4. Already in the graph through go-systemd. The Avahi D-Bus client.                                                                                         |
| Restic                                        | —                     | BSD-2-Clause | Phase 5.                                                                                                                                                          |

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

### Release trust (Phase 2)

The Supervisor installs a release only when two independent checks pass.
[`tilecast-managed-release-trust.md`](../tilecast-managed-release-trust.md)
is the contract.

- **TUF (go-tuf v2 updater)** authenticates channel documents and one
  inventory for each release. The inventory pins the Server image digest,
  the PostgreSQL digest, and the digest of each `tilecast-supervisor`
  package. Root uses three offline keys, threshold two. Targets uses a
  separate protected main-only Actions environment key, released after
  approval; snapshot and timestamp share a separate automatic key. The
  static metadata branch lives in the main repository and is published
  alongside docs by the existing Pages workflow. Reference python-tuf and
  securesystemslib sign the metadata with ML-DSA-65 (TUF TAP 21). The first
  production anchor uses five keys of this scheme. This preserves custody
  and recovery without additional keys or services. No paid service or GitHub App is
  required. This consciously trades offline release authorization for
  simpler operations before the first production root; compromise of
  an approved signing workflow can authorize metadata, and the root
  threshold remains offline for recovery. Rejected:
  signing the inventory with Sigstore
  alone (no freshness, rollback, or key rotation guarantees), an unsigned
  `SHA256SUMS` (no publisher authenticity), and a Tilecast release service
  (a control plane the project must not run).
- **Sigstore (sigstore-go, ORAS Go)** authenticates the Server image: the
  build provenance attestation from `server-release.yml` on `main`, stored
  as an OCI referrer. The same verifier authenticates both candidate and
  rollback Supervisor packages using the exact digest, release commit,
  canonical GitHub asset, coordinated workflow, repository ID, and hosted runner. The Server's extension verifier
  (`apps/server/internal/extensions/trust`) is the pattern, but its policy
  accepts any workflow of a repository and it reads bundles from package
  layouts, so the Supervisor has its own small verifier on the same
  library and trust root. Rejected: extracting a shared module for about 60
  lines of policy around sigstore-go.
- Both modules use the versions the Server already resolves (sigstore-go
  v1.4.1, go-tuf v2.4.2, oras-go v2.7.0), so the workspace keeps one
  version of each.

### First-run setup code (Phase 2)

The Supervisor generates a one-time code on the host and stores only its
hash; the Server reads the hash as a secret file and checks it in the
existing setup transaction. Rejected: a code in the database issued
through `docker exec` (a command channel into the container), a code in a
URL (logs and history), and printing the code to the Server log. Compose
does not compare secret content, so a new code changes a label and the
Server container is recreated.

### Distribution (Phase 2)

- nFPM builds the Debian package declaratively; cyclonedx-gomod writes its
  SBOM. Both are release-time tools, pinned and run with `go install`.
- The package owns only binaries, units, and sysusers and tmpfiles files.
  Removal stops Tilecast and deletes nothing. Self-updates (Phase 5) use
  the same package through dpkg.
- An APT repository is not needed: the installer pins the package of its
  release, and the TUF inventory authenticates later packages. Rejected
  for now: an APT repository with its own signing key, which would be a
  second trust root.
- The installer trusts its HTTPS origin, as every `curl | bash` installer
  does. Each release publishes the stamped installer with a Sigstore
  attestation for download-and-inspect installations.

### Networking (Phase 4)

The Supervisor owns the network configuration of a Managed installation.
The engineering contract is
[`tilecast-managed.md`](../tilecast-managed.md#networking).

- **Typed settings, schema 2.** One `network` block in the desired state
  produces the Studio origin, the Server bindings, the local Player origin,
  the managed proxy, and the tunnel. A schema 1 generation keeps rendering
  unchanged and becomes schema 2 only when a change is saved. Rejected:
  rewriting stored generations at startup, which would change a working
  installation without an Owner action.
- **Two Player origins, one Studio origin.** Staff use one canonical origin
  for cookies, CSRF, passkeys, and links. Players may use the local origin
  or the public origin. They verify the installation identity, not the
  address, so both reach the same Server and local Players keep working
  during an Internet outage. The Server receives the local origin only to
  write it into installers. Rejected: a second canonical origin for Studio,
  which would split sessions and passkeys.
- **Transactions with confirmation.** A network change stores a recovery
  record, applies the candidate, verifies the real routes and the
  installation identity, and waits for a confirmation through the new
  Studio origin when the address moves. A timeout, a failure, a
  cancellation, or a crash restores the previous generation. Rejected:
  committing on `/readyz` alone, which proves nothing about DNS, a
  certificate, a tunnel route, or the browser of the administrator.
- **Caddy for managed HTTPS.** Caddy and its CertMagic library manage the
  certificate life cycle. The Supervisor writes JSON configuration for one
  host name and loads it through the admin API on a Unix socket. Rejected:
  ACME in the Supervisor (a second certificate implementation and port 80
  in the Supervisor), Traefik (configuration from container labels, which
  the policy would have to accept), and nginx with Certbot (two components
  and file reloads).
- **cloudflared for Cloudflare Tunnel**, remotely managed, with
  `--token-file`. Rejected: a Tilecast tunnel service, and the Cloudflare
  API with an account token, which would let Tilecast change DNS and other
  settings.
- **Avahi for discovery.** The host daemon owns mDNS on the host, so the
  Supervisor uses its D-Bus API. Rejected: zeroconf in the Supervisor,
  which would compete with Avahi for port 5353, and zeroconf in the Server
  container, which sees only the bridge network.
- **External proxies are first class.** The Supervisor publishes an upstream
  and checks the route. It never edits another proxy.

| Project                  | Adopted                                                                                                                                                    | Rejected                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Home Assistant           | Separate internal and external URLs, so local devices keep a local address; remote access as an optional, explicit choice; recovery from the host console. | A cloud relay that the project runs; changing the URL without a check of the new address.                                 |
| Cockpit (NetworkManager) | A checkpoint before a network change and automatic rollback when the administrator does not confirm through the new connection.                            | Editing interfaces, routes, DHCP, and firewall zones.                                                                     |
| Coolify                  | Proxy configuration generated from typed settings; health checks after each deployment; clear port conflict reports.                                       | Taking ports 80 and 443 by default; replacing a proxy that the administrator runs; on-demand certificates for any domain. |

## Phases

1. **Foundation (done).** ADR and threat model, the Supervisor module,
   Compose SDK and compose-go, the Moby adapter, systemd integration, bbolt
   state, `tilecast-admin`, systemd units, Server `_FILE` secrets, and real
   Docker integration tests.
2. **Distribution (done).** nFPM Debian packages, the bootstrap
   script, TUF metadata, Sigstore verification of Server images, and the
   first-run bootstrap credential.
3. **Studio (done).** Server-to-Supervisor credential and socket, onboarding, System
   settings, real progress, and configuration ownership.
4. **Networking (this change).** Avahi discovery, Caddy, Cloudflare Tunnel, existing proxies,
   mixed local and remote access, and transactional network changes.
5. **Updates and backups.** Verified Server updates with a pre-update backup
   and restore-based rollback, Supervisor upgrades, Restic, and repair.
6. **Adoption (development).** `tilecast-admin adopt`, migration, rollback,
   detach and attach, and restore during onboarding. See
   [`tilecast-managed-adoption.md`](../tilecast-managed-adoption.md) and the
   [Phase 6 qualification](../tilecast-managed-phase6-qualification.md).
7. **Release readiness (development).** Documentation, the website,
   accessibility, VM qualification, catalog package definitions, and release
   gates. See the
   [Phase 7 qualification](../tilecast-managed-phase7-qualification.md).

## Consequences and blockers

- The Server image is published for `linux/amd64` only. Managed must not
  advertise arm64 until the release builds and verifies an arm64 Server
  image.
- Release Server images carry BuildKit provenance and an SBOM. From this
  change on, `server-release.yml` also pushes a Sigstore build provenance
  attestation. No published image has one yet, so no published release
  verifies until the next coordinated release.
- The TUF repository, its keys, and its host name do not exist. The root
  key ceremony is a maintainer decision and must happen before any host
  can install a verified release.
- `release.yml` builds, attests, and verifies the packages and the
  installer. `deploy/managed/readiness.json` keeps them optional until a
  maintainer moves it to the `release` stage. See
  [`release-process.md`](../release-process.md#tilecast-managed-packages).
- The Lima harness in `scripts/qualification/managed` runs the install,
  network, update, and trust scenarios on Debian 12, Debian 13, Ubuntu 22.04,
  and Ubuntu 24.04 VMs. Only arm64 guests ran, because the qualification host
  has no amd64 virtualization. Issuance from a public ACME certificate
  authority, a real Cloudflare tunnel, multiple physical network interfaces,
  and disaster recovery on a second host are not qualified. The
  [Phase 7 qualification](../tilecast-managed-phase7-qualification.md) has
  the results.
- Behind a proxy or a tunnel, the Server sees the proxy as the client.
  Login and pairing rate limits then count remote clients together. A
  trusted-proxy setting for client addresses is future work.
- Managed requires a Server release that reads `*_FILE` secrets and declares
  uid 100. The release inventory must state this minimum version, and
  adoption of an older installation must update the Server first.
- Compose labels mark Supervisor resources. A container that claims the
  project name without the managed label blocks every change until the
  administrator adopts or removes it.
