# Tilecast Edge: deferred work

This document records work that is deliberately **not** part of Edge 1 ([`tilecast-edge.md`](tilecast-edge.md) §3). Nothing here is a requirement for Edge 1 code, and Edge 1 code must not carry runtime support for it. An item moves into a release plan only through a new design review with the evidence its entry condition names.

## Where the earlier work is

The first Tilecast Edge design treated Linux players as a cooperative local fabric. That design and its implementation are preserved outside `main`:

| Location                                     | Contents                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Branch `fabric-dev`                          | The original Edge foundation with the fabric: `edge-identity` (node keys, CSR, peer verification, mTLS), `edge-mesh` (Zenoh peer mode, presence, signed node statements, change hints), `edge-cdn` (mTLS peer blob service, peer source, ranking), the server Edge authority and CA, node certificate issuance, the signed change feed and outbox, revocation snapshots, `/player/edge/*` and `/edge/nodes`. |
| Branches `fabric-dev-w1`, `fabric-dev-w2`    | The same foundation with the first two Edge work packages on top.                                                                                                                                                                                                                                                                                                                                            |
| `docs/tilecast-edge.md` at commit `15e112e4` | The full earlier RFC: trust realm and recovery bundle, Zenoh fabric, peer CDN, signed streams and projections, immutable Edge objects, coordinator roles, Context Engine and CEL, Clock Authority and PTP, and the 75-PR plan.                                                                                                                                                                               |

These are reference material. Reuse from them needs the same review as new code; they are not a backlog.

## Edge 1.5: optional peer content delivery

**Idea.** A player may fetch a content object from another player on the same LAN instead of from the server origin.

**Entry condition.** Measurements from production Edge 1 fleets show that origin bandwidth, WAN cost or time to prepared playback is a real problem that server-side changes (caching, a local reverse proxy, smaller variants) do not solve.

**Constraints if it is built:**

- It is only another `edge_cas::BlobSource`. The content store keeps verifying every byte; a peer never decides integrity.
- The server stays the only authority. A peer serves bytes, never state.
- Peer authorization must not need a second identity hierarchy unless the review proves the normal device credential and server-issued grants cannot do the job.
- Multicast discovery is an optimization, never a dependency.
- Playback and preparation must work unchanged when every peer is gone.

## Edge 2: optional local coordinator

**Idea.** An optional local coordinator or server-on-player mode for sites that need to keep publishing through long WAN outages, and selected fabric concepts (change hints, relayed state, shared clocks) where they demonstrably help.

**Entry condition.** Customer deployments that cannot keep a reachable Tilecast Server, and a design that keeps a single authority per installation with explicit, auditable failover.

**Constraints if it is built:**

- No consensus protocol and no second authoritative copy of organization data without an explicit decision.
- Anything relayed between players is verifiable against the server's authority, and a player still prefers the server when it can reach it.

## Other deferred items

### Managed Linux migration

Use the direct-display installer over an existing, operator-authorized SSH
connection. The operator chooses the screen, the maintenance window, and
the local host. The installer verifies a cached Stable Edge release and
hands off to the existing migrator. The migrator's systemd journal and
attempt record report the result, including settlement and rollback.
Start with one screen and expand the rollout after observing it.

A cross-family Player update cannot safely do this job. The unprivileged
AppImage Player cannot install system units or transfer the display.
Reusing its network helper or adding a Server-supplied command would make
that privilege reachable through a less constrained path. Keep the
`electron-linux` and `edge` release families isolated.

Review operator experience after a Stable release ships the one-command
installer. Revisit a managed migration capability if operators can show
that local provisioning and maintenance windows are a substantial
obstacle. Any proposal needs an independently authorized, locally
provisioned privilege boundary. It must accept fixed actions and immutable
signed release identities, constrain the hosts and permitted time window,
record the requester and result, and stage deployment through canaries.
It must use the existing mutual exclusion, credential import, settlement,
and crash recovery. Keep SSH as the supported path if those constraints
cannot be met.

### Other work

| Item                                                   | Why deferred                                                                                                                                                                                                                                                                                                                                                                      | Revisit when                                                                                                                                         |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Context Engine and CEL on the player                   | No Edge 1 presentation needs local rule evaluation.                                                                                                                                                                                                                                                                                                                               | Server-side Context definitions ship and a presentation needs offline evaluation.                                                                    |
| PTP and a distributed clock                            | The server offset and host time synchronization cover Edge 1 scheduling.                                                                                                                                                                                                                                                                                                          | Synchronized playback across screens needs tighter bounds than host NTP gives.                                                                       |
| Server-side migration session and candidate credential | Edge 1 keeps one device credential and relies on local mutual exclusion and a rollback window.                                                                                                                                                                                                                                                                                    | Field evidence shows legacy players restarted beside Edge.                                                                                           |
| Edge-specific Studio fleet surfaces                    | Edge 1 screens are ordinary screens in Studio.                                                                                                                                                                                                                                                                                                                                    | Operators need Edge-only facts that the ordinary screen detail cannot show.                                                                          |
| Edge-specific server status endpoint                   | Heartbeat and the ordinary player contract carry what Edge 1 reports.                                                                                                                                                                                                                                                                                                             | A report is needed that does not belong in the ordinary player contract.                                                                             |
| Tilecast appliance image                               | Edge 1 installs on existing Linux hosts.                                                                                                                                                                                                                                                                                                                                          | Edge 1 is in production and hardware is standardized.                                                                                                |
| libddcutil display helper                              | libddcutil starts shell processes inside the library, so it cannot run in `tilecastd`; a separate helper process adds a process and an IPC contract for three VCP features ([`tilecast-edge-m9-reuse-review.md`](tilecast-edge-m9-reuse-review.md) §3).                                                                                                                           | M11 finds reference displays that the narrow DDC/CI provider cannot drive (USB MCCS, DisplayLink, capability-string negotiation).                    |
| libCEC provider                                        | The kernel CEC provider covers adapters that register `/dev/cecN`.                                                                                                                                                                                                                                                                                                                | M11 needs a USB CEC adapter (for example Pulse-Eight) that registers no kernel CEC device.                                                           |
| Landlock confinement for the session bridge            | A systemd user unit cannot confine the bridge's filesystem view (`docs/tilecast-edge.md` §4.4). The bridge could restrict itself with Landlock (no user namespace needed): read-only `/usr` and `/etc`, its runtime directory, and nothing else. It needs a capture test on every supported OS, because GStreamer and PipeWire load modules and configuration from several paths. | Before the bridge ships to a fleet whose kiosk account holds files the bridge must not read, or when M11 qualification covers the supported OS list. |
| Group AirPlay receiver                                 | Decided 2026-11-13: [`tilecast-edge-airplay.md`](tilecast-edge-airplay.md) proposes a single-screen receiver for Edge. Group gateway, follower and multicast roles are not part of it. Edge reports `airplayGroupSupported: false`.                                                                                                                                               | A later amendment adds group roles to Edge.                                                                                                          |
