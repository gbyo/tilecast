# Tilecast Managed

Tilecast Managed is a Tilecast installation that the Tilecast Supervisor owns
on one Linux host. This document is the engineering contract of the
Supervisor. The decision record is
[`adr/tilecast-managed.md`](adr/tilecast-managed.md). The threat model is
[`tilecast-managed-threat-model.md`](tilecast-managed-threat-model.md).

Status: Phase 1. The Supervisor, its state, its management protocol, and
`tilecast-admin` exist. There is no installer package, release verification,
Studio integration, or update operation yet. Do not describe Managed as an
available installation method until Phase 2 ships and qualifies.

## Components

| Component                    | Source                                    | Installed path                 |
| ---------------------------- | ----------------------------------------- | ------------------------------ |
| Supervisor                   | `apps/supervisor/cmd/tilecast-supervisor` | `/usr/bin/tilecast-supervisor` |
| Local administration command | `apps/supervisor/cmd/tilecast-admin`      | `/usr/bin/tilecast-admin`      |
| systemd units                | `apps/supervisor/packaging/systemd/`      | `/usr/lib/systemd/system/`     |

## Host paths

| Path                              | Owner and mode              | Content                              |
| --------------------------------- | --------------------------- | ------------------------------------ |
| `/etc/tilecast/`                  | root, 0755                  | Configuration.                       |
| `/etc/tilecast/secrets/`          | root, 0700                  | One file for each secret, mode 0600. |
| `/var/lib/tilecast/supervisor.db` | root, 0600                  | bbolt state file. No secrets.        |
| `/var/lib/tilecast/docker/`       | root, 0700                  | Private Docker client configuration. |
| `/run/tilecast/supervisor.sock`   | root:`tilecast-admin`, 0660 | Management socket.                   |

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

The Supervisor renders the Compose project from
`apps/supervisor/internal/deployment/managed-compose.yml`, which is compiled
into the binary, and then applies the policy in
`apps/supervisor/internal/deployment/policy.go`. The project has two services
on two networks. PostgreSQL is only on the internal `backend` network and
publishes no port.

The Server receives its secrets as files:

| Variable                                 | File                                    |
| ---------------------------------------- | --------------------------------------- |
| `TILECAST_DATABASE_URL_FILE`             | `/run/secrets/database_url`             |
| `TILECAST_PRESENTATION_NETWORK_KEY_FILE` | `/run/secrets/presentation_network_key` |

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

| Field         | Meaning                                                                               |
| ------------- | ------------------------------------------------------------------------------------- |
| `status`      | `queued`, `running`, `succeeded`, `failed`, or `interrupted`.                         |
| `phase`       | The current step, for example `render`, `apply`, or `verify`.                         |
| `resources`   | The latest Compose SDK progress for each image layer, container, network, and volume. |
| `checkpoints` | Steps that finished, written before the job continues.                                |
| `error`       | A stable `code` and a message.                                                        |
| `requester`   | The kernel-reported uid and process ID of the caller, or `supervisor`.                |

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

| Operation                                   | Request                                             | Result                                                                           |
| ------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------- |
| `GET /v1/status`                            | —                                                   | Supervisor, installation, deployment, Engine, services, running job, and issues. |
| `GET /v1/doctor`                            | —                                                   | Diagnostic checks and issues.                                                    |
| `GET /v1/issues`                            | —                                                   | Open issues.                                                                     |
| `GET /v1/jobs?limit=N`                      | `N` from 1 to 200                                   | Recent jobs, newest first.                                                       |
| `GET /v1/jobs/{id}`                         | —                                                   | One job.                                                                         |
| `POST /v1/reconcile`                        | `{}`                                                | `202` and the new job.                                                           |
| `POST /v1/services/{start,stop,restart}`    | `{"services": ["server"]}`; empty selects all       | `202` and the new job.                                                           |
| `GET /v1/logs?service=S&tail=N&follow=true` | `S` is `server` or `postgres`; `N` from 1 to 10,000 | Plain text output.                                                               |

The Supervisor refuses unknown fields, a body larger than 16 KiB, a media
type other than `application/json`, and more than 16 concurrent requests.

Authorization: the kernel peer uid must be 0, or the account must be a member
of the `tilecast-admin` group. Other callers receive `403 forbidden`.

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

## systemd

`tilecast-supervisor.socket` creates the socket. `tilecast-supervisor.service`
is `Type=notify` with `WatchdogSec=60s`. Docker is a wanted dependency, not a
required dependency. The management API remains available for diagnostics
when Docker fails to start or its socket does not exist. The Supervisor sends
`READY=1` after the API accepts requests and withholds the watchdog ping when
the state file is unusable. systemd stops restarting the service after five failures in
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

The integration test does not qualify the host installer, systemd in a real
boot, reboot recovery, or the native package. Those need disposable Linux
VMs (Phase 7).
