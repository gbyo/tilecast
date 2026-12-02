# Tilecast Managed threat model

This document is the threat model of the Tilecast Supervisor. It applies to
Phase 1 and states the controls that later phases must keep. The decision
record is [`adr/tilecast-managed.md`](adr/tilecast-managed.md).

## Assets

| Asset                | Location                                                               | Impact of loss                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Docker Engine access | `/var/run/docker.sock`                                                 | Root on the host. Any principal that controls the Supervisor's Docker requests controls the host.                                |
| Deployment secrets   | `/etc/tilecast/secrets`                                                | Database password: full read and write access to Tilecast data. Presentation Network key: decryption of saved Wi-Fi credentials. |
| Supervisor state     | `/var/lib/tilecast/supervisor.db`                                      | Desired deployment and job history. It contains no secret. Tampering can request a different pinned image within the policy.     |
| Tilecast data        | Docker volumes `<project>_postgres_data` and `<project>_tilecast_data` | Content, accounts, device credential hashes, TOTP secrets.                                                                       |
| Management socket    | `/run/tilecast/supervisor.sock`                                        | Start, stop, restart, reconcile, logs, and status.                                                                               |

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
   their own secrets as files. They have no Docker socket and no Supervisor
   socket in Phase 1.
4. **Server to Supervisor (Phase 3).** Studio requests reach the Supervisor
   through the Server on a separate socket with a per-installation credential
   and a smaller operation set.
5. **Release publisher to Supervisor (Phase 2).** TUF metadata and Sigstore
   attestations authenticate the images and packages that the Supervisor
   installs.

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
| The Supervisor process is used to escape further.                                            | The unit sets an empty capability bounding set, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`, address-family and system-call filters, and `MemoryDenyWriteExecute`. `systemd-analyze security` reports an exposure of 1.6. These settings do not limit Docker requests.                                                                                       |

## A compromised Tilecast Server

Phase 1 gives the Server no path to the Supervisor. A compromised Server can
read its own secrets, its database, and its media. It cannot reach the Docker
socket, the secret directory, or the Supervisor socket.

From Phase 3, a compromised Server holds the Server-to-Supervisor
credential. It can then request only the operations of that socket: read
status and issues, start the documented update and backup jobs, and propose
network settings. Each request passes the same validation and policy as a
local request. It cannot:

- name an image, a digest, a repository, or a registry. Updates select a
  release from verified TUF metadata;
- supply Compose content, a host path, a command, a unit, or a proxy
  configuration fragment;
- read a secret through the protocol;
- disable verification, downgrade below the TUF rollback floor, or remove
  volumes.

It can cause denial of service, for example by repeated restarts. The Phase 3
socket must rate-limit these operations. Every job records its requester.

## Residual risks

- Root on the host defeats every control. Managed does not protect against a
  host administrator.
- Members of `tilecast-admin` can stop Tilecast and read service logs. Add
  only Tilecast administrators to the group.
- Docker Engine vulnerabilities are outside this model. Administrators keep
  the Engine updated through the distribution.
- Phase 1 has no release verification. `tilecast-supervisor init` trusts the
  digests on its command line. It is not an installation path until Phase 2.
