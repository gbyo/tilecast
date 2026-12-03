# Tilecast Managed threat model

This document is the threat model of the Tilecast Supervisor. It applies to
Phases 1 to 6 and states the controls that later phases must keep. The decision
record is [`adr/tilecast-managed.md`](adr/tilecast-managed.md).

## Assets

| Asset                | Location                                                                    | Impact of loss                                                                                                                   |
| -------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Docker Engine access | `/var/run/docker.sock`                                                      | Root on the host. Any principal that controls the Supervisor's Docker requests controls the host.                                |
| Deployment secrets   | `/etc/tilecast/secrets`                                                     | Database password: full read and write access to Tilecast data. Presentation Network key: decryption of saved Wi-Fi credentials. |
| Supervisor state     | `/var/lib/tilecast/supervisor.db`                                           | Desired deployment and job history. It contains no secret. Tampering can request a different pinned image within the policy.     |
| Tilecast data        | Docker volumes `<project>_postgres_data` and `<project>_tilecast_data`      | Content, accounts, device credential hashes, TOTP secrets.                                                                       |
| Management socket    | `/run/tilecast/supervisor.sock`                                             | Start, stop, restart, reconcile, logs, status, and new setup codes.                                                              |
| Setup code           | Printed once; its hash is in `/etc/tilecast/secrets/setup_code`             | Before the first Owner exists: ownership of the installation.                                                                    |
| Release trust anchor | Compiled into the Supervisor; verified cache in `/var/lib/tilecast/release` | Choice of every image and package the Supervisor installs.                                                                       |
| Tunnel token         | `/etc/tilecast/secrets/tunnel_token`                                        | Runs the Cloudflare tunnel: anyone with it can receive the traffic of the public hostname.                                       |
| Proxy admin socket   | `/run/tilecast/proxy/admin.sock`                                            | Full control of the managed Caddy proxy: routes, certificates, and the published ports.                                          |
| Studio origin        | The `network` settings of the desired state                                 | Session cookies, CSRF, passkeys, links, and the address that staff and remote Players trust.                                     |

## Trust boundaries

1. **Local administrator to Supervisor.** The administrator runs
   `tilecast-admin` as root or as a member of `tilecast-admin`. The kernel
   reports the caller uid with `SO_PEERCRED`. The Supervisor checks the uid
   and the group membership on every request.
2. **Supervisor to Docker Engine.** The Supervisor is root-equivalent through
   Docker. The deployment policy, not the process sandbox, limits what it asks
   Docker to do.
3. **Supervisor to managed containers.** The Server and PostgreSQL are
   untrusted from the point of view of the Supervisor. They receive only
   their own secrets as files. They have no Docker socket or management socket.
4. **Server to Supervisor (Phase 3).** Studio requests reach the Supervisor
   through the Server on a separate socket with a per-installation credential
   and a smaller operation set. The kernel peer uid must be 100 and the token
   must match the current root-only credential. The directory is mounted
   read-only; PostgreSQL has no mount.
5. **Release publisher to Supervisor.** TUF metadata signed by a protected release key authenticates the inventory;
   a distinct automatic key authenticates freshness. Two of three offline
   root keys authorize role changes. Sigstore provenance authenticates
   the Server image and each Supervisor package, including rollback. See
   [`tilecast-managed-release-trust.md`](tilecast-managed-release-trust.md).
6. **Browser to a fresh Server.** Until the first Owner exists, anyone who
   can reach the Server could create the Owner. The setup code limits this
   to the person who has the host output.
7. **Download host to installing administrator.** `curl | sudo bash` trusts
   the HTTPS origin of the script. The script pins the SHA-256 of the
   package of its release.

## Threats and controls

| Threat                                                                                       | Control                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An unprivileged local account uses the socket.                                               | Socket mode 0660, group `tilecast-admin`. The Supervisor also checks the kernel peer uid and refuses with `403`. Socket permissions alone are not the control.                                                                                                                                                                                                                                            |
| A caller asks the Supervisor to run a command, mount a host path, or run an arbitrary image. | The protocol has no such operation. Requests name only an operation from a closed set and managed service names. Unknown fields are refused.                                                                                                                                                                                                                                                              |
| A crafted value changes the Compose template.                                                | The template is compiled into the binary. Values come from a validated `DesiredState`. Image references must parse as fully qualified, sha256-pinned references; addresses must parse as IP addresses. Interpolation uses a closed map and never the process environment.                                                                                                                                 |
| A rendered project contains more than intended.                                              | `CheckProject` refuses any extra service, repository outside the policy, bind mount, host namespace, capability, device, published PostgreSQL port, unknown environment variable, variable without a value, or secret source. The check runs after interpolation on the loaded model.                                                                                                                     |
| A secret leaks into logs, labels, job state, or `docker inspect`.                            | Secrets travel as Compose `environment:` secrets from the in-memory project environment. Compose copies them into `/run/secrets` with mode 0400 for the consuming uid. Service variables must have explicit values, so Compose cannot fill one from a secret. The project environment is excluded from YAML and JSON serialization. The Docker integration test checks container environments and labels. |
| A symbolic link redirects a secret read or write.                                            | The secret store uses `os.Root`, `O_NOFOLLOW`, regular-file and mode checks, owner checks, and exclusive creation with `link(2)`.                                                                                                                                                                                                                                                                         |
| A secret is replaced and data becomes unreadable.                                            | `Ensure` never replaces a secret. `init` refuses to create a database password when the PostgreSQL volume already exists.                                                                                                                                                                                                                                                                                 |
| The Supervisor changes an unrelated Docker application.                                      | Every operation targets the managed project. Inspection filters on the project label and `org.tilecast.managed=true`. A container that claims the project name without the managed label blocks all changes. The Docker integration test keeps an unrelated Compose container running throughout.                                                                                                         |
| Two Supervisors, or a Supervisor and an administrator, change the project at once.           | bbolt holds an exclusive lock on the state file. One maintenance job runs at a time and others receive `409 operation_in_progress`.                                                                                                                                                                                                                                                                       |
| A crash leaves a job reported as running.                                                    | At start, every unfinished job becomes `interrupted`, and a reconcile converges the host. Checkpoints show which steps finished.                                                                                                                                                                                                                                                                          |
| A failed change is recorded as good.                                                         | A generation becomes known-good only after `/readyz` passes through a published binding.                                                                                                                                                                                                                                                                                                                  |
| Request floods or large bodies exhaust the Supervisor.                                       | Bodies are limited to 16 KiB, headers to 16 KiB, concurrency to 16 requests, job lists to 200 entries, and log tails to 10,000 lines.                                                                                                                                                                                                                                                                     |
| A restart loop hides a fault.                                                                | systemd limits restarts to five in ten minutes. The watchdog fires only when the state file is unusable. Docker restart policies keep the containers running while the Supervisor is down.                                                                                                                                                                                                                |
| An attacker on the LAN claims a fresh installation before the administrator.                 | The Server requires the one-time setup code (60 bits) before it creates the first Owner. Ten wrong codes in 15 minutes close setup; the login rate limit also applies. The code expires after 24 hours. The installer publishes Tilecast only on loopback and a private address, never a public one.                                                                                                      |
| The setup code leaks.                                                                        | The code is printed once and stored only as a hash. It is not in the state file, a job, the journal, a container environment, a URL, or Studio diagnostics. The Supervisor returns it only on the management socket. `tilecast-admin setup-code` replaces it, and the setup transaction makes it useless after the first Owner exists.                                                                    |
| A mirror or a network attacker serves an old, frozen, or mixed release set.                  | go-tuf v2 enforces timestamp expiry, version monotonicity against the verified cache, snapshot consistency, and target hashes.                                                                                                                                                                                                                                                                            |
| An attacker publishes a release, moves a tag, or replaces a GitHub asset.                    | Only targets signed by the targets role are installable. The targets key is restricted to the approved main-only environment; releases must be immutable and artifact provenance verifies independently. A registry tag or alias never selects a release.                                                                                                                                                                                                            |
| A Server image is built outside the release workflow.                                        | The Sigstore certificate must name `server-release.yml` on `main`, called by `release.yml`, in `gbyo/tilecast`, with SLSA provenance for the exact digest and a transparency log entry. Development images do not match.                                                                                                                                                                                  |
| A key is lost or compromised.                                                                | TUF root rotation with a threshold of the old and the new root. Clients follow the chain. A compromised freshness key cannot sign targets, but can freeze metadata until expiry or revocation. An attacker with an approved release-signing key can authorize metadata; exact package and Server provenance still verify independently. A compromised authorized build or GitHub admin can cross these shared boundaries. Root rotation recovers either online key; loss of the root threshold needs explicit administrator recovery, never a silent bypass.                                                         |
| The download host serves a modified installer.                                               | Out of scope for the script itself: a modified script can do anything as root. Each release publishes the stamped installer with a Sigstore attestation for download-and-inspect installations. The script pins the package digest, and the Supervisor verifies the release independently.                                                                                                                |
| Package removal destroys data.                                                               | The maintainer scripts never delete `/etc/tilecast`, `supervisor.db`, or a Docker volume, also on purge. The package test checks removal, purge, and reinstallation.                                                                                                                                                                                                                                      |
| The installer damages a host.                                                                | It never replaces or reconfigures a working Docker, never adds an account to `docker`, never changes firewall rules or interfaces, and stops when a Tilecast Container project or volume exists.                                                                                                                                                                                                          |
| The Supervisor process is used to escape further.                                            | The unit sets an empty capability bounding set, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`, address-family and system-call filters, and `MemoryDenyWriteExecute`. `systemd-analyze security` reports an exposure of 1.6. These settings do not limit Docker requests.                                                                                       |

## A compromised Tilecast Server

A compromised Server can read its own secrets, database, and media.
It holds its restricted Supervisor credential. It can read status, issues,
resources, bounded logs, job history, the network configuration, and the
host interfaces, and request repair, restart, mail relay changes, and
network changes. It can impersonate a Studio actor to the Supervisor.
The Supervisor never trusts that actor for host authorization. Each request
passes independent validation and policy. It cannot:

- name an image, a digest, a repository, or a registry;
- install an update, start a host backup, stop the installation, issue a
  setup code, or rotate its credential;
- publish plain HTTP on a public or unspecified address, choose a proxy
  port, mount a path, or make the Supervisor contact an address that the
  validated network settings do not name;
- read a tunnel token back;
- supply Compose content, a host path, a command, a unit, or a proxy
  configuration fragment;
- read a secret through the protocol;
- disable verification, downgrade below the TUF rollback floor, or remove
  volumes.

It can cause denial of service, for example by repeated restarts or by a
network change that a person then fails to confirm. The restricted socket
limits concurrency to four requests, separates accepted repairs by 30
seconds, restarts by 60 seconds, network changes by 30 seconds, and email
changes by 10 seconds, and allows at most 12 of these operations per hour.
A network change that moves the Studio address commits only after a
confirmation request through the new address, and otherwise restores the
previous settings. The local `tilecast-admin network reset` command always
restores local access. The limits reset on
Supervisor restart. A single durable maintenance job runs at a time.

The public Server checks Studio session credentials, `system.manage`, the
Owner role for host mutations and logs, and CSRF for mutations. Integration,
OAuth, MCP, Player, and plugin credentials have no access. The Server
records audit rows without secrets. Supervisor attribution distinguishes
the authenticated Server from its asserted Studio user.

SMTP changes have a root-only recovery record, separate from the database,
that preserves the old password during the transaction. The Supervisor
recovers it before accepting requests after a crash. Logs are bounded and
redacted, but arbitrary application output can contain sensitive data;
only Owners can read them. TLS certificate checks and plaintext
authentication may be explicitly relaxed by an Owner; those options
reduce mail connection security.

## Networking (Phase 4)

| Threat                                                        | Control                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A network change locks the Owner out.                         | The Supervisor stores a root-only recovery record before it changes the host. A change that moves the Studio address waits up to 10 minutes for a confirmation through the new address, then restores the previous generation and token. Startup resumes a pending confirmation or restores an interrupted change. The loopback recovery binding is always published. `tilecast-admin network cancel` and `tilecast-admin network reset` need only the host. |
| A new Studio address disables the passkeys of the only Owner. | The Server computes the relying party of the new address. It refuses the change when the acting Owner has passkeys and no authenticator app and no recovery codes. Other passkey users require an explicit acknowledgement.                                                                                                                                                                                                                                  |
| The Server or a browser forges the confirmation.              | The Server forwards the browser `Origin` of an Owner request with a session and CSRF token. Host and forwarded headers are not used. The Supervisor commits only when the origin equals the candidate Studio origin. The confirmation proves reachability; it is not a host authorization control.                                                                                                                                                           |
| The Supervisor becomes a network scanner or an SSRF proxy.    | A route check requests only `/api/v1/system/identity` of an origin that the validated settings produce, or of a validated host address. It sends no credentials or cookies, follows no redirects, reads at most 64 KiB, times out after 10 seconds, and refuses unspecified, multicast, link-local, and metadata addresses. Loopback is reached only for checks of this host. Plans are rate limited.                                                        |
| Plain HTTP reaches the Internet.                              | Direct Server bindings accept only loopback, private, unique local, and shared addresses. Unspecified addresses are refused. Remote access is always HTTPS.                                                                                                                                                                                                                                                                                                  |
| The managed proxy issues certificates for any name.           | The Caddy configuration names one host in its route and its TLS policy. On-demand TLS is never enabled. A TLS handshake for another name fails.                                                                                                                                                                                                                                                                                                              |
| Someone reaches the Caddy admin API.                          | Caddy listens on a Unix socket in `/run/tilecast/proxy`, mode 0700, owned by root. Only the proxy container mounts it; the policy refuses it for the Server. No TCP admin address is configured or published.                                                                                                                                                                                                                                                |
| An existing web server or another project loses its ports.    | Preflight reads the listening sockets of the host and the published ports of other containers. A port in use fails the plan. Tilecast never stops, replaces, or reconfigures another service.                                                                                                                                                                                                                                                                |
| The tunnel token leaks.                                       | Studio sends it once over the session with CSRF. The Server forwards it and does not store it, log it, or put it in audit metadata. The Supervisor stores it as a root-only secret file and gives it to cloudflared only as `/run/secrets/tunnel_token` (mode 0400, uid 65532) with `--token-file`. It is not in an environment, a command line, a label, the state file, a job, a response, or browser storage. Tests check each place.                     |
| The tunnel connector reaches Tilecast data.                   | cloudflared shares only the internal `tunnel` network with the Server. It has its own egress network, no published port, no mount, no capability, and no PostgreSQL, Docker, or Supervisor socket. Its metrics listen on its own loopback.                                                                                                                                                                                                                   |
| A compromised Cloudflare account redirects the route.         | The connector token lets the Cloudflare account choose ingress rules. The account can route the hostname to any address that the connector reaches, including LAN addresses. Tilecast checks that the route answers with the installation ID before it commits, and reports the route state afterwards. Protect the Cloudflare account with multi-factor authentication. Use a dedicated tunnel for Tilecast.                                                |
| Cloudflare Access or a bot challenge blocks Players.          | The route check recognizes Access sign-in redirects, `cf-mitigated` challenges, and Cloudflare blocks, and refuses the change with a specific message.                                                                                                                                                                                                                                                                                                       |
| Discovery points Players at a wrong installation.             | The host advertises only the local Player origin and the installation ID, on one interface. Players verify the installation identity before they send a credential. Discovery is optional and Manual entry always works.                                                                                                                                                                                                                                     |

## Adoption, detach, and recovery (Phase 6)

The contracts are in [`tilecast-managed-adoption.md`](tilecast-managed-adoption.md).

| Threat                                                               | Control                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Imported Compose configuration runs with Supervisor authority.       | Discovery reads only typed Docker Engine inspection data through Moby. The Supervisor never reads, loads, or runs the administrator's `compose.yml` or `.env`. The adopted deployment is the compiled template with values from a validated `DesiredState`.                                                                                                                                                                                          |
| A foreign or modified project becomes Managed.                       | A container is Tilecast only when it runs the Tilecast Server entry point from an approved repository with a registry digest that a signed release names. Any extra service, mount, privilege, namespace, custom command, entry point, user, security option, external or published database, or second Server blocks the plan. A label alone is not evidence.                                                                                       |
| An administrator applies a plan that differs from the reviewed plan. | The plan has a fingerprint of everything it depends on. Apply builds the plan again and refuses a different fingerprint. Each risk, for example a narrower binding, a changed Studio origin, or dropped variables, needs its own acknowledgement ID.                                                                                                                                                                                                 |
| Noninteractive installation adopts a deployment silently.            | The installer stops when it finds a Container installation without a terminal and without `--adopt`. With `--adopt`, it applies only the plan it showed, with the fingerprint from that plan and the acknowledgements given on the command line.                                                                                                                                                                                                     |
| Adoption loses data.                                                 | Adoption never removes a volume. It reuses the database and data volumes, makes a verified archive of the stopped installation with its own Server image, and keeps it as evidence. A rollback recreates the source containers from their recorded configuration.                                                                                                                                                                                    |
| Adoption replaces an existing secret.                                | A secret that exists must hold the imported value. Any other value is a conflict and stops the adoption. A rollback removes only the secrets that this adoption created.                                                                                                                                                                                                                                                                             |
| Secrets leak through adoption artifacts.                             | Container environments are never encoded. Plans, discovery, job history, journal records, and command output carry variable names, never values. The rollback payload is a root-only vault file, written once before the first change and removed with the transaction.                                                                                                                                                                              |
| A crash leaves the host between two installations.                   | Each phase is recorded before its step. Until the commit decision, recovery restores the Container installation. After the decision, recovery finishes the Managed installation. Other host changes are refused while a transaction is recorded. `tilecast-admin adopt status` and `adopt recover` report and resolve it.                                                                                                                            |
| Detach exposes host credentials.                                     | Only a local administrator can detach. The export is a root-only directory, `/etc/tilecast/container`, with files written to a temporary name and renamed. A rollback of a detach removes the environment file. No Studio or Server operation returns it.                                                                                                                                                                                            |
| Someone on the network restores a chosen archive onto a fresh host.  | Restore from Studio needs the setup code. The Server verifies the code without using it and asks the Supervisor for a recovery session. The token is returned once, sent only in the `X-Tilecast-Recovery` header, stored only as a SHA-256 hash, compared in constant time, bound to the installation ID, and expires after two hours. It ends when the restore commits or when Studio leaves the restore. A new session replaces the previous one. |
| A recovery session restores onto a set-up installation.              | The Supervisor accepts a session only while the installation is a fresh Managed installation with no unresolved transaction and the Server still waits for first-run setup. The Server refuses an identity-replacing restore when the current installation has accounts.                                                                                                                                                                             |
| A restore replaces the identity of a working installation.           | Ordinary restores still refuse an identity mismatch. Only the first-run restore names the expected installation ID, from the operator's choice, and the Server checks that the archive is of that installation.                                                                                                                                                                                                                                      |
| A malicious repository serves a crafted recovery document.           | The document is bounded in size and untrusted until it parses completely: identities are UUIDs, the key is 32 bytes of hex, the archive name is valid, and the deployment passes validation. A fuzz test covers the parser. The key never appears in a listing response.                                                                                                                                                                             |
| An archive upload or a browser download carries host secrets.        | Studio cannot upload an archive and cannot download host secrets. A local archive enters the backup root through `tilecast-admin recovery import` on the host. The Studio request names an archive by its catalog ID; the Server maps it to a file name.                                                                                                                                                                                             |
| The Server uses recovery operations to cause denial of service.      | The recovery operations are on the restricted socket with cooldowns, and a restore counts against the hourly limit of interrupting operations.                                                                                                                                                                                                                                                                                                       |

## Release readiness (Phase 7)

The release contract is in
[`release-process.md`](release-process.md#tilecast-managed-packages).

| Threat                                                                   | Control                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A release ships packages with an empty or test trust anchor.             | From the `release` readiness stage, the package build stops when the production anchor is not embedded. The `trust` launch gate refuses an anchor whose topology is not the one in `deploy/managed/tuf/roles.json`.                                                                             |
| A partial or unverified release becomes the public Managed installation. | Only a launch record in `deploy/managed/readiness.json` enables the Managed bootstrap on the website. `managed_readiness.py check` passes a release only on evidence for its exact commit and artifact digests. Skipped, blocked, or stale scenario results fail their gates.                   |
| The website bootstrap installs before a release is qualified.            | `/install-managed.sh` is generated from the readiness model and refuses to install until the model is `enabled`. `/install.sh` stays the Container installer until a maintainer changes it.                                                                                                     |
| An app platform definition weakens a Container installation.             | The definitions in `deploy/catalog` pin image digests, mount no Docker socket, publish no PostgreSQL port, and use a generated or derived database password, never a shared default. A CI contract test enforces these rules and compares the Server settings with `deploy/docker/compose.yml`. |
| A visitor claims the first Owner of a catalog installation.              | The pinned 1.5.0 Server predates protected setup. Catalog readiness is blocked, the draft listeners bind only to container loopback, and no Server port is published. Before submission, qualify per-installation setup codes on the pinned release and actual platform.                        |
| The qualification harness replaces a live Container project.             | Each run uses a unique Compose project and data directory, never publishes ports, and removes only resources it created.                                                                                                                                                                        |
| The Umbrel proxy blocks or bypasses Tilecast authentication.             | The definition turns off Umbrel proxy authentication, because Players cannot send an Umbrel session. Tilecast authentication stays the only access control for Studio and Players.                                                                                                              |

## Residual risks

- Root on the host defeats every control. Managed does not protect against a
  host administrator.
- Members of `tilecast-admin` can stop Tilecast and read service logs. Add
  only Tilecast administrators to the group.
- Docker Engine vulnerabilities are outside this model. Administrators keep
  the Engine updated through the distribution.
- No production TUF root exists yet, so the compiled-in trust anchor is empty and
  a verified installation is not possible. The configuration is prepared in
  `deploy/managed/tuf`; the root key ceremony needs the maintainers. Development installations name
  images with `--allow-unverified-images`. They are reported with the
  `release-unverified` issue.
- The PostgreSQL image has no Tilecast attestation. The signed inventory pins
  its digest.
- `tilecast-admin` group members can issue a setup code and therefore claim
  an installation before its first Owner exists.
- Behind the managed proxy, a tunnel, or an external proxy, the Server sees
  the proxy as the client address. Login and pairing rate limits then count
  all remote clients together. Tilecast does not trust forwarded headers for
  client addresses.
- A plain HTTP local address carries Player traffic and, in local-only mode,
  Studio sign-in without TLS. It is limited to private addresses; a hostile
  device on the same network can still read it.
- Anyone who holds the setup code of a fresh installation can replace it
  with a restore of any archive in its backup root or off-site repository.
  The setup code already lets that person create the first Owner.
- A detached installation keeps its credentials in a root-only `.env` file,
  as a Container installation does. Host root can read it.
- A restore cannot roll back after its commit decision, because the fresh
  database is gone. The fresh installation had no accounts to lose.
- The Presentation Network key of a local archive comes from the operator.
  Without it, Players must receive stored Wi-Fi credentials again.
