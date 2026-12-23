# Tilecast Managed

Tilecast Managed is a Tilecast installation that the Tilecast Supervisor owns
on one Linux host. This document is the engineering contract of the
Supervisor. The decision record is
[`adr/tilecast-managed.md`](adr/tilecast-managed.md). The threat model is
[`tilecast-managed-threat-model.md`](tilecast-managed-threat-model.md).
Release verification is in
[`tilecast-managed-release-trust.md`](tilecast-managed-release-trust.md).

Status: Publicly available (maintainer-approved launch; full qualification pending). The Supervisor, its state, its management protocol,
`tilecast-admin`, the Debian package, the bootstrap installer, release
verification with TUF and Sigstore, and the first-run setup code exist.
The production TUF root and the signed 1.6.0 release inventory exist.
Studio can guide first-run setup and show system status, configuration,
resources, and maintenance jobs. Owners can repair, restart, and change
mail relay settings and network settings. Network changes are transactions
that confirm or roll back. Phase 5 adds signed updates, restore-based rollback, Supervisor package
updates and host-level backups. See [Managed updates and backups](tilecast-managed-updates.md)
and [Phase 5 qualification](tilecast-managed-phase5-qualification.md).
Phase 6 adds adoption of a Container installation, the return to
Container, and restore onto a fresh host. See
[Managed adoption and recovery](tilecast-managed-adoption.md) and
[Phase 6 qualification](tilecast-managed-phase6-qualification.md).
Tilecast 1.6.0 includes signed Managed packages and both Server image
architectures. The public installer uses the pinned release on approved hosts. The maintainer approved availability before the remaining release qualification was completed. See [Phase 7 qualification](tilecast-managed-phase7-qualification.md) for the outstanding scenarios.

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
| `/run/tilecast/proxy/`             | root, 0700                  | Admin socket of the managed HTTPS proxy.                 |

Tilecast data stays in the Docker volumes `tilecast_postgres_data` and
`tilecast_tilecast_data`, the same volumes that Tilecast Container uses. The
managed HTTPS proxy keeps its certificates in `tilecast_caddy_data` and
`tilecast_caddy_config`. The Supervisor keeps them when managed HTTPS is
turned off.

## Deployment

The Supervisor stores a `DesiredState` for each change as an immutable
generation. It tracks three generation pointers:

- `desired`: the generation to make true.
- `applied`: the last generation for which the Supervisor attempted to apply the project. A failed image pull can set this pointer before Compose changes any containers.
- `knownGood`: the last generation that passed the Server readiness check.

`DesiredState` fields:

| Field                              | Rule                                                                                                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                    | `2` for new generations. `1` is still read and rendered unchanged. See [Schema evolution](#schema-evolution).                                                                             |
| `projectName`                      | Starts with a lowercase letter, at most 63 characters. Lowercase letters, digits, `-`, `_`. Normal installations use `tilecast`.                                                          |
| `channel`                          | `stable` or `beta`. A Stable channel cannot install a Beta version.                                                                                                                       |
| `serverVersion`                    | A release version, for example `0.27.0` or `0.27.0-beta.3`.                                                                                                                               |
| `images.server`, `images.postgres` | Fully qualified references pinned to a sha256 digest. The policy approves the repository.                                                                                                 |
| `images.proxy`, `images.tunnel`    | Optional. The Caddy and cloudflared digests of the release inventory. They run only when the network settings use them.                                                                   |
| `platform`                         | Empty, `linux/amd64`, or `linux/arm64`.                                                                                                                                                   |
| `publicUrl`                        | An HTTP or HTTPS origin without credentials, path, query, or fragment. It sets `TILECAST_PUBLIC_URL` and `TILECAST_COOKIE_SECURE`. In schema 2 it must be the Studio origin of `network`. |
| `bindings`                         | One to eight host IP addresses and ports for the Server. An unspecified address (`0.0.0.0`, `::`) is refused. In schema 2 they must be the bindings of `network`.                         |
| `network`                          | Schema 2 only. The typed network settings. See [Networking](#networking).                                                                                                                 |
| `release`                          | `verified`, `commit`, `serverSigner`, `verifiedAt`. A verified generation came from the signed release metadata.                                                                          |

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

The Server also receives `TILECAST_LOCAL_PLAYER_URL` when the network
settings publish a local Player address. It is not a secret. The Server
uses it only to choose the address that `GET /install-edge.sh?network=local`
writes into a Player.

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

| Operation                                   | Request                                             | Result                                                                                        |
| ------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET /v1/status`                            | —                                                   | Supervisor, installation, deployment, Engine, services, running job, and issues.              |
| `GET /v1/doctor`                            | —                                                   | Diagnostic checks and issues.                                                                 |
| `GET /v1/issues`                            | —                                                   | Open issues.                                                                                  |
| `GET /v1/jobs?limit=N`                      | `N` from 1 to 200                                   | Recent jobs, newest first.                                                                    |
| `GET /v1/jobs/{id}`                         | —                                                   | One job.                                                                                      |
| `POST /v1/reconcile`                        | `{}`                                                | `202` and the new job.                                                                        |
| `POST /v1/services/{start,stop,restart}`    | `{"services": ["server"]}`; empty selects all       | `202` and the new job.                                                                        |
| `GET /v1/logs?service=S&tail=N&follow=true` | `S` is `server` or `postgres`; `N` from 1 to 10,000 | Plain text output.                                                                            |
| `POST /v1/setup-code`                       | `{}`                                                | `202`, the new `code`, `expiresAt`, and the job. `409 setup_complete` after setup.            |
| `POST /v1/server-credential`                | `{}`                                                | `202` and the credential rotation job; does not return the token.                             |
| `GET /v1/network`                           | —                                                   | Network settings, addresses, discovery, certificate, and a pending change.                    |
| `GET /v1/network/interfaces`                | —                                                   | Host interfaces and the recommended local address.                                            |
| `POST /v1/network/cancel`                   | `{}`                                                | Restores the settings of a change that waits for confirmation.                                |
| `POST /v1/network/reset`                    | `{"address", "port", "loopbackOnly"}`, all optional | `202` and a job that turns off remote access. With `loopbackOnly`, omit the address and port. |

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
| `GET /v1/settings/tuning`, `PUT /v1/settings/tuning` | Read or change the twelve bounded Server tuning settings.                                                      |
| `GET /v1/network`, `GET /v1/network/interfaces`      | Read the network configuration and the host interfaces.                                                        |
| `POST /v1/network/plan`                              | Validate a proposal and run the preflight. Changes nothing.                                                    |
| `POST /v1/network/changes`                           | Start a network change. A tunnel token is accepted only with the `replace` action and never returned.          |
| `POST /v1/network/transaction/confirm`, `/cancel`    | Confirm a pending change with the origin of the browser request, or restore the previous settings.             |

The socket permits four concurrent requests and 16 KiB request bodies.
The minimum interval between accepted repair requests is 30 seconds,
restart requests 60 seconds, network changes 30 seconds, email changes 10
seconds, network plans 2 seconds, and cancellations 5 seconds. Repair,
restart, email, and network changes share a limit of 12 per hour. Limits are in memory and reset
when the Supervisor restarts. The one-job limit is shared with the local
management socket.

Studio calls Server routes, not the Unix socket. Each route requires a
Studio session and `system.manage`. The Owner role is also necessary for
logs, repair, restart, email changes, host interfaces, and network plans,
changes, confirmations, and cancellations. Mutations require CSRF and the
Server operations rate limit. Integration tokens, OAuth grants, CLI tokens,
MCP tools, plugins, and Player credentials cannot use these routes.
The Server records accepted and failed operations in its audit log.
The Supervisor records its authenticated requester and the asserted user.
The asserted identity is for attribution, not authorization at the host.

## Guided setup and System settings

The setup code is checked before the Owner enters account details.
Verification does not consume the code. The transaction that creates the
first Owner checks the code again. Container skips the setup code.
After account creation, both methods check the Server, database and
media storage. Managed also checks the Supervisor and release verification.
The network step lists Studio and Player addresses separately on Managed.
It asks one question: Studio on this network only, or also away from the
site. The second answer opens the network wizard in the step. There, the
wizard shows only the remote modes and keeps the current local access.
Automatic Cloudflare setup is first when the installation reports the
`network-cloudflare` operation. If not, Cloudflare Tunnel is first. A change
in progress or a running automatic setup shows its progress and its
confirmation in the step. Container shows the configured public URL and has
no host controls. The Owner can add a screen or resume from
Overview. See [guided setup state](settings.md).

Settings → System shows the actual installation method and service health,
release verification, storage, resource use, configuration ownership,
diagnostics, and jobs. Owners change the network under Settings, System,
Network. Owners can check and install verified updates, change the release policy and
recover an interrupted update. The Backups panel adds off-site copies and
protected recovery points for Managed installations. Player updates use their
existing controls.
Container installations have no host operations. A disconnected or
incompatible Supervisor leaves local Server checks and existing Container
features available, but does not offer host operations.

The Server reads deployment settings at start. Studio distinguishes
Supervisor-owned, externally configured, and default settings. The mail
relay, network settings, and selected Server tuning settings are editable. The network settings set
`TILECAST_PUBLIC_URL`, `TILECAST_COOKIE_SECURE`, and
`TILECAST_LOCAL_PLAYER_URL`, which Studio changes only through a network
change. The restricted protocol gives the
current configuration generation as a revision. A change with a stale
revision is refused; the Supervisor also checks the revision after the
maintenance slot is acquired.

The carried-setting registry retains the original accepted ranges for stored
generations. The tighter Studio tuning limits apply only to changed values.
An unchanged legacy value does not prevent a different tuning change.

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

The tuning operation changes media worker count (1 to 32), maximum upload
size (1 MiB to 1 TiB), media disk reserve (1 byte to 1 TiB), and cached
Player release retention (1 to 3650 days). Video compatibility limits
set maximum width and height (16 to 16384 pixels), and frame rate
(1 to 240 frames per second). They apply to new compatibility processing,
not existing playback variants. Log level accepts debug, info, warn, or error.
The online font catalog can be enabled or disabled without removing
previously imported fonts. Schedule capacity includes a maximum of 1 to
10000 schedules and 1 to 1000 targets per schedule. The 1-to-365-day
prefetch ceiling bounds both inherited and explicitly saved organization
limits; it can reduce the amount of content prepared for offline playback.
The operation preserves other carried
settings. A value equal to its default removes the override. The request
contains these twelve typed fields and the generation revision, not arbitrary
environment variables. The same recovery record stores the previous
generation without a secret name or value. Recovery does not change any
credential. The Supervisor restarts the Server and checks readiness.

Studio follows job IDs and reads persistent job history after a refresh
or Server restart. Interrupted jobs are marked as such before new requests
are accepted. Startup then reconciles the desired state. Host-level update and backup transactions are later phases.

## Networking

The Supervisor owns how staff and Players reach the installation. Owners
change it in Studio under Settings, System, Network. Nothing in the network
settings accepts a Compose document, a proxy configuration, a command, a
host path, an image, or a firewall rule.

### Network settings

| Field                                      | Rule                                                                                                                                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recoveryPort`                             | The loopback port that is always published. The Supervisor checks readiness through it. An administrator reaches Studio through it with an SSH tunnel when no other address works.  |
| `local.enabled`                            | Publishes the Server directly on one local address.                                                                                                                                 |
| `local.address`, `local.port`              | A private, unique local, or shared (100.64.0.0/10) address of the host. Loopback, link-local, multicast, unspecified, and public addresses are refused: plain HTTP is never public. |
| `local.hostname`                           | Optional. A name that local DNS resolves to the address. Players then use the name.                                                                                                 |
| `remote.mode`                              | `none`, `managed-https`, `cloudflare-tunnel`, or `external-proxy`.                                                                                                                  |
| `remote.hostname`                          | The public DNS name of Studio. Lowercase, at least two labels, no IP address, and no `.local`, `.lan`, `.home`, `.internal`, `.test`, or similar names.                             |
| `remote.proxyAddresses`                    | Managed HTTPS only. One to four host addresses where the proxy publishes ports 80 and 443.                                                                                          |
| `remote.acmeEmail`                         | Managed HTTPS only. Optional contact for the certificate authority.                                                                                                                 |
| `remote.upstreamAddress`                   | External proxy only. Loopback for a proxy on the host, or a private address for a proxy elsewhere.                                                                                  |
| `remote.port`                              | External proxy only. The public HTTPS port when it is not 443.                                                                                                                      |
| `remote.tunnelId`, `remote.tokenSet`       | Cloudflare Tunnel only. The Supervisor derives them from the connector token. A request that sets them is refused.                                                                  |
| `discovery.enabled`, `discovery.interface` | Advertise the local Player address with DNS-SD. Needs local access. The interface defaults to the one that holds the local address.                                                 |

Local Players can use a private IPv4 address without a hostname. For a shared IPv4 or unique local IPv6 binding, configure a `.local` name that resolves to the binding. The existing Player URL policy does not accept these address literals or other DNS suffixes over HTTP.

The settings produce every address of the installation:

| Address             | Value                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| Studio origin       | `https://<remote.hostname>` with remote access, otherwise the local Player origin, otherwise loopback. |
| Local Player origin | `http://<local.hostname or local.address>:<local.port>`.                                               |
| Player origins      | The local Player origin and, with remote access, the Studio origin. Both reach the same Server.        |
| Server bindings     | `127.0.0.1:<recoveryPort>`, the local address, and the upstream of an external proxy.                  |
| Recovery address    | `http://127.0.0.1:<recoveryPort>`, on the host only.                                                   |
| Internal addresses  | `server:8080` on the internal `proxy` and `tunnel` networks. They are never shown to people.           |

| Remote mode         | TLS                               | Service                                                                                 |
| ------------------- | --------------------------------- | --------------------------------------------------------------------------------------- |
| `none`              | None on the local network         | —                                                                                       |
| `managed-https`     | Caddy, publicly trusted with ACME | `proxy`: Caddy on the `proxy` (internal) and `proxy_public` networks, ports 80 and 443  |
| `cloudflare-tunnel` | Cloudflare edge                   | `tunnel`: cloudflared on the `tunnel` (internal) and `tunnel_egress` networks, no ports |
| `external-proxy`    | The administrator's proxy         | —                                                                                       |

### Schema evolution

Generations written before Phase 4 have schema 1 and no `network` field.
The Supervisor renders them exactly as before. Studio shows settings
derived from their public URL and bindings and marks them as legacy. The
first network change, or `tilecast-admin network reset`, writes a schema 2
generation. Earlier generations are not rewritten. New installations from
`tilecast-supervisor init` use schema 2. The installer rejects requested
`--bind` addresses or ports that cannot be represented by the new schema,
rather than silently dropping them. A release inventory may declare
`deploymentSchema` 1 or 2.

### Preflight

A plan validates the proposal and checks the host without changing it:

- each address is on an interface that is up and not internal, with a
  warning for an address that DHCP assigned;
- each port is free: the Supervisor reads the listening sockets of the
  host and the ports that other containers publish, and ignores ports that
  the current generation already publishes;
- the discovery interface exists;
- the public hostname resolves; for managed HTTPS it must resolve, and not
  to loopback or link-local.

### Change transaction

A network change is one maintenance job. It holds the maintenance lock
until it commits or rolls back.

1. Validate the proposal again against the current generation, and run
   the preflight.
2. Store the root-only recovery record `network_transaction` in the secret
   directory. It holds the previous desired state and, when the change
   replaces or removes it, the previous tunnel token.
3. Store a new tunnel token, or remove it when the change leaves Cloudflare
   Tunnel.
4. Store the candidate generation. It is not known-good yet.
5. Apply it: Compose recreates what differs, the Supervisor loads the Caddy
   configuration, and `/readyz` must pass through the recovery binding.
6. Verify each route that the settings promise (see below).
7. When the Studio origin or the remote mode changes, wait up to 10 minutes
   for an Owner to confirm the change through the new Studio origin.
8. Mark the generation known-good and remove the recovery record. Removing
   the record is the commit.

On a failure, a cancellation, or the deadline, the Supervisor restores the
previous token and writes the previous desired state as a new generation,
removes the record, and applies it. The job fails with a stable code, for
example `confirmation_expired`, `cancelled`, `tls_invalid`, or
`tunnel_no_route`. Studio and `tilecast-admin network` show the outcome.

At startup, before it accepts requests, the Supervisor reads the record:

- A change that waits for confirmation and has time left resumes in a
  `network-confirm` job, which applies the candidate again.
- Any other change is restored, with the code `interrupted` or
  `confirmation_expired`.

While a record exists, repair, restart, mail relay changes, and other
network changes are refused with `network_change_pending`. A local
`tilecast-admin network reset` cancels a pending change and waits for its
rollback before resetting the restored configuration.
Use `tilecast-admin network reset --loopback-only` when the local
address or hostname no longer works. This command keeps the recovery
port, disables local and remote access, and removes the tunnel token.
It checks the installation identity through loopback before it commits.
Access Studio through an SSH tunnel to the recovery port.
For a schema 1 installation with a compatible private IPv4 binding,
the default reset removes an inherited hostname that Players cannot use.

### Route verification

The `/readyz` probe through loopback proves only that the Server runs. A
change also checks each real route. A check requests
`GET /api/v1/system/identity` and requires `200` and the installation ID that
the Server reports through loopback.

| Route           | Check                                                                                                                               | Gate                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Local           | The local origin, connected to the local address; if a hostname is configured, also through the host name service (including mDNS). | Yes                      |
| Host only       | The recovery origin through loopback when no other routes are configured.                                                           | Yes                      |
| Managed proxy   | The Studio origin, connected to the first proxy address, with a certificate trusted by the system roots.                            | Yes, for up to 3 minutes |
| Managed, public | The Studio origin through DNS. Many routers do not loop a public address back, so a failure is a warning.                           | No                       |
| Tunnel          | The Studio origin through DNS and the Cloudflare edge.                                                                              | Yes, for up to 3 minutes |
| External proxy  | The upstream binding, then the Studio origin through DNS.                                                                           | Yes                      |

Route checks send no credentials or cookies, follow no redirects, read at
most 64 KiB, and time out after 10 seconds. They refuse unspecified,
multicast, and link-local addresses, which include cloud metadata
services, and reach loopback only for checks of this host. They classify
common failures: an untrusted certificate, DNS, a timeout, a redirect, a
Cloudflare Access sign-in, a Cloudflare challenge or block, a tunnel
without a connection (`530`), a tunnel route to the wrong service (`502`),
and a different installation.

### Confirmation

Studio at the new origin sends the confirmation. The Server forwards the
browser `Origin` header of that request, never Host or forwarded headers.
The Supervisor commits only when it equals the candidate Studio origin.
Studio at the old origin can cancel. The local administrator can cancel
with `tilecast-admin network cancel`.

A change of the Studio origin can change the passkey relying party. Before
it sends a change, the Server counts the accounts with passkeys. It refuses
the change with `owner_recovery_required` when the acting Owner has passkeys
but no authenticator app and no unused recovery codes. Otherwise it requires
`acknowledgePasskeys`. Accounts, sessions, devices, schedules, and pairings
are not changed. Cookies stay host-only, so staff sign in again at a new
origin.

### Managed HTTPS

Caddy 2.11 runs from the digest of the release inventory. It starts with
`caddy run --resume` and `CADDY_ADMIN=unix//run/caddy-admin/admin.sock`. The
host directory `/run/tilecast/proxy` is mounted there, and nowhere else. The
Supervisor generates a JSON configuration from the network settings and
loads it with `POST /load` on every reconcile. Caddy validates it and keeps
the running configuration when it refuses one. The configuration:

- has one route for the hostname, which proxies to `server:8080`, keeps the
  Host header, adds `X-Forwarded-For` and `X-Forwarded-Proto`, streams
  responses, and passes WebSocket upgrades and uploads of any size;
- has a TLS automation policy for that one name with Caddy's default ACME
  issuers, or the given contact email; on-demand TLS is never enabled;
- redirects HTTP to HTTPS on port 80 and serves HTTP/1.1 and HTTP/2.

Caddy uses its TLS defaults, including TLS 1.3 with `X25519MLKEM768` for
compatible clients. It continues to accept classical TLS. The private
connection from Caddy to the Server uses HTTP. See
[TLS key agreement](deployment.md#tls-key-agreement) for verification.

CertMagic in Caddy obtains and renews the certificate. Issuance needs a DNS
record that points to the site and ports 80 and 443 forwarded to a proxy
address. The Supervisor does not change DNS or the router. Status reports
the certificate expiry and warns 14 days before it.

### Cloudflare Tunnel

cloudflared 2026.11 runs from the digest of the release inventory with
`tunnel --no-autoupdate --metrics 127.0.0.1:20241 run --token-file
/run/secrets/tunnel_token`. The administrator creates the tunnel and its
published application route (`http://server:8080`) in Cloudflare. The
connector token runs the tunnel; it does not let Tilecast change DNS or
other Cloudflare settings. The Supervisor validates the token format, keeps
only the tunnel ID in the desired state, and stores the token as the secret
`tunnel_token`. A label with a truncated hash of the token makes Compose
recreate the connector when the token changes.

### Automatic Cloudflare setup

The Supervisor can create the tunnel, its route, and the DNS record. The
Owner gives it a temporary Cloudflare API token. Setup uses the same
connector, secret, network change, route check, confirmation, and rollback
as manual setup. No Tilecast service takes part, and no process runs after
setup.

#### Authorization

The token needs these permissions. Configuration Rules are optional.

| Permission                         | Use                                                             |
| ---------------------------------- | --------------------------------------------------------------- |
| Account, Cloudflare Tunnel, Edit   | Create, configure, read, and delete the tunnel. Read its token. |
| Zone, Zone, Read                   | List the active domains.                                        |
| Zone, DNS, Edit                    | Find conflicts, and create and delete the CNAME record.         |
| Zone, Config Rules, Edit, optional | Add and delete one Configuration Rule for package frames.       |

Studio links to the Cloudflare page that creates an account-owned token
with the permissions filled in, by permission group ID. The page for a
user-owned token accepts only short permission keys. There is no key for
tunnels, so the Owner adds that permission on the page. The Owner limits
the token to one account and the Tilecast domain, and sets an expiry.

The Supervisor never asks for a global API key or for permission to create
tokens. It lists the active zones. It verifies a user token at
`/user/tokens/verify` and an account token at
`/accounts/{id}/tokens/verify`. A zone whose account refuses a tunnel list
is marked not usable.

The token is accepted on three paths:

- Studio over HTTPS or a loopback address. The Server refuses
  `POST /system/managed/network/cloudflare/authorization` with
  `insecure_transport` unless the `Origin` header is `https`, or `http` with
  a loopback host, and the request is not cross-site. Studio shows the
  token field only when `window.isSecureContext` is true. On plain LAN HTTP
  it shows the two other paths.
- Studio through an SSH tunnel to the recovery port, at
  `http://127.0.0.1:<recoveryPort>/settings/system/network?setup=cloudflare`.
- `sudo tilecast-admin network cloudflare authorize` on the host. The
  command reads the token without echo, or the first line of
  `--token-file`. Studio sees the authorization in the network view and
  continues with its ID.

The Supervisor holds one authorization in memory for at most 30 minutes,
and not after the token expires.
One setup consumes it. A new authorization replaces an unused one. The
token is never written to the state file, a secret, a job, a log, an audit
event, or a response. `tilecast-admin network cloudflare forget` discards
it.

#### Provisioning

`internal/cloudflare` is the API client. It has a fixed origin
(`https://api.cloudflare.com/client/v4`), a 20-second timeout per request,
a 2 MiB response limit, and no redirects. It retries `GET`, `PUT`, and
`DELETE` after 429 and 5xx answers at most two times, and only when
`Retry-After` is 10 seconds or less. It never retries `POST`. It accepts
only 32-character hexadecimal and UUID identifiers in paths. Studio cannot
send a path or a method to it.

The plan does not change anything. It checks the token permissions, the
zone, and that no DNS record uses the name. It does not resolve the name,
so that resolvers do not cache a negative answer. With the compatibility
option, it sends the rule with `dry_run`.

The job then does these steps. Before each Cloudflare call it writes the
resource as `unknown` to the record `cloudflare-operation`. After the
answer it writes `created` and the ID.

1. Check again that no DNS record uses the name.
2. Create a remotely managed tunnel named
   `tilecast-<hostname with dashes>-<operation>`.
3. Set its ingress: the hostname to `http://server:8080`, then
   `http_status:404`.
4. Create a proxied CNAME record to `<tunnel>.cfargotunnel.com`. Its comment
   is `Tilecast remote access <operation>`.
5. Optional: add one `set_config` rule to the `http_config_settings`
   entry point of the zone. The rule matches the hostname and
   `/api/v1/player/packages/*/frame`. It turns off Rocket Loader, RUM,
   Zaraz, email obfuscation, automatic HTTPS rewrites, and Cloudflare
   Fonts. The Supervisor adds a rule to the entry point and does not
   replace it. It creates the entry point only when the zone has none. A
   quota or permission refusal is a warning; setup continues without the
   rule.
6. Read the connector token and check that it names the tunnel.
7. Start the network change with the connector token. The phase is
   `applying`, and the record holds the transaction ID.

When the network change commits, the operation is `committed` and the
Supervisor discards the API token. The connector token stays as the
secret `tunnel_token`.

#### Cleanup

When a step fails, the Owner cancels, the route check fails, or the
confirmation expires, the Supervisor removes what this operation created,
in reverse order. It removes a resource only when it still has the form
setup gave it:

- the rule has its reference and expression;
- the DNS record is a CNAME to the tunnel with the comment of the
  operation;
- the tunnel has the name of the operation.

A resource that changed is `kept`. A resource in the state `unknown` is
found by the comment or the name. The tunnel is deleted after the
connector stops: its connections are removed first, and the delete is
tried three times.

Without the API token, for example after a restart, the operation is
`cleanup-required` with `authorization_needed`. A failed delete gives
`cleanup_failed`. Studio then asks for a new authorization and calls
`/cleanup`, or the Owner removes the resources in Cloudflare and calls
`/dismiss`. Only one operation can exist. A new setup waits until it is
resolved.

At startup, `RecoverCloudflare` runs after `RecoverNetwork`:

| Phase at restart           | Result                                                                  |
| -------------------------- | ----------------------------------------------------------------------- |
| `provisioning`, `cleaning` | `cleanup-required`, code `interrupted`.                                 |
| `applying`                 | Waits for the network transaction while its record exists.              |
| `applying`, no record      | `committed` when the network result committed, else `cleanup-required`. |

### External proxy

The administrator's proxy forwards the public hostname to the upstream
binding. Studio shows the upstream and examples for Caddy, nginx, Traefik,
and Apache. The proxy must keep the Host header, forward WebSocket
upgrades, allow large uploads, and present a trusted certificate. The
Supervisor checks the upstream and the public origin. It never changes the
proxy.

### Discovery

The Supervisor advertises the local Player origin through the Avahi daemon
of the host, with the maintained Avahi D-Bus API. The record keeps the
contract of the Server's zeroconf advertisement: service type
`_tilecast._tcp`, domain `local.`, instance name `Tilecast - <organization>`,
and the TXT keys `path`, `base-url`, `installation-id`, and `api-version`.
`base-url` is the local Player origin, never the public Studio origin. The
Server keeps `TILECAST_MDNS_ENABLED=false`, so one advertiser exists.
The optional [`studio-url` key](mdns-discovery.md) gives the iOS app
the configured HTTPS origin for Studio.

- The record is published only on the interface that holds the local
  address, or the chosen interface.
- A name conflict selects Avahi's alternative name and keeps it.
- Every 30 seconds the Supervisor checks that the address is still on the
  host. When a DHCP renewal removes it, the record is withdrawn and status
  explains the cause.
- When Avahi restarts, the Supervisor registers again.
- Without Avahi, status reports `unavailable`. Players still connect with a
  typed address.

The Debian package recommends `avahi-daemon`. The installer does not
install recommendations; install the package to use discovery.

### Host network inspection

`GET /v1/network/interfaces` lists interfaces and addresses. Loopback,
container bridges, `veth` devices, and similar interfaces are excluded. VPN
interfaces (`wg`, `tun`, `tailscale`, and similar) need an explicit choice.
Addresses are classified as private, shared, unique local, link-local, or
public, and as assigned by DHCP when the kernel reports a finite lifetime.
The recommendation is a usable IPv4 address on the interface of the default
route. With two equal candidates, nothing is recommended. The unit allows
`AF_NETLINK` to read interfaces. It cannot change them: the capability
bounding set is empty.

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
| `network-change-pending`                                                                | A network change waits for confirmation (info).                                                                              |
| `discovery-unavailable`                                                                 | Discovery is on, but the record is not published (warning).                                                                  |
| `certificate-expiring`                                                                  | The managed HTTPS certificate expires in less than 14 days (warning).                                                        |
| `remote-access-unavailable`                                                             | The Studio origin does not answer with a trusted certificate (warning).                                                      |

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
`docker.io`, and `avahi-daemon` for discovery.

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
   the default route (RFC 1918 only). On a shared or public address, the
   installer uses loopback and prints an SSH tunnel command instead. It stops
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

`https://tilecast.org/install.sh` and `https://tilecast.org/install-container.sh`
serve the Tilecast Container installer. `https://tilecast.org/install-managed.sh`
serves the Managed bootstrap. It refuses to install until
`deploy/managed/readiness.json` is `enabled` with a launch record. Only a
maintainer changes the default installer.

## systemd

`tilecast-supervisor.socket` and `tilecast-supervisor-server.socket` create
the two sockets. The Server socket uses numeric gid 101 even if this gid
has no group on the host. The socket keeps mode 0660. The Supervisor still
checks the peer uid and the Server credential. `tilecast-supervisor.service` is `Type=notify` with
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

| Command                                                                     | Action                                                                                                                                        |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`                                                                    | Overview and open issues.                                                                                                                     |
| `doctor`                                                                    | All diagnostic checks.                                                                                                                        |
| `logs [server\|postgres] [-f] [-n N]`                                       | Service output.                                                                                                                               |
| `start`, `stop`, `restart [service...]`                                     | Service actions. `stop` and `restart` ask for confirmation and require `--yes` without a terminal.                                            |
| `repair`                                                                    | Reconcile the desired generation and wait for readiness. Asks for confirmation and requires `--yes` without a terminal.                       |
| `jobs [id]`                                                                 | Job history or one job.                                                                                                                       |
| `setup-code`                                                                | Issue a new first-run setup code. Asks for confirmation; requires `--yes` without a terminal.                                                 |
| `rotate-server-credential`                                                  | Replace the restricted Server token and recreate the Server.                                                                                  |
| `network [status]`                                                          | Studio address, Player addresses, remote access, discovery, certificate, and a pending change.                                                |
| `network interfaces`                                                        | Host interfaces and the recommended local address.                                                                                            |
| `network cancel`                                                            | Undo a network change that waits for confirmation.                                                                                            |
| `network reset [--address A] [--port P]` or `network reset --loopback-only` | Turn off remote access, remove the tunnel token, and keep or set one local address, or keep only the recovery binding. Asks for confirmation. |
| `network cloudflare authorize [--token-file F]`                             | Read a Cloudflare API token without echo, verify it, and keep it in memory for automatic setup.                                               |
| `network cloudflare forget`                                                 | Discard the Cloudflare authorization.                                                                                                         |
| `adopt discover`                                                            | List Container installations on the host and what blocks their adoption. Changes nothing.                                                     |
| `adopt plan [project]`                                                      | Show the adoption plan, its acknowledgements, and its fingerprint. Changes nothing.                                                           |
| `adopt apply [project] --fingerprint F`                                     | Adopt with the reviewed plan. `--acknowledge ID` for each required acknowledgement.                                                           |
| `adopt status`, `adopt recover`                                             | Show or resolve an interrupted adoption, detach, or restore. Also under `recovery`.                                                           |
| `detach plan`, `detach apply`                                               | Return to Tilecast Container. Writes a root-only Compose project to `/etc/tilecast/container`.                                                |
| `detach recover`                                                            | Resolve an interrupted detach.                                                                                                                |
| `attach`                                                                    | Return a detached installation to the Supervisor without change.                                                                              |
| `recovery installations`                                                    | List installations that the off-site repository can restore.                                                                                  |
| `recovery import <file>`                                                    | Verify and import a host archive into the Server backup root without replacing an existing archive.                                           |
| `recovery restore`                                                          | Replace a fresh installation with a restored one. `recovery recover` resolves an interrupted restore.                                         |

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

The network test needs the published ports, the proxy admin socket,
netlink, and mDNS of the Docker host. The script cross-compiles the test
and runs it in a container on the Docker host with host networking, the
Docker socket, and its own D-Bus and Avahi daemons:

```sh
docker build -f deploy/docker/Dockerfile -t tilecast/server:managed-it .
apps/supervisor/internal/integration/run-on-docker-host.sh tilecast/server:managed-it
```

It moves a real deployment from loopback to a local address with
discovery, to managed HTTPS with Caddy's local test CA, through a refused
certificate and a cancelled Cloudflare Tunnel change, and back with
`network reset`. It pairs one Player through the local address and one
through HTTPS. It checks TLS 1.3 with `X25519MLKEM768` on the HTTPS and WSS
connections. It checks manifests, WebSocket upgrades, an 8 MiB upload,
and downloads on both routes, local Players while the proxy is stopped, the
Avahi record and its recovery after an Avahi restart, and that the
connector holds no token outside its secret file. It does not contact a public certificate
authority or Cloudflare.

The package test covers a fresh host, host layout and permissions, secrets absent from
container environments and the journal, setup with and without the code,
a rerun of the installer, a container restart, removal and purge without
data loss, reinstallation, and refusal of an unsupported host. It is
not VM qualification. The Lima harness in `scripts/qualification/managed`
runs a real kernel boot, real network interfaces, and cloud images of Debian
and Ubuntu. See the
[Phase 7 qualification](tilecast-managed-phase7-qualification.md).
