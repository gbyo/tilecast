# Tilecast Managed

Tilecast Managed is a Tilecast installation that the Tilecast Supervisor owns
on one Linux host. This document is the engineering contract of the
Supervisor. The decision record is
[`adr/tilecast-managed.md`](adr/tilecast-managed.md). The threat model is
[`tilecast-managed-threat-model.md`](tilecast-managed-threat-model.md).
Release verification is in
[`tilecast-managed-release-trust.md`](tilecast-managed-release-trust.md).

Status: Phase 3 (development). The Supervisor, its state, its management protocol,
`tilecast-admin`, the Debian package, the bootstrap installer, release
verification with TUF and Sigstore, and the first-run setup code exist.
There is no TUF repository yet, so no host can install a verified release.
Studio can guide first-run setup and show system status, configuration,
resources, and maintenance jobs. Owners can repair, restart, and change
mail relay settings. Network changes, signed updates, host-level backups,
and adoption are later phases. Managed is not an available public
installation method. Production trust metadata, signed releases, an ARM64
Server image, and Linux VM and reboot qualification are release blockers.

## Components

| Component                    | Source                                    | Installed path                                 |
| ---------------------------- | ----------------------------------------- | ---------------------------------------------- |
| Supervisor                   | `apps/supervisor/cmd/tilecast-supervisor` | `/usr/bin/tilecast-supervisor`                 |
| Local administration command | `apps/supervisor/cmd/tilecast-admin`      | `/usr/bin/tilecast-admin`                      |
| systemd units                | `apps/supervisor/packaging/systemd/`      | `/usr/lib/systemd/system/`                     |
| sysusers and tmpfiles        | `apps/supervisor/packaging/`              | `/usr/lib/{sysusers,tmpfiles}.d/tilecast.conf` |
| Debian package               | `apps/supervisor/packaging/nfpm.yaml`     | `tilecast-supervisor`                          |
| Bootstrap installer          | `deploy/managed/install.sh`               | Not installed                                  |

## Host paths

| Path                               | Owner and mode              | Content                                                  |
| ---------------------------------- | --------------------------- | -------------------------------------------------------- |
| `/etc/tilecast/`                   | root, 0755                  | Configuration.                                           |
| `/etc/tilecast/secrets/`           | root, 0700                  | One file for each secret, mode 0600.                     |
| `/var/lib/tilecast/supervisor.db`  | root, 0600                  | bbolt state file. No secrets.                            |
| `/var/lib/tilecast/docker/`        | root, 0700                  | Private Docker client configuration.                     |
| `/var/lib/tilecast/release/`       | root, 0700                  | Verified TUF metadata and the Sigstore trust root cache. |
| `/run/tilecast/supervisor.sock`    | root:`tilecast-admin`, 0660 | Management socket.                                       |
| `/run/tilecast/server/`            | root, 0755                  | Directory of the restricted socket.                      |
| `/run/tilecast/server/server.sock` | root:101, 0660              | Restricted Server socket.                                |

Tilecast data stays in the Docker volumes `tilecast_postgres_data` and
`tilecast_tilecast_data`, the same volumes that Tilecast Container uses.

## Deployment

The Supervisor stores a `DesiredState` for each change as an immutable
generation. It tracks three generation pointers:

- `desired`: the generation to make true.
- `applied`: the last generation for which the Supervisor attempted to apply the project. A failed image pull can set this pointer before Compose changes any containers.
- `knownGood`: the last generation that passed the Server readiness check.

`DesiredState` fields:

| Field                              | Rule                                                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                    | `1`.                                                                                                                               |
| `projectName`                      | Starts with a lowercase letter, at most 63 characters. Lowercase letters, digits, `-`, `_`. Normal installations use `tilecast`.   |
| `channel`                          | `stable` or `beta`. A Stable channel cannot install a Beta version.                                                                |
| `serverVersion`                    | A release version, for example `0.27.0` or `0.27.0-beta.3`.                                                                        |
| `images.server`, `images.postgres` | Fully qualified references pinned to a sha256 digest. The policy approves the repository.                                          |
| `platform`                         | Empty, `linux/amd64`, or `linux/arm64`.                                                                                            |
| `publicUrl`                        | An HTTP or HTTPS origin without credentials, path, query, or fragment. It sets `TILECAST_PUBLIC_URL` and `TILECAST_COOKIE_SECURE`. |
| `bindings`                         | One to eight host IP addresses and ports for the Server. An unspecified address (`0.0.0.0`, `::`) is refused.                      |
| `release`                          | `verified`, `commit`, `serverSigner`, `verifiedAt`. A verified generation came from the signed release metadata.                   |

The Supervisor renders the Compose project from
`apps/supervisor/internal/deployment/managed-compose.yml`, which is compiled
into the binary, and then applies the policy in
`apps/supervisor/internal/deployment/policy.go`. The project has two services
on two networks. PostgreSQL is only on the internal `backend` network and
publishes no port.

The Server receives its secrets as files:

| Variable                                 | File                                           |
| ---------------------------------------- | ---------------------------------------------- |
| `TILECAST_DATABASE_URL_FILE`             | `/run/secrets/database_url`                    |
| `TILECAST_PRESENTATION_NETWORK_KEY_FILE` | `/run/secrets/presentation_network_key`        |
| `TILECAST_SETUP_CODE_FILE`               | `/run/secrets/setup_code`                      |
| `TILECAST_SUPERVISOR_TOKEN_FILE`         | `/run/secrets/supervisor_token`                |
| `TILECAST_SMTP_PASSWORD_FILE`            | `/run/secrets/smtp_password` (when configured) |

PostgreSQL receives `POSTGRES_PASSWORD_FILE`. Each file has mode 0400 and the
uid of the consuming process: 100 for the Server and 70 for PostgreSQL.
Start, stop, and restart use existing containers and do not read or inject
secret values again. Restart fails if any selected service has no managed
container; run `tilecast-admin repair` to recreate missing containers.
Reconcile supplies the secrets when it creates containers. The Supervisor
checks Compose's own container snapshots and never removes project-wide
orphans. A foreign container that claims the project blocks the operation.

## Jobs

A job is one durable operation. One maintenance job runs at a time. A second
request receives `409 operation_in_progress`.

| Field         | Meaning                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------- |
| `status`      | `queued`, `running`, `succeeded`, `failed`, or `interrupted`.                                 |
| `phase`       | The current step, for example `render`, `apply`, or `verify`.                                 |
| `resources`   | The latest Compose SDK progress for each image layer, container, network, and volume.         |
| `checkpoints` | Steps that finished, written before the job continues.                                        |
| `error`       | A stable `code` and a message.                                                                |
| `requester`   | The kernel-reported uid and process ID of a local caller, `tilecast-server`, or `supervisor`. |
| `actor`       | Optional Studio user ID and name asserted by the authenticated Server.                        |

A reconcile records the checkpoints `rendered`, `services-up`, `verified`, and
`committed`. When the Supervisor starts, it marks every unfinished job
`interrupted` before it accepts requests, then starts a reconcile when Docker
and the maintenance slot are available. It waits for that job to finish.
If Docker access, image pull, service startup, or readiness fails, recovery
tries again with a delay that increases from five seconds to five minutes.
It stops on other failures, when the Supervisor stops, or when another
maintenance job supersedes the failed recovery job. If a job status write
fails, the Supervisor retries that write before it releases the maintenance
slot. It does not repeat a completed Docker operation. The Supervisor keeps
the newest 200 jobs.

## Management protocol

The protocol is HTTP with JSON bodies on the management socket. Responses use
the Server envelope: `{"data": ...}` or `{"error": {"code", "message"}}`.
Every response carries `Tilecast-Supervisor-Protocol: 1`.

| Operation                                   | Request                                             | Result                                                                             |
| ------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `GET /v1/status`                            | —                                                   | Supervisor, installation, deployment, Engine, services, running job, and issues.   |
| `GET /v1/doctor`                            | —                                                   | Diagnostic checks and issues.                                                      |
| `GET /v1/issues`                            | —                                                   | Open issues.                                                                       |
| `GET /v1/jobs?limit=N`                      | `N` from 1 to 200                                   | Recent jobs, newest first.                                                         |
| `GET /v1/jobs/{id}`                         | —                                                   | One job.                                                                           |
| `POST /v1/reconcile`                        | `{}`                                                | `202` and the new job.                                                             |
| `POST /v1/services/{start,stop,restart}`    | `{"services": ["server"]}`; empty selects all       | `202` and the new job.                                                             |
| `GET /v1/logs?service=S&tail=N&follow=true` | `S` is `server` or `postgres`; `N` from 1 to 10,000 | Plain text output.                                                                 |
| `POST /v1/setup-code`                       | `{}`                                                | `202`, the new `code`, `expiresAt`, and the job. `409 setup_complete` after setup. |
| `POST /v1/server-credential`                | `{}`                                                | `202` and the credential rotation job; does not return the token.                  |

The Supervisor refuses unknown fields, a body larger than 16 KiB, a media
type other than `application/json`, and more than 16 concurrent requests.

Authorization: the kernel peer uid must be 0, or the account must be a member
of the `tilecast-admin` group. Other callers receive `403 forbidden`.

## Restricted Server protocol

The Server uses HTTP over `/run/tilecast-supervisor/server.sock` inside its
container. Only the dedicated host directory is mounted read-only.
The management socket, Docker socket, and host secret directory are not
mounted. Mounting the directory instead of the socket lets a running
Server connect to a replacement socket after Supervisor restart.

The kernel peer uid must be 100. The socket has gid 101 and mode 0660.
Every request also needs a Bearer token. The token has 256 bits of
randomness and the Supervisor compares its digest in constant time against
the current protected `server_credential` file. Run
`sudo tilecast-admin rotate-server-credential` on the host to replace it. If applying the rotation fails, the Supervisor restores the previous credential and attempts to reconcile the Server back to it. A successful rotation revokes the old credential.
The previous token stops working immediately. Reconcile recreates the
Server with its new secret file. A subsequent repair completes an
interrupted rotation. Only the local management socket can request rotation.

`POST /v1/handshake` negotiates protocol 1 and returns the Supervisor
version, installation ID, supported operations, and lists of settings the
Supervisor owns and can change. Subsequent requests require the protocol
header. The Server checks the link every minute when connected and every
15 seconds otherwise. Studio requests can trigger a new handshake after
five seconds. A failed handshake does not change the installation method.

| Operation                                            | Access                                                                                                         |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /v1/status`, `/v1/diagnostics`, `/v1/resources` | Read host and service status.                                                                                  |
| `GET /v1/jobs`, `/v1/jobs/{id}`                      | Read up to 50 jobs, without local caller IDs.                                                                  |
| `GET /v1/logs`                                       | Read recent Server or PostgreSQL logs, up to 1,000 lines and 512 KiB, with credentials removed where detected. |
| `POST /v1/repair`, `/v1/restart`                     | Reconcile or restart existing services.                                                                        |
| `GET /v1/settings/email`, `PUT /v1/settings/email`   | Read or change the mail relay; never return the password.                                                      |

The socket permits four concurrent requests and 16 KiB request bodies.
The minimum interval between accepted repair requests is 30 seconds,
restart requests 60 seconds, and email changes 10 seconds. All three
operations share a limit of 12 per hour. Limits are in memory and reset
when the Supervisor restarts. The one-job limit is shared with the local
management socket.

Studio calls Server routes, not the Unix socket. Each route requires a
Studio session and `system.manage`. The Owner role is also necessary for
logs, repair, restart, and email changes. Mutations require CSRF and the
Server operations rate limit. Integration tokens, OAuth grants, CLI tokens,
MCP tools, plugins, and Player credentials cannot use these routes.
The Server records accepted and failed operations in its audit log.
The Supervisor records its authenticated requester and the asserted user.
The asserted identity is for attribution, not authorization at the host.

## Guided setup and System settings

The setup code is checked before the Owner enters account details.
Verification does not consume the code. The transaction that creates the
first Owner checks the code again. The existing Container flow does not
require it. After setup, Managed Owners see system checks, first-screen
pairing, and a finish step. They can leave the steps and return from the
Studio dashboard. The organization setting `onboarding.state` persists
`pending`, `completed`, or `dismissed`. Step position is local to the
browser tab.

Settings → System shows the actual installation method and service health,
release verification, storage, resource use, configuration ownership,
diagnostics, and jobs. Network and release settings are read-only.
Application backups and Player updates use their existing controls.
Container installations have no host operations. A disconnected or
incompatible Supervisor leaves local Server checks and existing Container
features available, but does not offer host operations.

The Server reads deployment settings at start. Studio distinguishes
Supervisor-owned, externally configured, and default settings. Only the
mail relay is editable in Phase 3. The restricted protocol gives the
current configuration generation as a revision. A change with a stale
revision is refused; the Supervisor also checks the revision after the
maintenance slot is acquired.

The mail relay accepts a host, port, connection security, optional
username, and a password action: keep, replace, or clear. Disabling email
removes the password. The host secret file `smtp_password` is not in the
generation, the job record, or the Server response. TLS certificate
verification is on by default. Skipping verification or permitting
plaintext authentication is an explicit, insecure option.

Before changing the password or generation, the Supervisor stores a
root-only recovery record `settings_rollback` in the secret directory. It
contains the previous generation number and password, if present. The
same mechanism protects Server credential rotation.
It is never mounted into a container. The Supervisor recreates the Server
and waits for readiness. On failure it restores the former configuration
and password and reconciles again. At startup it resolves an interrupted
change before serving requests by restoring the old secret and desired
state if the recovery record still exists. A repair can retry recovery.
The record is removed after readiness and the final commit checkpoint
succeed, or after the old secret and desired state are restored.
A test email uses the existing notification test endpoint and sends to
the signed-in user's address. Readiness does not prove SMTP delivery.

Studio follows job IDs and reads persistent job history after a refresh
or Server restart. Interrupted jobs are marked as such before new requests
are accepted. Startup then reconciles the desired state. Host-level
update, backup, and network transactions are not part of Phase 3.

## Issues

An issue has a `key`, a `severity` (`critical`, `warning`, or `info`), a
title, a detail, the time of first detection, and the supported repair
operations. The Supervisor computes issues on each status request and keeps
the first detection time in the state file until the issue clears.

| Key                                                                                     | Condition                                                                                                                    |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `deployment-missing`                                                                    | No desired generation exists.                                                                                                |
| `deployment-unreadable`                                                                 | The desired generation cannot be read.                                                                                       |
| `secrets-unavailable`                                                                   | A secret is missing or not protected.                                                                                        |
| `docker-unavailable`, `docker-unsupported`                                              | The Engine does not answer or is older than API 1.44.                                                                        |
| `docker-unit-inactive`                                                                  | systemd reports `docker.service` inactive.                                                                                   |
| `service-missing-*`, `service-stopped-*`, `service-restarting-*`, `service-unhealthy-*` | A managed container is absent or not healthy.                                                                                |
| `services-unavailable`                                                                  | The state of the managed services cannot be read.                                                                            |
| `server-not-ready`                                                                      | `/readyz` fails through the first loopback binding, or the first configured binding if none is loopback. Check that address. |
| `project-conflict`                                                                      | A container without the managed label uses the project name.                                                                 |
| `low-disk-*`                                                                            | Less than 5 GiB (warning) or 1 GiB (critical) is free.                                                                       |
| `job-interrupted`                                                                       | The most recent job was interrupted.                                                                                         |
| `release-unverified`                                                                    | The deployment uses development images (warning).                                                                            |

## First-run setup code

A fresh installation does not let the first visitor become its Owner.

1. `tilecast-supervisor init` generates a code of 12 Crockford base32
   symbols (60 bits) with `crypto/rand`, for example `K7QM-4RTX-9WZC`, and
   prints it once. The installer shows it again at the end.
2. The secret `setup_code` holds only
   `{"version": 1, "sha256", "issuedAt", "expiresAt"}`. The hash is SHA-256
   of `tilecast-setup-code-v1:` and the code without separators in upper
   case. The code is valid for 24 hours.
3. The Server reads the document from `TILECAST_SETUP_CODE_FILE`. A missing
   or malformed file stops the Server, so setup never falls back to open.
4. `POST /api/v1/auth/setup` needs `setupCode`. The Server compares the
   hash in constant time before it hashes the password. Ten wrong codes in
   15 minutes close setup for the rest of the window. The login rate limit
   also applies. The setup transaction (advisory lock, then the user count)
   makes the code single use. After setup is complete, the Server returns
   `409 setup_complete` even if the submitted code is missing or invalid.
5. `GET /api/v1/auth/status` reports `setupCodeRequired: true` while setup
   is required. Studio then asks for the code first and never shows it on
   the review step.
6. `tilecast-admin setup-code` replaces the code in a maintenance job and
   recreates the Server through the `org.tilecast.setup-code-issued`
   label, because Compose does not compare secret content. It refuses when
   the Server reports that setup is complete. If the rotation job fails,
   the command still prints the issued code and reports whether Docker
   started the Server with it or activation is unconfirmed.

When an earlier Managed deployment has no `setup_code` file, the
Supervisor creates a hash document without printing the code. The existing
secrets stay the same. If setup is still open, run
`sudo tilecast-admin setup-code` to get a usable code.

The plaintext code is never written to the state file, a job, the journal,
or a URL. Tilecast Container does not set the file and keeps the open
first-run setup.

## Debian package

`apps/supervisor/packaging/build-deb.sh VERSION ARCH OUTDIR` builds static
binaries (`CGO_ENABLED=0`, `-trimpath`), Bash completion for
`tilecast-admin`, the package with nFPM, and a CycloneDX SBOM with
cyclonedx-gomod. Both tools are pinned. A beta version becomes the Debian
version `X.Y.Z~beta.N`, which sorts before `X.Y.Z`.

| Maintainer script | Action                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postinst`        | Creates the `tilecast-admin` group (sysusers) and the host directories (tmpfiles), reloads systemd, and enables the units. It restarts the Supervisor only when the installation is initialized. It never creates secrets or a deployment.              |
| `prerm remove`    | Stops the Tilecast services through `tilecast-admin stop`, and waits up to three minutes for a running job. Then it stops the socket, the Supervisor, and disables both. Nothing manages Tilecast after removal, so it does not keep running unmanaged. |
| `prerm upgrade`   | Does nothing. The new `postinst` restarts the Supervisor, which reconciles.                                                                                                                                                                             |
| `postrm purge`    | Removes only `/var/lib/tilecast/release`, which the Supervisor downloads again. It keeps `/etc/tilecast`, `supervisor.db`, and the Docker volumes, because the database and media cannot be read without them.                                          |

The package owns only the binaries, the units, and the sysusers and
tmpfiles files. The Supervisor owns `/etc/tilecast` and
`/var/lib/tilecast`. Supervisor self-upgrades (Phase 5) install the same
package with dpkg, so there is one owner for each file.

Dependencies: `systemd`, `ca-certificates`. Recommends: `docker-ce` or
`docker.io`.

## Bootstrap installer

`deploy/managed/install.sh` is a small Bash script. The release workflow
writes the version and the SHA-256 of each package into it. It:

1. Requires root, systemd, Debian 12 or 13 or Ubuntu 22.04 or 24.04, and
   amd64 or arm64.
2. Installs missing host tools (curl, iproute2, jq, CA certificates) before
   checking network access. Requires 2 GB of memory, 10 GB free in `/var/lib`, and access to
   `ghcr.io` and `github.com`.
3. Uses an existing Docker Engine with API 1.44 or later. A Docker that
   does not answer or is older stops the installer; it is never replaced.
   A missing Docker is installed from download.docker.com only after
   consent (a prompt, or `--install-docker`). The repository key must contain
   only the primary key with Docker's published fingerprint. No account
   joins the `docker` group. Package recommendations are not installed.
4. Stops when Compose project `tilecast` or the volume
   `tilecast_postgres_data` exists without Managed state (Tilecast
   Container). Adoption is Phase 6.
5. Publishes Tilecast on `127.0.0.1` and on the private IPv4 address of
   the default route (RFC 1918 or 100.64.0.0/10). A public address is never
   chosen; the installer prints an SSH tunnel command instead. It stops
   when a chosen port is in use. The first non-loopback binding supplies
   the public URL, unless `--public-url` specifies it. When every binding
   is loopback, the first binding supplies the default URL.
6. Downloads the package of the release and checks the pinned SHA-256
   before `apt-get install`.
7. Runs `tilecast-supervisor init`, which verifies the release and creates
   the secrets and the setup code, then starts the units and runs
   `tilecast-admin repair --yes` until the Server is ready.
8. Prints the saved public URL and the setup code. Tunnel instructions
   use the saved bindings, also on a resumed installation.

Running it again resumes: it keeps the deployment and the secrets, and
issues a new setup code only while setup is incomplete. It changes no
firewall rule, network interface, proxy, or other Docker project.

The installer is not yet served at `https://tilecast.org/install.sh`, which
is the Tilecast Container installer. That change belongs to release
readiness (Phase 7).

## systemd

`tilecast-supervisor.socket` and `tilecast-supervisor-server.socket` create
the two sockets. `tilecast-supervisor.service` is `Type=notify` with
`WatchdogSec=60s`. Docker is a wanted dependency, not a required dependency.
The management API remains available for diagnostics when Docker fails to
start or its socket does not exist. If systemd supplies only the management
socket, the Supervisor serves that socket without the restricted Server
socket. Restore the Server socket unit and restart the Supervisor to restore
the Studio connection. The Supervisor sends `READY=1` after the
API accepts requests and withholds the watchdog ping when the state file is
unusable. systemd stops restarting the service after five failures in
ten minutes. Logs go to the journal with `TC_` fields, for example
`journalctl -u tilecast-supervisor TC_JOB=<id>`.

## tilecast-admin

`tilecast-admin` talks only to the management socket. It writes data to
stdout and progress to stderr. `--json` renders data as JSON.

| Command                                 | Action                                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `status`                                | Overview and open issues.                                                                                               |
| `doctor`                                | All diagnostic checks.                                                                                                  |
| `logs [server\|postgres] [-f] [-n N]`   | Service output.                                                                                                         |
| `start`, `stop`, `restart [service...]` | Service actions. `stop` and `restart` ask for confirmation and require `--yes` without a terminal.                      |
| `repair`                                | Reconcile the desired generation and wait for readiness. Asks for confirmation and requires `--yes` without a terminal. |
| `jobs [id]`                             | Job history or one job.                                                                                                 |
| `setup-code`                            | Issue a new first-run setup code. Asks for confirmation; requires `--yes` without a terminal.                           |
| `rotate-server-credential`              | Replace the restricted Server token and recreate the Server.                                                            |

Exit codes: `0` success, `1` failure, `2` usage or missing confirmation, `3`
Supervisor unreachable, `4` another operation in progress, `5` job failed,
`6` critical issue or failed check.

## Tests

```sh
cd apps/supervisor
go test -race ./...
```

The Docker integration test pushes a Server image built from the same commit
to a disposable registry and runs the full life cycle:

```sh
docker build -f deploy/docker/Dockerfile -t tilecast/server:managed-it .
cd apps/supervisor
TILECAST_SUPERVISOR_DOCKER=1 TILECAST_IT_SERVER_IMAGE=tilecast/server:managed-it \
  go test -count=1 -timeout 25m -v ./internal/integration/
```

With colima, also set
`DOCKER_HOST=unix://$HOME/.colima/default/docker.sock` and
`TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock`.

The package test installs the real package with the real installer on a
Debian 13 host that boots systemd in a privileged container. The host has
no Docker at the start, so the installer installs Docker CE. A local
registry answers as `ghcr.io` with a test certificate authority, so the
Supervisor keeps its built-in policy:

```sh
apps/supervisor/packaging/build-deb.sh 0.28.0 arm64 /tmp/deb   # the Engine architecture
cd apps/supervisor
TILECAST_SUPERVISOR_PACKAGE=1 TILECAST_IT_DEB=/tmp/deb/tilecast-supervisor_0.28.0_arm64.deb \
  TILECAST_IT_SERVER_IMAGE=tilecast/server:managed-it \
  go test -count=1 -timeout 45m -run TestPackage -v ./internal/integration/
```

It covers a fresh host, host layout and permissions, secrets absent from
container environments and the journal, setup with and without the code,
a rerun of the installer, a container restart, removal and purge without
data loss, reinstallation, and refusal of an unsupported host. It is
not VM qualification: a real kernel boot, real network interfaces, cloud
images, and Ubuntu are still Phase 7.
