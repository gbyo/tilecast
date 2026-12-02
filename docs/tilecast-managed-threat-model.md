# Tilecast Managed threat model

This document is the threat model of the Tilecast Supervisor. It applies to
Phases 1 and 2 and states the controls that later phases must keep. The decision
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
5. **Release publisher to Supervisor.** TUF metadata signed with offline
   hardware keys authenticates the release inventory and its freshness.
   Sigstore build provenance authenticates the Server image publisher. See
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
| An attacker publishes a release, moves a tag, or replaces a GitHub asset.                    | Only targets signed by the targets role are installable. The targets keys are hardware keys held by release maintainers. A registry tag or alias never selects a release.                                                                                                                                                                                                                                 |
| A Server image is built outside the release workflow.                                        | The Sigstore certificate must name `server-release.yml` on `main`, called by `release.yml`, in `gbyo/tilecast`, with SLSA provenance for the exact digest and a transparency log entry. Development images do not match.                                                                                                                                                                                  |
| A key is lost or compromised.                                                                | TUF root rotation with a threshold of the old and the new root. Clients follow the chain. A compromised online key can withhold newer metadata until the root revokes it. It cannot add or change a release, because the targets role signs those offline.                                                                                                                                                |
| The download host serves a modified installer.                                               | Out of scope for the script itself: a modified script can do anything as root. Each release publishes the stamped installer with a Sigstore attestation for download-and-inspect installations. The script pins the package digest, and the Supervisor verifies the release independently.                                                                                                                |
| Package removal destroys data.                                                               | The maintainer scripts never delete `/etc/tilecast`, `supervisor.db`, or a Docker volume, also on purge. The package test checks removal, purge, and reinstallation.                                                                                                                                                                                                                                      |
| The installer damages a host.                                                                | It never replaces or reconfigures a working Docker, never adds an account to `docker`, never changes firewall rules or interfaces, and stops when a Tilecast Container project or volume exists.                                                                                                                                                                                                          |
| The Supervisor process is used to escape further.                                            | The unit sets an empty capability bounding set, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`, address-family and system-call filters, and `MemoryDenyWriteExecute`. `systemd-analyze security` reports an exposure of 1.6. These settings do not limit Docker requests.                                                                                       |

## A compromised Tilecast Server

A compromised Server can read its own secrets, database, and media.
It holds its restricted Supervisor credential. It can read status, issues,
resources, bounded logs, and job history, and request repair, restart, or
mail relay changes. It can impersonate a Studio actor to the Supervisor.
The Supervisor never trusts that actor for host authorization. Each request
passes independent validation and policy. It cannot:

- name an image, a digest, a repository, or a registry;
- change network settings, install an update, start a host backup, stop the
  installation, issue a setup code, or rotate its credential;
- supply Compose content, a host path, a command, a unit, or a proxy
  configuration fragment;
- read a secret through the protocol;
- disable verification, downgrade below the TUF rollback floor, or remove
  volumes.

It can cause denial of service, for example by repeated restarts. The
restricted socket limits concurrency to four requests, separates accepted
repairs by 30 seconds, restarts by 60 seconds, and email changes by 10 seconds,
and allows at most 12 of these operations per hour. The limits reset on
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

## Residual risks

- Root on the host defeats every control. Managed does not protect against a
  host administrator.
- Members of `tilecast-admin` can stop Tilecast and read service logs. Add
  only Tilecast administrators to the group.
- Docker Engine vulnerabilities are outside this model. Administrators keep
  the Engine updated through the distribution.
- No TUF repository exists yet, so the compiled-in trust anchor is empty and
  a verified installation is not possible. Development installations name
  images with `--allow-unverified-images`. They are reported with the
  `release-unverified` issue.
- The PostgreSQL image has no Tilecast attestation. The signed inventory pins
  its digest.
- `tilecast-admin` group members can issue a setup code and therefore claim
  an installation before its first Owner exists.
