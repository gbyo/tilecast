# Tilecast Edge

## Edge 1: the Linux player architecture

**Status:** Accepted architecture for Edge 1
**Product:** Tilecast
**Subsystem:** Tilecast Edge (Linux player)
**Date:** 2026-09-23
**Audience:** maintainers and contributors who work on `apps/edge`, the Linux packaging, and the server player API that Edge uses.

> Fabric development is paused until the Edge 1 and WPE work in this document is complete (see [`tilecast-edge-future.md`](tilecast-edge-future.md)).

> This document is the Edge 1 design. It is prescriptive. The implementation state and the verification ledger are in [`tilecast-edge-next.md`](tilecast-edge-next.md). Work that is not part of Edge 1 is recorded in [`tilecast-edge-future.md`](tilecast-edge-future.md) and is not a requirement here.

> [`player-core.md`](player-core.md) defines the accepted extraction of shared
> native Player behavior. `tilecastd` remains the Linux process authority and
> becomes the composition root for that behavior. The extraction preserves
> the process, privilege, persistence, IPC, media, and update guarantees here.
> The shared crates now implement native coordination. Presentation execution remains in
> Player Runtime; pure presentation decisions belong in Presentation Model.

---

## 1. Decision

Tilecast Edge 1 is a reliable Linux signage player. It replaces the Electron Linux Player with two processes:

- `tilecastd`, an unprivileged Rust daemon that composes Player Core with Linux services and the Edge renderer adapter;
- `tilecast-renderer-wpe`, a small C/GLib host for WPE WebKit. It hosts the shared Tilecast Player Runtime, which draws what `tilecastd` sends and reports what happened on screen.

```text
Tilecast Server
      │
 HTTPS / WebSocket
      │
  tilecastd
      │
 Player Core
      │
 ┌────┴────┐
SQLite    CAS
      │
 local IPC
      │
WPE WebKit
      │
   Display
```

The core decisions are:

1. **The Tilecast Server is the only authority.** `tilecastd` reconciles authoritative state directly from the server over the ordinary player API. No other process, screen or device is a source of server state.
2. **A player works alone during an outage.** When the server or WAN is unavailable, the player keeps playing already-reconciled local state from SQLite and verified content from the content-addressed store (CAS). It does not need another screen to receive or relay anything.
3. **One identity model.** Edge uses the normal Tilecast device credential (`tc_device_<public-id>.<secret>`), the normal installation identity check, and the normal pairing flow. There is no second identity hierarchy, node certificate or Edge-specific signing authority.
4. **WPE WebKit is the only Linux renderer.** The renderer uses WPE WebKit 2.54 or later through the WPEPlatform API. There is no Electron renderer, no Electron fallback and no dual runtime.
5. **Electron is legacy only.** An existing Electron installation moves to Edge through a one-time, verified migration (§14). `apps/player-linux` stays in the repository as the legacy-state source and the rollback target until the migration period ends. It hosts the same shared Player Runtime as Edge, so a rollback shows the same presentation.
6. **SQLite for metadata, files for bytes.** Durable metadata is in one SQLite database. Media and other immutable bytes are files in a SHA-256 content-addressed store.
7. **Health comes from evidence.** The daemon judges renderer health from meaningful playback evidence, never from process or socket liveness.

## 2. Goals

Edge 1 is complete when a Linux screen:

- plays the same content as the Electron player, from the same server, with the same Studio experience;
- starts from cached state and keeps playing through a server or WAN outage;
- survives a renderer crash, a daemon restart, a power loss and an unclean shutdown without operator action;
- verifies every downloaded byte before use and never shows a partial or corrupt file;
- keeps the device credential inside `tilecastd` and never exposes it to the renderer, logs or IPC clients;
- migrates from Electron once, with a working rollback before the migration is accepted;
- reports true capabilities (display backend, media support, host time synchronization) instead of a generic platform name;
- installs and updates without leaving a machine that cannot play.

## 3. Not in Edge 1

These are deliberately outside Edge 1. They must not become requirements of Edge 1 work, and Edge 1 code must not carry runtime support for them:

- peer-to-peer content delivery, peer CDN, peer blob servers and peer ranking;
- a mesh or pub/sub fabric (Zenoh or any other), peer presence or peer discovery;
- relaying server state between screens, signed change feeds, signed node statements and peer catch-up;
- node certificates, an installation Edge CA, node-to-node mTLS, peer revocation and distributed signing or recovery machinery;
- soft coordinator roles, failover, local server-on-player operation;
- the Context Engine and CEL rules evaluated on the player;
- PTP and distributed clock work beyond the server offset (§13);
- an Edge-specific Studio fleet view or Edge-specific server endpoints;
- replacing PostgreSQL, replicating the server database, or any consensus protocol;
- arbitrary remote shell, scripts or device access;
- a dedicated Tilecast operating-system image.

[`tilecast-edge-future.md`](tilecast-edge-future.md) records which of these may return in Edge 1.5 or Edge 2, and under which conditions.

An AirPlay receiver was outside Edge 1 until 2026-11-13. The amendment [`tilecast-edge-airplay.md`](tilecast-edge-airplay.md) adds a single-screen receiver in a separate unprivileged process (§4.5). Group AirPlay stays outside Edge.

## 4. Processes and privilege

### 4.1 `tilecastd`

`tilecastd` is the durable player process. It runs as the fixed unprivileged `tilecast` account under the system unit `tilecast-edge.service`. It never runs as root and starts no other processes. The AirPlay supervisor (§4.5) is the only Edge process that starts a program.

It owns:

- the server URL, installation identity, pairing and the device credential;
- the REST and WebSocket connections to the server;
- manifests, player configuration, commands and local scheduling;
- the content store and all downloads;
- SQLite state and crash recovery;
- the renderer relationship: what to show, whether it is shown, and recovery;
- capability probing;
- update jobs: verifying, downloading and asking the update helper (§15) to stage, activate and confirm;
- the bounded telemetry and Activity outbox;
- local administration over IPC (`tilecastctl`).

The fixed `tilecast` account is used because an existing Electron kiosk already runs as it, and because DRM, input and audio device access on signage machines is granted to that account. The security boundary between the daemon and the renderer is not a second account. It is the versioned Unix socket, its file mode, the `SO_PEERCRED` UID check, and systemd filesystem namespacing of the renderer unit.

### 4.2 Renderer

`tilecast-renderer-wpe` runs in its own unit, `tilecast-renderer.service`, as the same account with a narrower sandbox. It is disposable: systemd restarts it, and `tilecastd` restores the current presentation when it reconnects.

M11 added the isolated remote web helper, `tilecast-web-renderer-wpe` in `tilecast-web-renderer.service`, for Websites, YouTube and web Widgets. It runs remote pages as the dedicated `tilecast-web` account with no Tilecast credential, state or content socket; only the trusted renderer joins the `tilecast-web` group to reach its control and frame sockets. The boundary is binding in [`tilecast-edge-remote-web-threat-review.md`](tilecast-edge-remote-web-threat-review.md).

It receives a complete, validated, prepared presentation and returns evidence. It does not receive the device credential, the state database, the identity directory, arbitrary host paths, server API access, or any way to run a program. It cannot see the legacy home directory.

### 4.3 Privileged helpers

Edge 1 adds no general root daemon. Operations that need root keep the existing narrow-helper model: the Presentation Network helper (`tilecast-networkd`) stays a root-owned process with a fixed NetworkManager allowlist, and `tilecastd` talks to it over a Unix socket. Edge uses the helper without changes and adds no privileged network code.

Display control and input use udev rules and group membership, not root. The udev rule gives HDMI-CEC adapters and the I2C buses of display adapters to the `tilecast-display` group. Only `tilecast-edge.service` joins that group (`SupplementaryGroups=`), and `DevicePolicy=closed` with `DeviceAllow=char-cec rw` and `DeviceAllow=char-i2c rw` limits the daemon to those device classes. The `tilecast` account is not a member, so the renderer and the session bridge do not get the group.

A new root operation needs a written threat-boundary review before it is added.

The AirPlay amendment ([`tilecast-edge-airplay.md`](tilecast-edge-airplay.md)) adds no root operation. It adds an unprivileged, socket-activated receiver unit with its own review, [`tilecast-edge-airplay-threat-review.md`](tilecast-edge-airplay-threat-review.md) (§4.5).

M10 adds one root helper, `tilecast-edge-update`, with a written review in [`tilecast-edge-update-threat-review.md`](tilecast-edge-update-threat-review.md). It has five fixed operations (`stage`, `activate`, `confirm`, `rollback`, `status`) on a socket that only `tilecast-edge.service` may use, no network, no device credential, and no path, unit or command input. §15 describes it.

### 4.4 Session bridge (amendment, M9)

This amendment adds a third Edge process. It runs in the `tilecast` account's user session (a system service has no user session of its own) and holds the `session_bridge` IPC role while Edge runs, so the daemon can tell a live user session from a missing one.

```text
         Tilecast Server
               |
           tilecastd                 (authority: credential, state, policy)
          /          \
  renderer-wpe    tilecast-session-bridge   (optional, unprivileged)
       |                  |
  WPE WebKit        user session holder
```

`tilecastd` stays the only authority. The bridge is an optional integration process, not a second authority:

- it receives no device credential and has no server connection;
- it owns no durable Tilecast state, no playback policy and no scheduling;
- it takes no host operation at all: it says hello, stays connected while Edge runs, and says goodbye on exit. `tilecastd` sends it no events; anything arriving the other way is logged and ignored.

`tilecast-session-bridge` is a small C11 program (GIO, json-glib). It runs as the systemd user unit `tilecast-session-bridge.service` in the `tilecast` account's session, with `ConditionUser=tilecast`. A user path unit starts it while `/run/tilecast-edge/edge.sock` exists, and the bridge exits when the socket is gone for 30 s, so it runs only while Edge runs. The migrator turns lingering on for the account, so the session exists at boot.

The bridge:

- connects to `tilecastd` with the IPC role `session_bridge`, which only the daemon's own UID may take;
- runs with no capabilities, `NoNewPrivileges=yes` and seccomp filters (`RestrictAddressFamilies=AF_UNIX`, `SystemCallFilter=@system-service`, `MemoryDenyWriteExecute=yes`, `RestrictNamespaces=yes`, `LockPersonality=yes`). A systemd user unit cannot have more: options that shrink the capability bounding set (`CapabilityBoundingSet=`, `PrivateDevices=`, `ProtectKernelModules=`, `ProtectKernelLogs=`, `ProtectClock=`) fail every start with `218/CAPABILITIES`, and the filesystem options need a private user namespace, inside which `connect()` to the daemon's socket fails with `EACCES` on Ubuntu 24.04. The bridge has no filesystem confinement beyond the `tilecast` account's own permissions, the same account the renderer uses; [`tilecast-edge-future.md`](tilecast-edge-future.md) records Landlock self-restriction as the follow-up.

The Noise Meter plugin is retired and its native capture path is removed: no microphone opens, no audio level crosses Edge IPC, and the daemon reports no audio capabilities. Legacy `noiseMeter` heartbeat fields are accepted and ignored by the server.

The bridge is optional. A missing user session or bridge never stops playback and never fails a migration. The installer checks only that the units are installed and enabled.

### 4.5 AirPlay supervisor (amendment, 2026-11-13)

The AirPlay amendment ([`tilecast-edge-airplay.md`](tilecast-edge-airplay.md)) adds a fourth Edge process, `tilecast-airplay`. It runs the single-screen AirPlay receiver.

- It runs as the system account `tilecast-airplay` in `tilecast-airplay.service`. The account is in no other group.
- `tilecast-airplay.socket` starts it when `tilecastd` connects to `/run/tilecast-airplay/control.sock`. It serves only the `tilecast` account in `tilecast-edge.service`, with the same peer check as the update helper.
- It is the only Edge process that starts a program. It starts only the release's `bin/uxplay`, with a fixed argument vector and no shell.
- It receives no device credential and no Presentation Network secret. It owns no durable state and has no server connection.
- UxPlay never draws to the display. It forwards the stream over loopback RTP, and the renderer shows it.

The threat-boundary review is [`tilecast-edge-airplay-threat-review.md`](tilecast-edge-airplay-threat-review.md).

## 5. Filesystem layout

```text
/etc/tilecast-edge/edge.toml          optional, root-owned operator configuration
/var/lib/tilecast-edge/               StateDirectory, 0700 tilecast
    state.db                          SQLite metadata
    identity/                         0700: device-credential (0600)
    cas/sha256/<ab>/<64 hex>          verified immutable objects
    partial/<64 hex>.part             resumable downloads (update archives too)
    diagnostics/                      bounded local diagnostics
/run/tilecast-edge/                   RuntimeDirectory, 0750
    edge.sock                         IPC socket, 0660 tilecast:tilecast
/var/lib/tilecast-edge-update/        the update helper's state, 0700 root
    transaction.json                  open update transaction, 0600
    previous.json                     last finished transaction, 0600
    work/                             private archive copy while staging
/run/tilecast-edge-update/
    update.sock                       update helper socket, 0660 root:tilecast
/opt/tilecast-edge/<version>/         installed release, root-owned, immutable
/opt/tilecast-edge/current            symbolic link to the active release
```

Rules:

- CAS and partial paths derive only from a validated lowercase SHA-256 digest. No filename, URL, MIME type or server string becomes part of a path.
- `cas/` and `partial/` are on the state directory's filesystem, so promotion is an atomic `rename(2)` followed by a directory `fsync`.
- The device credential is a file, never a database value.
- The state database is never served to any client.
- The renderer unit cannot read `identity/`, `state.db` or `partial/`, and cannot reach the update helper's socket.
- An update archive is a content-store object like any other; there is no separate download directory.

## 6. Local state

### 6.1 Database

One SQLite database holds every piece of metadata that must survive a restart. Connection settings are fixed: WAL journal, `synchronous = FULL`, foreign keys on, and a busy timeout. `synchronous = FULL` is not relaxed to gain speed; hot paths are optimized individually.

Migrations are compiled into the binary and applied in order, each in its own `BEGIN IMMEDIATE` transaction. A database with a newer schema than the build knows is refused, not rewritten. A shipped migration is never edited.

Nothing deletes or recreates the database automatically. Any open, migration or integrity failure puts the daemon in **recovery mode** (§11.4). Starting empty would silently lose the server binding and could strand a paired screen.

The schema stores no secrets and no media bytes. Every table that can grow names its bound, and its repository enforces the bound.

### 6.2 Write amplification

Reads never cause one write each. CAS access times are batched in memory and flushed once a minute. Status and capability snapshots replace the current row; they are never an unbounded history.

### 6.3 Unclean shutdown

The daemon records a running marker at start and clears it on clean shutdown. A start that finds the marker set runs an integrity check and marks every CAS object as suspect. A suspect object is re-hashed before its next use.

### 6.4 Playlist resume

An ordinary playlist restarts at its last reliably presented item after a daemon restart, reboot, or power cut. The daemon writes one checkpoint row on accepted item evidence: the server binding, manifest version and digest, playlist, item, and presentation time. Only a new triple writes; duplicate evidence costs no transaction.

At cold start the first ordinary playlist projection rotates to the checkpointed item when the binding, manifest, playlist, and 24-hour freshness all still match, and when `resumeAfterRestart` is not false (the server default is true). The rotation reorders the projected items in memory; it never rewrites the server manifest. The applied rotation sticks for the session, so repeated projections keep one stable activation key. A proven plugin-only revision retains that rotation. Synchronized groups, takeovers, layouts, and presentation changes start from the head. Anything invalid falls back to the ordinary order.

## 7. Local IPC

The IPC contract is `edge_protocol::ipc`, protocol version 1. It is renderer-neutral.

- **Transport:** an `AF_UNIX` stream socket at `/run/tilecast-edge/edge.sock`, mode `0660`. The daemon checks the client UID with `SO_PEERCRED` against its allowlist.
- **Framing:** a big-endian `u32` length, then one UTF-8 JSON object. A length of zero or more than 4 MiB closes the connection.
- **Handshake:** the client sends `hello` with a role and a version range. The daemon picks the highest common version or rejects. Roles are `renderer`, `tilecastctl` and `session_bridge` (§4.4); administrative methods also need the daemon's own UID or root, and only the daemon's UID may take `session_bridge`.
- **Messages:** requests and responses (client to daemon only), events in either direction with a per-direction sequence, and `goodbye`.
- **Strictness:** every frame rejects unknown members; every string and list has an explicit bound.
- **Reconnect:** the daemon is the source of truth. On connect it sends `renderer.configure`. After `renderer.ready` it sends the current activation, with its original identifier, only when both packaged and connected profiles cover its requirements. The optional `support` report carries live Runtime presentation schemas, declarative capabilities, and discovered Widget versions. WPE forwards these separately from its host features. Missing live support is empty.

What never crosses the socket: the device credential, Presentation Network secrets, raw server responses, arbitrary filesystem paths from a client, executables, shell fragments and media bytes.

Golden fixtures for every frame type are in `packages/edge-protocol/fixtures/ipc`. The Rust and C sides test against them.

## 8. Server relationship

### 8.1 Authority

The server owns organization data, screens, pairing and credentials, content, playlists, layouts, schedules, takeovers, configuration policy, update authorization, Activity and incidents. Edge 1 moves none of this to the player.

`tilecastd` is the only process on the machine that talks to the server as the player.

### 8.2 Identity and credential

Edge keeps every existing player invariant:

1. The server address is normalized with the player URL policy: HTTP and HTTPS only; public hosts need HTTPS; HTTP is allowed only for private IPv4, link-local, localhost and `.local`; HTTPS is never downgraded; explicit ports are kept.
2. Before the stored credential is sent, `GET /api/v1/system/identity` must report the installation ID the player is bound to. In code this is a type: only `ServerClient::verify_installation` produces an `AuthenticatedServer`, and only an `AuthenticatedServer` can send the credential.
3. A mismatch stops the server link. The credential is never sent to the other server. An explicit reset is required.
4. The credential is deleted only when the server answers `device_credential_invalid` or `device_credential_revoked`. Network errors, 5xx answers and `screen_disabled` retry with backoff.
5. Redirects are never followed with the credential attached.
6. The credential is stored as `identity/device-credential`, mode 0600, and its `Debug` form is redacted.

### 8.3 Contact and reconciliation

`tilecastd` uses the ordinary player API: pairing, `POST /player/heartbeat`, the player WebSocket, the manifest, configuration and command endpoints, and authenticated asset downloads. The server computes screen status from this contact exactly as for every other player. Edge 1 adds no Edge-specific server endpoint.

The WebSocket is a wake-up path. Periodic reconciliation always runs as well, so a lost push never leaves a screen stale. Push events cause a reconciliation; they never replace one.

### 8.4 Offline behavior

Readiness, the renderer and playback never wait for the server. At start the daemon activates what it already has:

- the last accepted, fully prepared manifest and configuration from SQLite;
- the content it references, verified and pinned in the CAS;
- the local schedule, evaluated with the last server clock offset (§13).

A failed reconciliation or preparation never replaces the last good state. A new manifest becomes active only after every object it needs is verified and pinned.

### 8.5 Installation mismatch and unpair

When the server's installation ID stops matching the binding, the daemon stops server content and records the evidence: the server URL, both installation IDs, the detection time, the last successful contact, and where the quarantined caches went. The record is written before any cache moves. It names the planned moves and stays incomplete until every move is done. The content store and partial downloads move aside (never deleted), fresh owner-only directories take their place, and the content store forgets its object, partial, and pin rows, because those rows describe files that moved. The screen shows a mismatch surface instead of server content. A restart or the next mismatched pass finishes an incomplete record, and a move that already happened is not repeated. Only a mismatch quarantines; unreachable servers, generic errors, and rejected credentials never do. The record clears on a re-pair, an unpair, or a recovered server. A recovered server clears it on its first verified heartbeat. Studio truthfully shows the screen disconnected; the evidence lives on the device (`tilecastctl status`).

`tilecastctl unpair` forgets the server relationship: the binding, device credential, pairing files, queued results, and staged configuration. It is idempotent, so a failed run converges on retry: a retry runs the whole cleanup again, including the pairing files, even when the binding and credential are already gone. The database steps run in one transaction. The screen returns to setup so it can pair again. Discovery keeps no preference to clear: every `discovery.list` is a fresh browse.

## 9. Content store

### 9.1 Identity and invariants

An object's identity is the SHA-256 of its bytes. These invariants do not change without an update to this document:

1. **Only verified bytes are promoted.** An object is promoted only after its full size and SHA-256 match, computed over the final partial file after `fsync`.
2. **Commit order** is: fsync partial, verify, `rename` into `cas/`, fsync the directory, insert the metadata row. Reconciliation at open repairs every crash point: an orphan partial without a row is deleted, a row without a file is dropped, and an object file without a row is re-hashed and adopted or deleted.
3. **Objects are immutable.** Nothing is written in place under `cas/`.
4. **Pins win.** Eviction never removes a pinned object and never touches a partial that has an active writer.
5. **One writer per digest.** Concurrent fetches of the same object are serialized.
6. **Suspect objects are re-hashed** before use after an unclean shutdown (§6.3).

### 9.2 Sources

For Edge 1, a needed object comes from:

1. the local verified CAS, when it is already present; or
2. the Tilecast Server origin, through an authenticated player download path.

Local files (the legacy import and development fixtures) use the same verified commit path.

The origin source keeps the Electron player's resume rules: `Range` with `If-Range` set to the server's strong validator; a `200` answer to a range request restarts from zero; `401`, `403`, `404` and `410` end that source; other failures are transient and keep the partial. Download paths come from the manifest and must be plain `/api/v1/player/` paths without a query, fragment or dot segment.

A partial that already contains the expected number of bytes is verified and committed locally before opening any source, including after a crash or a transport failure at the end of a download. If verification fails, the partial is discarded and any remaining source starts from zero. This avoids requesting a range at the end of an object without weakening size or digest verification.

Sources implement one trait, `edge_cas::BlobSource`, and the `Fetcher` tries them in order. A source never decides integrity; the store does. This is the extension seam for a later source such as a release-artifact store. Edge 1 carries no peer source.

### 9.3 Pins, limits and eviction

Pins have a reason and a holder: the active and pending presentation, prefetch, updates, renderer releases, migration and manual. Timed pins expire. The store keeps a byte limit and a reserved free-space floor. Under pressure, eviction removes idle unprotected partials first, then unpinned objects, least recently used first, cheaper domains (media) before update and renderer artifacts. A cache-clear command also removes idle unprotected partials. The store uses actual partial-file sizes for capacity checks, including after cancellation. The manifest worker holds a lease for all its required downloads until durable pending pins are committed.

### 9.4 Scrubbing

`tilecastctl` can verify one object on request. A corrupt object is removed; the next preparation that needs it fetches it again. Background scrubbing, when added, uses the same verification and is rate-limited.

### 9.5 Stream-backed video

A video can play without a complete local copy. Each playlist item carries a delivery policy, `download`, `stream`, or `automatic`:

- `download` must be fetched and verified before activation. It never falls back to streaming: a video that does not fit the store fails preparation with `media_cache_too_small`.
- `automatic` downloads when the video fits and streams when it does not. The threshold is half the cache limit, so one object can never consume the whole store.
- `stream` plays from the origin while online, or from CAS when the bytes are already verified there.

The partition is deterministic in the manifest, the policies, and the threshold, so prepare, verify, and diagnostics always agree. Only videos stream; images, bundles, and frames always download. A variant streams only when every one of its uses allows it: any `download` item, or any policy-less reference (layout, branding, website fallback, plugin image), keeps it a verified download.

The media grant carries the stream backend: the manifest's authenticated player download path. The media channel serves verified CAS bytes first when present, then bounded origin range reads (`Range` with `If-Range` on the manifest validator) behind the same opaque `tcmedia://cap/…` URI and the same HEAD/READ protocol. The renderer never learns the path, the URL, the credential, or which backend answered. Only an exact `206` whose Content-Range start, end, and total match the manifest claim is accepted; a `200` (Range ignored), `416`, wrong range, wrong total, or changed ETag fails the read with a typed reason (`credential_rejected`, `origin_not_found`, `range_rejected`, `stream_truncated`, `origin_unreachable`), and the renderer's normal skip/fallback policy answers. A partial stream is never promoted to CAS and never pinned. Concurrent origin reads are bounded, each read is timed out, no registry lock is held across I/O, and the grant, the generation, and the verified relationship are re-checked before the bytes are released — so revocation, mismatch, re-pairing, or an activation replacement mid-read withholds the bytes.

Stream-backed video has reduced offline guarantees: offline, its reads fail typed and the playlist moves on. The heartbeat reports the `media-streaming` capability and the activation's `streamBackedAssetCount`, and a stream failure never discards the committed manifest or starts a repair download.

## 10. Renderer

### 10.1 Baseline

- WPE WebKit 2.54 or later, through WPEPlatform only. No Cog, libwpe or WPEBackend-fdo in Tilecast code. The private WPE WebKit build links `libwpe-1.0.so.1` itself, so the release carries that library ([`tilecast-edge-sandbox-review.md`](tilecast-edge-sandbox-review.md) §2).
- Platforms: `drm` on dedicated signage (no compositor), `wayland` on development machines and existing kiosk compositors, `headless` in CI.
- The [desktop-session design](tilecast-edge-desktop.md) specifies the proposed packaged Wayland profile and its qualification gates.
- A small C11/GLib host. Native coordination stays in Player Core. Presentation execution stays in Player Runtime.

### 10.2 Trusted runtime

Electron and WPE host the shared Tilecast Player Runtime (`@tilecast/player-runtime`, [`player-runtime.md`](player-runtime.md)). Both load the same built artifact from `tilecast://runtime/index.html`, so presentation behavior stays identical during migration. The runtime owns the display DOM, playback lifecycle, transitions and evidence. The WPE host owns only the WPEPlatform and web view lifecycle, the URI schemes, the script bridge and output integration, and it stays small: presentation policy never moves into C.

The host adapter (`web/tilecast-bridge.js`) implements the runtime's versioned host contract, `TilecastRuntimeHostV1`, and exposes only its typed members. Behavior follows the capabilities the adapter advertises, never the host's name. Runtime file names are validated against a fixed grammar: top-level files and `fonts/<name>`. Host-to-page delivery calls one fixed function with typed arguments; no script source is built from strings. The runtime document's CSP is `script-src 'self'` and `style-src 'self'`, with no inline allowance.

### 10.3 Media access

The WPE native message handlers belong to a named JavaScript world.
Only the exact top-level Runtime document receives its relay script.
The typed page adapter uses bounded DOM events on that document to reach
the relay. Opaque package frames cannot reach the parent document or the
named world's native handlers. Reports have a 64 KiB limit. At most eight
requests await a reply, with a sixty-second limit.

Widget and plugin frame grants have separate execution kinds.
Plugin frame responses deny image, media, font, and network loads.
A plugin state update carries an independent frame authorization table.
New grants are staged before delivery. Success commits them; failure retains
the previous set. Removed grants drain without changing presentation grants.
The iframe port ends on navigation, and native policy refuses non-grant
frame URLs before a request is sent.

WPE compiles a fixed document filter before it loads the Runtime.
The filter denies Runtime documents in child frames.
It denies a new document load from a current package frame, including a reload
or a different live grant. Initial loads can share the same verified frame.
Filter compilation failure prevents view startup.
The headless navigation test checks scheme reads before and after hostile
navigations. Its negative control removes only the test view's filter.
The production renderer has no filter bypass.

The renderer reads media only through `tcmedia://`, and only for objects that the current activation or plugin state lists, with the declared size. It never receives a directory to browse and never receives a path from the page. The target is a daemon-owned media capability channel: `tilecastd` grants short-lived per-activation capabilities and serves the bytes itself, so the renderer needs no filesystem access to the CAS at all.

### 10.4 Evidence and compatibility

The renderer reports `renderer.ready` with the features it can show, then acceptance, rejection, progress and item errors. Progress counts only when it is meaningful for the item kind (for example, advancing video time or a painted image). A presentation that needs a feature the renderer does not advertise is not sent; the screen shows an explicit "unavailable" surface and status reports the reason.

### 10.5 Websites

Website and YouTube playback need an isolation design (network policy, permissions, storage partitioning, navigation limits) before the renderer advertises them. Until then they are reported as incompatible, never shown in a weakened form. Website credentials remain out of scope.

## 11. Supervision and recovery

### 11.1 systemd

- `tilecast-edge.service` is `Type=notify`. `READY=1` is sent once state and IPC are up. Readiness never waits for the server.
- The watchdog is pinged at half the configured interval, and only while the daemon can answer a trivial state query in time. A wedged state thread stops the pings, and systemd restarts the daemon.
- On SIGTERM the daemon sends `STOPPING=1`, cancels its tasks, says goodbye to IPC sessions, waits at most ten seconds, records a clean shutdown and checkpoints the WAL.
- The renderer is a separate unit and keeps its last frame while the daemon restarts.

### 11.2 Recovery ladder

The ladder is the Electron player's, adapted to a separate renderer process: re-activate the prepared presentation, reload the renderer's trusted runtime, ask the renderer to exit so systemd restarts it, then safe mode after repeated exhaustion inside a window. Each rung is spaced; sustained healthy evidence clears the ladder. The daemon never restarts itself for a renderer fault.

A renderer can fail before it connects to the daemon. The DRM renderer
writes its startup error to the system journal and exits with status 20
when it cannot open the DRM display (status 4 for other startup failures).
The daemon reads only the fixed renderer unit's exit properties from systemd,
with a 500 ms timeout. Reporting is best-effort. While the unit is failed
or in automatic restart and the renderer has no IPC connection, the daemon
sends a bounded failure code only when `ExecMainCode` is 1 and
`ExecMainStatus` is 20 or 4. Signal deaths, other exit statuses, and timed-out
systemd reads produce no code, even if the unit is failed or restarting. It does not
read or transmit journal text. A connected renderer clears this current
observation; playback health still requires meaningful evidence.

### 11.3 Safe mode

Safe mode shows a status surface instead of content and stops the ladder. It is reported in status. Activation leaves the safe-mode surface in place until the daemon restarts or the `exit_safe_mode` command clears it.

### 11.4 Recovery mode

If the state database cannot be opened, migrated or verified, the daemon stays up in recovery mode: IPC, `tilecastctl status` and the watchdog work, the renderer shows a recovery surface, and nothing is recreated. A restart loop cannot fix a corrupt database.

## 12. Capabilities

A capability describes one thing the device can or cannot do, with a state and a reason: `available`, `degraded`, `blocked`, `supported` (implemented but not usable right now) or `unsupported`. Code decides behavior from capabilities and presentation requirements, never from a platform name.

Providers probe the machine independently, each with a timeout. A provider that fails keeps its last known capabilities, marked `degraded` with `provider_probe_failed`. The daemon adds capabilities it knows from live state: the renderer and the state store. Only the current snapshot is stored; its revision moves only on a material change.

Edge 1 providers: systemd notify and watchdog, host time synchronization, the WPE platform backends, the renderer, and the state store. M9 adds display control (kernel HDMI-CEC and DDC/CI), the Presentation Network helper, and the systemd-logind idle inhibitor. [`tilecast-edge-capabilities.md`](tilecast-edge-capabilities.md) lists each hardware capability with its reasons.

## 13. Time

Wall time answers "when" (schedule boundaries, pin expiry, report timestamps). Monotonic time answers "how long" (timeouts, backoff, progression of running playback). Wall time comes from an injected clock, so tests control it.

The player keeps the Electron player's server clock offset: it samples server time from the WebSocket and stores the last offset, so a restart without the server still schedules correctly. Synchronized playback anchors once at activation and then advances with the renderer's monotonic clock, so a later wall-clock correction never jumps active playback.

Host time synchronization (chrony, systemd-timesyncd) is reported as a capability. Edge 1 does not add PTP or a distributed clock.

## 14. Migration from Electron

### 14.1 Model

```text
legacy Electron player
        ↓
one-time migration
        ↓
tilecastd + WPE
```

There is no shadow mode, no dual runtime, no credential leasing and no second credential. The screen keeps its server record, its `playerInstallationId` and its device credential.

### 14.2 Legacy import

`tilecastd import-legacy` reads the Electron player's data directory (`$XDG_DATA_HOME/tilecast-player`, default `~/.local/share/tilecast-player`) read-only and imports:

- `installation.json`: the player installation ID, stored once as the player ID;
- `credential.json`: server URL, installation ID, screen ID and name, and the device credential;
- persisted command idempotency, the playback-disabled flag and the last server clock offset;
- cached media, only when size and SHA-256 match an entry in the saved manifest.

Imported state is untrusted until checked. The saved URL is normalized with the player URL policy, `/api/v1/system/identity` must report the saved installation ID, and only then is the credential stored. The import sends no authenticated request.

The import is bounded (every file is size-limited and strictly parsed, symbolic links are not followed), idempotent and crash-safe. A completed import is not repeated. It refuses to run while `tilecastd` runs. It never modifies, moves or deletes legacy files. Pairing sessions, updater stages, AirPlay files, Presentation Network radio state and website storage are not imported.

### 14.3 Cutover

The installer:

1. installs the Edge release and units without enabling them;
2. runs the local WPE self-test on the actual display backend, and checks the cached legacy manifest for presentations that the installed renderer reports as incompatible;
3. stops and disables the legacy unit; the legacy AppImage and data stay in place. On DRM, also stop and disable the display manager and tty1 console, and mask the recorded display manager's canonical service;
4. runs `tilecastd import-legacy`;
5. enables `tilecast-edge.service`, `tilecast-web-renderer.service` and `tilecast-renderer.service`;
6. waits for a connected server link and meaningful playback evidence of the current presentation for a bounded settlement window.

Only one stack is enabled at a time. The legacy player is a systemd user unit, so the installer, not a unit dependency, enforces this: it disables the legacy unit before it enables Edge, re-enables it only after it disables Edge, and holds a migration lock for the whole cutover. The importer refuses to run beside a running daemon. Because both stacks use the same device credential, this local mutual exclusion is the control that prevents two processes from acting as one screen.

### 14.4 Rollback and acceptance

Until the migration is accepted, rollback is: stop and disable the Edge units,
remove the migration's display-manager mask, restore the recorded display
session, then re-enable the preserved legacy unit. The legacy files were never changed, and the credential is the same, so the legacy player resumes where it stopped. The installer rolls back automatically when step 2 or step 6 of §14.3 fails.

The DRM cutover checks the recorded units after stopping them and throughout
settlement. A display manager that is still running, enabled, or not
persistently masked causes rollback. The mask prevents a display manager from starting and taking DRM master
at a later boot, even if a package recreates the display-manager alias.
The DRM cutover does not change a pre-existing administrator mask, nor does
it mask an unrelated unit. Preflight refuses a runtime-only mask on a display
unit with `display_unit_runtime_masked`. The mask expires at boot and can hide
persistent boot enablement. Headless installations do not change display units.

Acceptance is a local decision that ends the rollback window. After acceptance a later maintenance release may remove the legacy AppImage and data. A revoked credential is revoked for both stacks; re-pair the screen in Studio in that case.

A server-side migration session with a separate candidate credential is not part of Edge 1. It becomes worth its complexity only if field evidence shows legacy players being restarted beside Edge; [`tilecast-edge-future.md`](tilecast-edge-future.md) records it as deferred.

## 15. Updates

Tilecast Edge updates are Player updates. The Tilecast Server authorizes every deployment with the existing Player Updates model (releases, deployments, canary, maintenance windows, cancel and retry), and a screen installs only what a deployment names. `systemd-sysupdate` was prototyped and is not used ([`tilecast-edge-m10-sysupdate-evaluation.md`](tilecast-edge-m10-sysupdate-evaluation.md)): on the tested systemd versions it did not unpack the Tilecast `.tar.zst` archive, it verifies no local source, it cannot send the device credential, and it has no install-without-activation or rollback step. Debian 12 does not ship it. Mender is not a candidate.

The M10 implementation reuses existing parts and adds only the missing ones:

- the Tilecast Server Player Updates model, with an `edge` player family;
- the M7 release installer, extracted into the `edge-release` crate that `tilecast-edge-migrate` and `tilecast-edge-update` share;
- the Tilecast Ed25519 release trust model, for the release manifest and for the update envelope;
- the authenticated server artifact delivery and the Edge content store (CAS), with range resume;
- the root update helper `tilecast-edge-update`, with a root-owned activation transaction record;
- an independent rollback guard that runs the previous release's helper.

```text
 Tilecast Server
   |  install_player_update, update metadata and archive (device credential)
   v
 tilecastd --- durable update job (state.db), archive in the content store
   |
   |  /run/tilecast-edge-update/update.sock
   v
 tilecast-edge-update (root)
   |- stage      verify, unpack into /opt/tilecast-edge/<version>/
   |- activate   switch current, provisional
   |- confirm    end the provisional window
   '- rollback   return to the previous release
          ^
          |  tilecast-edge-update-guard (the previous release's binary):
          |  at boot before Edge, and every 30 s while provisional
```

### 15.1 Releases and targeting

- A release is a Player release of the `edge` family with an architecture (`x86_64` or `aarch64`). Android releases are the `android` family and the Electron Linux Player's are `electron-linux`. The server targets an Edge release only at screens whose heartbeat reports `playerFamily: "edge"` and that architecture; an Electron release never reaches an Edge screen, and Electron refuses an Edge release.
- A release is the M7 release tree (every file listed with size, SHA-256 and mode in `tilecast-edge-release.json`, signed with the Tilecast Ed25519 update key), packed as `tilecast-edge-<version>-<arch>.tar.zst`, and a signed update envelope (`tilecast-edge-update.json`) that binds the archive's name, size and SHA-256 to the release manifest's and the SBOM's digests, the version and the state schema. The same key signs both, in the same way. The server, `tilecastd` and the helper each verify the envelope.

### 15.2 Download and staging

- `install_player_update` only writes a durable job and answers `update_accepted`. The update coordinator in `tilecastd` then moves the job through `accepted`, `verified`, `downloaded`, `staged`, `activating`, `provisional` and a terminal state, one saved step per pass, and reports each state to the server. A restart resumes the job at its saved state.
- The coordinator verifies the envelope against the metadata and the command, then downloads the archive through the content store with range resume, pinned while the job needs it. The bytes are trusted only after the store verifies size and SHA-256.
- The helper copies the content-store object into a private root-owned file while it hashes it, verifies the archive, the release manifest and every file, and stages the tree in `/opt/tilecast-edge/<version>.staging`, renamed to `/opt/tilecast-edge/<version>/`. Staging activates nothing. `download_only` deployments end here.

### 15.3 Activation, confirmation and rollback

- Activation waits for the deployment's maintenance window, for no takeover, and for a live server link. Before it asks the helper, `tilecastd` reports `installing`. If the server answers that the deployment is closed, the job becomes `cancelled`, the archive is released, and the helper is not asked. If the server does not answer, the job stays `staged` and the daemon tries again on a later pass. `tilecastd` saves the `activating` job state before it asks the helper to activate. If that save fails, it does not ask, and it tries again on a later pass. The helper writes a root transaction record first, arms the guard, stops the remote web helper, then the renderer and then the daemon (WPE WebKit finds its helper processes under `current/lib/wpe`), installs the candidate's units and system files, switches `current` with one `rename(2)`, reloads systemd and starts the daemon, then the web helper, then the renderer. `tilecastd` never replaces its own binaries.
- The candidate is provisional. The candidate `tilecastd` asks for confirmation only after 120 s without a break of: a connected server link with fresh contact since it started, a ready renderer that is not in safe mode, and the current presentation accepted with meaningful evidence (and fresh progress for content that plays). The helper checks the running daemon's own status again before it confirms. Only then does the screen report `succeeded`; the server never settles an Edge target from a heartbeat version.
- The guard runs the previous release's helper, so a candidate that cannot run cannot stop its own rollback. It rolls back a candidate that did not confirm within 600 s, that restarts repeatedly or that systemd gave up on, and, at boot, any candidate that was still provisional when the machine stopped, before the Edge units start. The screen reports `failed` with `installerStatus: "rolled_back"` and the reason.
- The previous release stays installed through the provisional window. A confirmation keeps the confirmed and the previous release (and anything newer that is staged) and removes older ones.

### 15.4 State schema

The candidate migrates `state.db` after activation. An older daemon refuses a newer schema (§6.1) and runs in recovery mode instead of changing it. Before activation of a release whose state schema is newer than the running database, `tilecastd` writes a verified pre-update checkpoint: a `VACUUM INTO` copy of `state.db` with a manifest that carries its SHA-256. After a rollback the previous daemon verifies the checkpoint, extracts the candidate's post-checkpoint facts (completed and running commands, queued outbox rows, the activity sequence watermark, renderer supervision) from the newer database with explicit old-schema column lists, restores the checkpoint, and replays those facts in one transaction. The newer database and the checkpoint stay aside for manual recovery. Anything unverifiable fails closed into recovery mode with an explicit reason. The helper never changes the database, and there is no reverse migration. `tilecastd` refuses a release whose state schema is older than its database before it downloads it. The threat review records the mechanism and the remaining manual steps.

## 16. Local administration and observability

`tilecastctl` maps each command to one fixed IPC method: `status`, `capabilities`, `cache`, and `self-test` (show the status surface). No command reads the credential or the database directly, and no command runs anything on the host. Mutating methods need the daemon's UID or root.

Logs are structured JSON on stderr, captured by journald. Every event has `component` and `event` fields. Digests are logged in short form. Credentials, Presentation Network secrets, website URLs with query strings and server response bodies are never logged.

Telemetry and Activity events use a bounded outbox in SQLite (at most 500 rows, oldest dropped first with a counter), so reports survive restarts and outages without unbounded growth.

## 17. Security invariants

1. The device credential stays in `tilecastd`, in a mode 0600 file, and is sent only after the installation identity matches.
2. The renderer holds no secret, gets no arbitrary path, and cannot run a program.
3. Content bytes are not trusted until the store verifies size and SHA-256.
4. No path is ever built from server, renderer or legacy input.
5. Every network read, body, frame, list and string is bounded.
6. Operator configuration is root-owned and strictly parsed; unknown keys fail `tilecastd check-config`.
7. No new root privilege without a written threat-boundary review.
8. No shell invocation with interpolated values.
9. Public server hosts need HTTPS; HTTPS is never downgraded.
10. Nothing in Edge 1 accepts server state from any source except the authenticated server.

## 18. Roadmap

### 18.1 Edge 1

Edge 1 ships as a sequence of reviewable milestones. Each one keeps the tree releasable.

M1 to M10 are software-complete and merged into `main` (2026-09-26). The M11 remote-web implementation merged in gbyo/tilecast#699 on 2026-09-27; M11 includes ongoing physical qualification of additional hardware and features. On 2026-11-30 the maintainer approved the field-proven direct-display reference profile for production, and M12 rollout is underway. The [qualification ledger](tilecast-edge-qualification.md) defines the current support scope; [`tilecast-edge-next.md`](tilecast-edge-next.md) §3 preserves the historical milestone checkpoint.

| Milestone                      | Scope                                                                                                                                                                                                                                                                                                                                           | Exit criteria                                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1 Foundation                  | Rust workspace, `tilecastd` lifecycle under systemd, SQLite state and recovery mode, local IPC, `tilecastctl`, WPE renderer on drm, wayland and headless, renderer supervision, CAS with origin downloads, identity gate, device credential, minimal heartbeat, legacy import, capability registry, Linux CI and WPE headless end-to-end tests. | Workspace checks and Linux image checks pass; the headless scenarios pass; the real-server script passes import, identity gate, heartbeat and revocation.      |
| M2 Server presence             | Player WebSocket with fallback heartbeat, server clock sampling, full heartbeat fields.                                                                                                                                                                                                                                                         | Studio shows a migrated screen as online; socket loss falls back to heartbeat; reconnect after server restart.                                                 |
| M3 Manifests and content       | Manifest fetch and validation, CAS preparation from the origin, atomic activation, pinning, daemon-owned media capability channel, local schedule selection.                                                                                                                                                                                    | Downloaded image and video playback; restart offline from cached state; a failed preparation keeps the previous manifest.                                      |
| M4 Configuration and commands  | Player configuration synchronization; durable commands with idempotency; restart, reload and display commands.                                                                                                                                                                                                                                  | A command runs at most once across daemon restarts and redelivery.                                                                                             |
| M5 Pairing                     | Pairing sessions and setup surface for a new installation; manual URL entry; LAN discovery through Avahi.                                                                                                                                                                                                                                       | A clean machine pairs, is approved and plays without legacy state.                                                                                             |
| M6 Offline resilience          | Server outage, WAN outage, power-loss and clock-change qualification.                                                                                                                                                                                                                                                                           | Documented crash-point and outage tests pass.                                                                                                                  |
| M7 Migration installer         | Preflight, cutover, settlement window, automatic rollback, acceptance.                                                                                                                                                                                                                                                                          | Migration and rollback tested on each supported host type.                                                                                                     |
| M8 Proof of play and telemetry | Activity events through the outbox, bounded player telemetry.                                                                                                                                                                                                                                                                                   | Activity compliance matches an Electron player on the same schedule.                                                                                           |
| M9 Hardware parity             | CEC and DDC display control, Presentation Network helper client, audio output; the retired Noise Meter capture path is removed.                                                                                                                                                                                                                 | Capability matrix on reference hardware.                                                                                                                       |
| M10 Updates                    | Signed Edge releases in the Player Updates model, resumable verified download, the root update helper, atomic switch, provisional confirmation and automatic rollback.                                                                                                                                                                          | Software: an update, a power loss while provisional and a broken candidate under real systemd. Hardware: an update and a rollback on reference hardware (M11). |
| M11 WPE qualification          | DRM/KMS on reference hardware, Wayland kiosks, website isolation.                                                                                                                                                                                                                                                                               | Physical-device validation recorded in the ledger.                                                                                                             |
| M12 Production rollout         | Pilot, staged migration, Electron retirement plan.                                                                                                                                                                                                                                                                                              | Pilot fleet stable for an agreed period.                                                                                                                       |

### 18.2 Edge 1.5 and Edge 2

Edge 1.5 may add optional peer content delivery, only if measurements from production Edge 1 fleets show that origin bandwidth or time to prepared playback is a real problem. Edge 2 may add an optional local coordinator or server-on-player mode, and selected concepts from the experimental Fabric work where they demonstrably help. Both are described, with their entry conditions, in [`tilecast-edge-future.md`](tilecast-edge-future.md).

## 19. Review rules

1. No new root privilege without a written threat-boundary review.
2. No shell invocation with interpolated values. `tilecastd` starts no processes.
3. No arbitrary path from server, renderer or legacy input. CAS paths come from digests. Download paths pass `OriginBlobSource` validation.
4. Bound every network read, body, frame, list and string. Use the bounded types in `edge-protocol`.
5. Content bytes are not trusted until the content store verifies hash and size. A source never decides integrity.
6. A durable state transition that can duplicate a command or an update needs a crash-point test.
7. An optional provider failure must not stop playback initialization.
8. Every capability distinguishes unsupported, blocked and degraded, with a reason code.
9. Aggregate high-rate data before persistence or network use.
10. No secret in logs, tests, fixtures or screenshots. `DeviceCredential` redacts itself in `Debug`; keep it so.
11. An IPC protocol change needs fixtures in `packages/edge-protocol/fixtures` and tests on both sides.
12. A WPE change that touches remote website content needs a navigation, permission and data-isolation review.
13. Never claim a physical display state was confirmed when only a command was sent.
14. Never infer health from process or socket liveness when meaningful playback evidence is available.
15. Do not add runtime support for work listed in §3. Propose it in [`tilecast-edge-future.md`](tilecast-edge-future.md) first.
