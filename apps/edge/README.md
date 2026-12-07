# Tilecast Edge

Tilecast Edge is the Linux player platform that replaces the Electron Linux
Player. Its main processes are:

- `tilecastd` is the unprivileged Linux composition root. It constructs the
  shared Player services and connects credentials, renderer hosting, machine
  integration, and lifecycle to Player Core.
- `tilecast-renderer-wpe` is the display engine: a small WPE WebKit host for
  the shared Tilecast Player Runtime (`packages/player-runtime`, the same
  runtime the Electron player hosts). It shows what `tilecastd` sends and
  reports what happened. See [`renderer-wpe/README.md`](renderer-wpe/README.md)
  and [`docs/player-runtime.md`](../../docs/player-runtime.md).
- `tilecast-web-renderer-wpe` is the isolated remote-web helper for
  Websites, YouTube and remote web Widgets. It runs as the separate
  `tilecast-web` account with no Tilecast credential or state access and
  sends only bounded frame/protocol data to the trusted renderer. See
  [`docs/tilecast-edge-remote-web-threat-review.md`](../../docs/tilecast-edge-remote-web-threat-review.md).
- `tilecast-session-bridge` is a small optional user-session process that
  holds the `session_bridge` IPC role so the daemon can observe session
  presence. The Noise Meter capture path is retired and no audio
  capabilities are reported. See
  [`docs/tilecast-edge.md`](../../docs/tilecast-edge.md) §4.4 and
  [`session-bridge/`](session-bridge/).
- `tilecast-wayland-connector` is the separate user-session component for
  the experimental Wayland desktop profile. It hands off the selected
  compositor connection without access to the daemon credential socket.
  See [desktop profile](../../docs/tilecast-edge-desktop.md) and
  [release gates](../../docs/tilecast-edge-desktop-release-checklist.md).

Two root programs install and change releases. Neither is a long-running
service, and neither can read the device credential:

- `tilecast-edge-migrate` installs the first release and runs the one-way
  migration from the Electron player. An operator starts it.
- `tilecast-edge-update` stages, activates, confirms and rolls back signed
  updates. Its socket starts it for `tilecastd`'s requests, and the
  update guard units run the previous release's copy of it. See
  [`docs/tilecast-edge-update-threat-review.md`](../../docs/tilecast-edge-update-threat-review.md).

The Tilecast Server is the only authority. `tilecastd` reconciles directly
from it and keeps playing from local state when it is unreachable.

Edge ships through the coordinated release process. The production reference
profile and hardware evidence are in [`docs/tilecast-edge-qualification.md`](../../docs/tilecast-edge-qualification.md).
The test status of each feature is in [`docs/tilecast-edge-readiness.md`](../../docs/tilecast-edge-readiness.md).

The design is [`docs/tilecast-edge.md`](../../docs/tilecast-edge.md). The
current state and the next work are in
[`docs/tilecast-edge-next.md`](../../docs/tilecast-edge-next.md). Review rules
for this directory are in [`AGENTS.md`](AGENTS.md).

## Crates

| Crate                   | Responsibility                                                                                                                                                          |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edge-protocol`         | Edge IPC v1 messages and session identity; reexports generic player-types values. No I/O.                                                                               |
| `edge-state`            | Edge-only update, network recovery, and legacy repositories over the shared player-state database.                                                                      |
| `edge-platform`         | Paths, systemd notify and watchdog, disk probes, capability providers, display control (kernel CEC and DDC/CI; `display/kernel.rs` is the one audited `unsafe` module). |
| `edge-cas`              | Linux space providers and compatibility exports for the shared player-cas store.                                                                                        |
| `edge-ipc`              | The versioned Unix socket server and client (length-prefixed frames, handshake, peer UID policy).                                                                       |
| `edge-server`           | Linux credential/pairing file stores, one-time legacy import, and shared client adapters.                                                                               |
| `edge-release`          | Signed releases: the update envelope, the release manifest, the verified archive reader, and the one installer (stage, verify, activate) for migration and updates.     |
| `tilecastd`             | Linux composition, lifecycle, IPC, Runtime projection, renderer adapter, hardware providers, and `import-legacy`.                                                       |
| `tilecastctl`           | The operator command line over IPC.                                                                                                                                     |
| `tilecast-edge-migrate` | The root installer and the one-way migration from the Electron player.                                                                                                  |
| `tilecast-edge-update`  | The root update helper: five fixed operations on its socket, the root transaction record, and the guard.                                                                |
| `tilecast-airplay`      | The unprivileged AirPlay supervisor: one control connection from `tilecastd`, the release's `uxplay` with a fixed argument vector (`docs/tilecast-edge-airplay.md`).    |

### Dependency direction

Shared types and durable state live in root `crates/player-types` and
`crates/player-state`. Verified storage lives in `crates/player-cas`. Shared
crates never depend on Edge. `player-state` owns the unchanged
embedded migrations and Core-owned repositories. `edge-state::platform` owns
historical Edge repositories; its temporary `repo` exports preserve Edge callers.
`edge-protocol` depends on shared types. `player-client` owns portable transport.
`player-core` combines shared state, CAS, and client services. Core owns pairing,
server reconciliation, manifest preparation, offline activation, native selection,
commands, Activity delivery, telemetry policy, and renderer recovery.
Edge supplies Runtime projection and signal adapters, private stores, fixed
platform command handlers, and its migration hold.

```text
player-types
├── player-state
├── player-cas        (types, state)
├── player-client     (types)
└── player-core       (types, state, CAS, client)
         ▲
         │ native semantic services
     tilecastd
         ├── Edge IPC, renderer, media, and Runtime projection
         ├── Linux stores, measurements, and hardware providers
         └── Edge update and lifecycle integrations

Edge privileged helpers -> edge-protocol, edge-platform, edge-release
Shared Player crates -X-> Edge crates
```

Rules that follow from the direction:

- Only the native host holds the device credential. Edge owns its file store,
  `player-client` owns the validated value, and only an
  `AuthenticatedServer` (obtained after the installation identity check) can
  send it.
- The root programs do not depend on `edge-server`, `edge-cas` or
  `edge-state`. The update helper reads a content-store object only through
  a path that it makes from the digest, and copies it before it verifies it.
  They do not depend on shared state, CAS, the client, or Core either.
- Core's origin source and Edge legacy local files are `BlobSource`
  implementations. The content store verifies every byte from either. A new
  source is a new `BlobSource`, never a second write path.

## Build and test

Toolchain: Rust 1.98 (the root `rust-toolchain.toml`). The virtual Cargo
workspace, lockfile, formatter settings, dependencies, and lint policy live at
the repository root. `release/VERSION` owns the Edge product version.
The build-time `TILECAST_EDGE_VERSION` override is for update qualification.

Release tooling locates the state schema through the state crate's Cargo
manifest. The Rust SBOM uses compiler artifacts from the four shipped binary
builds and checks them against root locked metadata. It includes build-time
packages but excludes test-only and unrelated-product packages. A cached build
still emits the required artifacts. An incomplete build fails SBOM generation.

From the repository root:

```sh
make edge-check
make edge-test
```

The Edge commands explicitly select Edge packages. Root default members
also select Edge today. `--workspace` includes future native products;
it does not use `default-members` as a filter. The root build directory
is `target/`. `CARGO_TARGET_DIR` overrides it in CI.

Linux is the target platform. From `apps/edge`, run the same checks in the
development image. It uses Debian Sid for WPE WebKit and Node 22 from the
official Node image for Runtime builds.

```sh
docker build -t tilecast-wpe-dev -f renderer-wpe/ci/Dockerfile renderer-wpe/ci
docker build -t tilecast-edge-dev -f renderer-wpe/ci/Dockerfile.edge renderer-wpe/ci
docker run --rm -v "$PWD/../..:/src" -v tilecast-edge-target:/target tilecast-edge-dev /src/apps/edge/ci/test-linux.sh
```

End-to-end checks:

- `renderer-wpe/ci/run-e2e.sh` builds the daemon and the WPE renderer and runs
  the headless scenarios (status surface, daemon restart, renderer crash,
  image, H.264 video, transitions, render-tree widget, layout).
- `ci/e2e_server.py` runs a real Tilecast Server against PostgreSQL, pairs a
  screen through the HTTP API, then runs `tilecastd import-legacy`, the
  identity gate, the ordinary heartbeat and revocation with the real binaries.
  Run it from the repository root: `apps/edge/ci/e2e_server.py`. WPE content
  activation is exercised only when `--renderer`, `--runtime-dir`, and
  `--gst-plugin-dir` are supplied together.
- `ci/run-e2e-server.sh` runs the same script with a real WPE renderer in the
  `tilecast-edge-e2e` image (`ci/Dockerfile.e2e`: Go, PostgreSQL and FFmpeg
  added to `tilecast-edge-dev`). It adds the content phase: an uploaded image
  and video in a playlist, a Clock layout (time-bound widgets tick in place),
  a QR Code layout, and offline restart from the cache.

- `ci/run-migrate-e2e.sh` runs the migrator and the update helper under real
  systemd in the `tilecast-edge-migrate-e2e` image (`ci/Dockerfile.migrate`),
  with a real server. After the M7 phases (install, import failure, crash,
  power loss during settlement, acceptance), `ci/update_e2e.py` runs the M10
  updates: A, a resumed download and a confirmed update from 0.1.0 to 0.2.0;
  B, a power loss while 0.3.0 is provisional, rolled back at boot by 0.2.0's
  helper; C, a broken 0.4.0 that the guard rolls back and never activates
  again.

M9 hardware checks:

- `ci/run-kernel-cec.sh` (Linux host with sudo) loads the `vivid` driver,
  runs `cec-follower` as the TV and drives the player adapter through the
  kernel CEC UAPI, with `cec-ctl` as the reference.
- `cargo test -p tilecastd --test presentation_network` runs the Presentation
  Network client against the real `tilecast-networkd` script with a fake
  `nmcli` (needs `python3`).
- `session-bridge` builds with CMake (`gio`, `json-glib`, `gstreamer-1.0`,
  `wireplumber-0.5`); `ctest` checks its frames against the IPC fixtures.

Every test daemon uses empty `dev.hardware_dev_dir` and
`dev.hardware_sys_dir` roots, so no test reaches a real display.

`tilecastd/tests/playback.rs` (Linux) runs a real daemon against a fake
server and a scripted renderer for the manifest races: supersession, stale
evidence, restarts during a trial, failed and corrupt downloads, and typed
incompatibility.

The repository `Makefile` has `edge-check`, `edge-test`, `edge-linux` and
`edge-e2e` targets.

## Packaging

[`packaging/`](packaging/) has the systemd units, the user units of the
session bridge, the `sysusers.d`, `tmpfiles.d`, `modules-load.d` and udev
files, and the installation and migration procedure.
