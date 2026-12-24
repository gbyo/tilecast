# Native Player Core

**Status:** current native Player ownership contract. Edge, Android, and
Windows compose the shared native crates today. Historical extraction and
qualification evidence is retained in
[`records/player-core-readiness.md`](records/player-core-readiness.md).

This document defines ownership for native Player work. It supplements
[`tilecast-edge.md`](tilecast-edge.md), which defines Linux process, privilege,
content, update, and recovery guarantees. Extraction changes code ownership.
It must preserve those guarantees and the Server contracts.

## Contribution rules

1. Changes to presentation appearance or execution belong in Presentation
   Model or Player Runtime.
2. Behavior shared by full native Player hosts belongs in Player Core.
3. OS integration, lifecycle, distribution, renderer hosting, and behavior
   specific to one platform family belong to that platform.
4. A rule that independent Players must share needs a contract or fixture at
   its natural owner. See [`player-contracts.md`](player-contracts.md).
5. A normal product-level Player change should usually need one Core or
   Runtime implementation, rather than one implementation per platform.

Use this distinction when reviewing a change:

- What must a presentation do? Presentation Model or Player Runtime owns it.
- What must a native Player present, and can it do so safely? Player Core owns it.
- How does a host perform the operation? The platform owns it.

## Ownership matrix

| Behavior                                                 | Owner                                 | Examples                                                                                                                                                                                   |
| -------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pure presentation decisions shared by Studio and Runtime | `@tilecast/presentation-model`        | Playback defaults, item availability, zone advancement and fallback                                                                                                                        |
| Presentation execution                                   | `packages/player-runtime`             | Media surfaces, transitions, Widgets, Layouts, Websites, synchronized playback, browser evidence                                                                                           |
| Native Player behavior                                   | `crates/player-core` after extraction | Pairing, server reconciliation, manifest lifecycle, native schedule and temporary-presentation precedence, offline activation, command idempotency, Activity coordination, recovery policy |
| Durable metadata                                         | `crates/player-state`                 | Embedded SQLite migrations, Core-owned repositories, bounded outbox                                                                                                                        |
| Verified bytes                                           | `crates/player-cas`                   | Digest and size verification, resume, pinning, eviction, crash reconciliation                                                                                                              |
| Server transport                                         | `crates/player-client`                | URL policy, identity gate, REST, WebSocket, typed Player endpoints                                                                                                                         |
| Semantic values without I/O                              | `crates/player-types`                 | IDs, digests, bounded primitives, timestamps, shared capability vocabulary                                                                                                                 |
| Linux composition and providers                          | `apps/edge`                           | File credential store, statvfs, dynamic host measurements, CEC/DDC, NetworkManager, Avahi, systemd, logind                                                                                 |
| Edge renderer adapter                                    | `apps/edge`                           | Unix IPC, WPE lifecycle, media capabilities, peer identity, process lineage, JSON and Base64 encoding                                                                                      |
| Edge installation and updates                            | `apps/edge`                           | Legacy import, signed release verification, privileged installer, probation and rollback guards                                                                                            |

Core must not decide behavior from a platform or renderer name.
Report unsupported optional capabilities as unsupported.
Some platform-owned operations use Server endpoints. Server communication alone
does not make behavior a Core responsibility.

## Shared Rust crates

The shared native crates include:

```text
crates/player-types       no I/O
crates/player-state       -> player-types
crates/player-cas         -> player-types, player-state
crates/player-release     -> (no Tilecast dependencies; release versions and signatures)
crates/player-client      -> player-types, player-release
crates/player-core        -> player-types, player-state, player-cas, player-client

apps/edge                 -> shared Player crates
shared Player crates      -X-> apps/edge
```

Do not add a `player-platform`, generic IPC, or service crate without evidence
of a distinct owner. Player Runtime is not an application-code dependency of
Core. Core and Runtime exchange bounded semantic values.

`edge-protocol` keeps Edge wire frames, roles, serialization, and descriptors.
It may consume generic values from `player-types`. Do not rename the entire
wire crate. Preserve IPC golden fixtures when semantic values move.

Expose a small Core composition API, such as `PlayerCore::new(dependencies)`
and its domain drivers. Keep scheduling, reconciliation, command delivery,
Activity, and supervision modules internal unless a consumer needs an API.
`tilecastd` becomes the Linux composition root. It constructs shared services
and connects Edge providers, lifecycle, migration, and update integrations.

Define narrow traits at their consuming crate. Examples are `CredentialStore`,
`RendererPort`, `DisplayControlProvider`, and CAS `SpaceProbe`.
Introduce each seam when extraction reaches its actual consumer.
Do not define a trait that collects all platform operations.

## Durable state and verified content

Preserve every shipped SQLite migration byte for byte. Preserve WAL,
`synchronous = FULL`, embedded migrations, `BEGIN IMMEDIATE`, newer-schema
refusal, integrity checks after unclean shutdown, and refusal to recreate a
failed database. Use a local filesystem that supports SQLite WAL semantics.

A shared database schema does not change repository ownership.
Historical update, legacy import, and Presentation Network repositories remain
platform-owned. Core must not use them. Clearly identify these repositories
when state moves. New platform state may use the same database when atomicity,
crash recovery, or rollback compatibility requires it. Keep those repositories
namespaced and inaccessible to Core. The `player-state::repo` API contains
Core-owned repositories. The `edge-state::platform` API contains update jobs,
Linux network recovery, and legacy import records. It is not a dependency of any
shared Player crate. Edge retains temporary repository reexports for its callers.

CAS trusts bytes only after size and SHA-256 verification. Preserve immutable
objects, partial downloads, resume, pins, eviction, limits, corruption detection,
and crash reconciliation. Before Core downloads required media and Widget
bundles, it rejects different sizes for the same digest. Claims with the same
digest and size share one download.

Define `SpaceProbe::available_bytes(path)` in CAS.
Edge supplies statvfs. Audit secure object opening on each host. A portable
adapter must preserve link and regular-file checks.
The shared CAS is implemented in `crates/player-cas`. Linux free-space providers
live in `edge-cas::space` and call `edge-platform::disk::available_bytes`.
The shared crate has no Edge dependency. It owns the one Unix opener,
`player_cas::UnixSecureOpener`, which only Unix builds compile. Edge, Android,
and macOS use it. Do not write another Unix opener in a host. It uses no-follow,
nonblocking flags and opened-file checks. The Windows host supplies its own
opener, which rejects reparse points and non-regular files. Privileged
Edge helpers do not depend on CAS, state, the server client, or Core.

The store checks that a verified object still exists before it returns an
object or skips a download. A missing file invalidates its object row, so a
later fetch can repair it without a restart. Capacity checks count the actual
size of idle partial files and the full expected size of open writers. Under
cache or free-space pressure, the store removes idle, unprotected partials
before it evicts verified objects. A cache-clear command also removes idle
partials. Active writers, durable pins and preparation leases protect their
content from eviction.

Manifest preparation holds a process-local lease for the complete required
download set. The lease releases on cancellation or failure. On success,
Core commits the pending manifest and its durable pins in one transaction
while the lease is still held. Pin cleanup reads the current durable stages
and target in the same database operation as the cleanup.

## Server identity and credentials

Preserve the type boundary between public `ServerClient` and
`AuthenticatedServer`. Only installation identity verification may create an
authenticated client. Never send a stored credential before that check.
The check is not a one-time event. `AuthenticatedServer` repeats it inside the
client, so every Core task, and every host, gets the same rule. See
[`device-credential-security.md`](device-credential-security.md#identity-changes-during-a-session).

`DeviceCredential` owns parsing, redacted Debug, and authorization headers.
`CredentialStore` owns load, save, and remove. The HTTP client must not know the
storage location. Edge keeps its owner-only file store and legacy Electron
import. A future host supplies its own credential store.
The portable client is implemented in `crates/player-client`. Hosts supply its
user agent and device metadata. `CredentialStore` and `PairingStore` are private
storage ports; the HTTP client never calls them. Edge implements atomic,
owner-only file writes. Authenticated downloads require a validated
`PlayerDownloadPath`. Core supplies the CAS origin adapter.

Core owns pairing eligibility, persistent Player identity creation, session
creation, enrollment retry and storage order, session renewal, reset
suppression, and polling cadence.
Edge supplies device metadata and private credential and session stores.
Edge still constructs pairing surfaces and supplies wake and shutdown signals.
Core also owns phone setup sessions (`docs/phone-setup.md`): the relay wait,
the 30-minute session limit, and the identity check before pairing starts.
Each host draws the session state and supplies the relay address.
Core owns binding-scoped offline manifest reads, stale pending retirement,
active-hours and disabled gates, pending grace and trial deadlines, evidence
requirements for promotion, and verified pin lifetime. A future persisted pending
timestamp after a backward clock correction expires the grace. Core tests check that
acceptance alone cannot promote a manifest, a changed target cannot become
active, and a changed binding resets trial state. Core drives offline activation
ordering and wake timers. Hosts project Runtime documents and supply opaque
comparison keys. Edge retains Runtime document comparison, projection, and
surface construction. Core checks packaged and connected support before a trial.
A host can also report an external presentation
(`OfflineActivationHost::external_presentation`). Core then shows it instead of
the selection and the active-hours and disabled gates, and holds a pending
trial. Only a takeover target outranks it: Core calls
`yield_external_presentation` and shows the takeover. Edge uses this for
AirPlay Present ([`tilecast-edge-airplay.md`](tilecast-edge-airplay.md) §6.1).
The other hosts keep the default (no external presentation).

### Activation trials

Core owns the trial of a pending manifest and its outcome. The outcome is
durable in the `activation_trial` table of `player-state`. The row is bound to
the binding and the pending digest.

1. Core records the trial as running before the host shows the manifest.
2. Core promotes the manifest only when the current renderer accepted exactly
   that activation and reported content evidence for it.
3. A trial fails if the renderer refuses the whole activation, no accepted
   content evidence arrives in 30 seconds of monotonic elapsed time (independent
   of wall-clock corrections), or promotion fails at the trial
   deadline (reason `promotion_failed`). A host also fails a trial when it
   cannot issue the activation. A pending manifest with unavailable content
   or unsupported requirements does not block the committed presentation.
4. An item failure does not fail a trial. The Runtime isolates the failed item
   and continues to the next item, which can supply the evidence. Hosts send
   item failures to `RendererCoordinator::item_failed`, never to `rejected`.
   The failure stays a diagnostic and an Activity playback error.
5. A failed manifest is held back. The committed presentation shows until the
   retry time. Core then tries the manifest again without a new Server change.
   The delay is one minute after the first failure, five minutes after the
   second, fifteen minutes after the third, and one hour after that. A retry
   time more than one hour ahead ends the hold, because the wall clock stepped
   back.
6. A process that ends during a trial without an orderly shutdown leaves a
   running row. The next process counts that trial as a failure with the
   reason `trial_interrupted`. A manifest that stops the process cannot cause
   a crash loop. An orderly shutdown suspends the trial. A policy surface or
   Safe Mode also suspends it. A suspension is not a failure.
7. Promotion and replacement of the pending manifest delete the row in the
   same transaction. A new pending digest starts with no failures.

Every native host reports the manifest stages through
`player_core::ManifestReport`. A held-back manifest is not reported as
`pendingManifestVersion`. The heartbeat reports
`lastSynchronizationError: activation_trial_failed:<reason>` instead, unless a
preparation error for a newer target applies. The reasons are
`renderer_refused`, `no_content_evidence`, `activation_rejected`, `promotion_failed`, and
`trial_interrupted`.

The manifest digest identifies the Server's answer. The version is a label.
Core accepts a target with a lower version than the committed manifest. A
Server that restores its database from a backup reports lower versions, and
the Player must converge to that answer without another Server change.

### Visitor sessions

A Runtime reports when a visitor starts and stops the use of an
[interactive presentation](adr/interactive-presentations.md). Each native host
sends the report to `RendererCoordinator::interaction_reported`. Core keeps one
session in `RendererTracker` and measures it on the monotonic clock. A report for
a different renderer connection or activation has no effect. A new activation, a
cleared presentation, and a renderer that disconnects remove the session.

A report can have `privateInput`: the screen shows text that a visitor entered,
with the keyboard open or closed.
`RendererTracker::capture_state` then changes a capturable presentation to
`CaptureState::PrivateInput`, which is protected. The protection continues for one
capture time limit after the text goes away. A host must read the capture state
from this function before and after each capture.

`interaction_holds_change` is the one rule for a change during a session:

- A schedule change, an item boundary, the end of the grace period, and a new
  manifest wait until the session ends. They wait for at most the limit that the
  Runtime reported, which Core keeps between 60 seconds and 30 minutes.
- A takeover, a Quick Present, AirPlay, a disabled screen, and the end of active
  hours do not wait. The end of one of them does not wait.
- A plugin-only refresh does not wait, because the presentation does not change.
- A change waits for one session. A visitor who starts a session after that cannot
  hold the same change.

A host sends each report for the current session to Activity as
`ActivitySignal::Visitor`, and sends `ActivitySignal::RendererLost` when a renderer
disconnects during a session. The Activity tracker then reports one
`interaction.completed` event.

When a session ends, `interaction_reported` returns `ended`. The host then wakes
the activation driver, and Core applies the change that waited without a wait
for an item boundary.

Core also owns the plugin-only manifest refresh decision. The full manifest
comparison permits changes only to `plugins`, `manifestVersion`, `generatedAt`,
and `serverTime`. Every other field must be equal, including unknown fields.
An equal selection key alone does not qualify a revision. The host must also
compare the complete projected presentation under its engine lock. Content,
frame claims, timing, projection inputs, and selection must remain equal.

The hosts derive the Runtime document's `generation` from the manifest version.
For a proven plugin-only revision, they retain the current value before this
comparison. They also retain it on later projections of that same manifest.
No presentation field changes as a result of this metadata transfer.

A qualified refresh retains the activation ID and generation. The host sends
only plugin state through the existing resource grants. It retains the current
item, synchronized timeline, acceptance, evidence, and recovery state. Failed
delivery retries without a new presentation activation. Successful delivery
updates the on-screen manifest identity. Core then promotes the pending
manifest through the existing target-fenced commit. A restart before this
commit uses the last committed manifest. Edge retains an applied playlist
resume rotation across proven plugin-only revisions.

Plugin API v2 `plugin_state` entries use the same plugin-only path. Core
owns their routing in `plugin_host.rs`. `is_runtime_plugin_data` classifies
external and `plugin_state` entries as Runtime data, so a host never looks
them up in its renderer feature list. Manifest validation accepts
`plugin_state` only from schema 21, applies the Server's bounds, and makes
each declared media variant a forced verified download. Hosts grant that
media with `plugin_state_media`, as they grant other plugin media. Core also
owns `NativePluginHost` in `native_host.rs`: registration of first-party
native contributions, negotiation of typed native services
(`native_services.rs`), state routing by declared plugin and state type,
bounded plugin events (`plugin_events.rs`), and error isolation. A host keeps a
`NativePluginFeed` beside its renderer port. The feed reads the presentation
document and the runtime context that the host already sends, so a platform adds
three calls and no plugin logic. The generated crate
`packages/plugin-native-registry` lists the contributions that a build
compiles in. See [Plugin API v2](plugin-api-v2.md#native-contributions).

Core retains an in-memory proof for delivered plugin state until promotion.
The proof names the committed base and the exact digest on screen. A newer
plugin-only target can replace that delivered state without a presentation
activation. A changed binding clears the proof. A process restart does not
restore it.
Core now owns server relationship verification, credential rejection,
retry backoff, and persisted policy-clock samples. Core now drives the server
socket, reconnect and liveness timers, heartbeat fallback, push handling,
configuration and manifest reconciliation, and command/Watch Live wakes.
Edge supplies heartbeat projection, renderer privacy checks, Activity signals,
and retry jitter. Socket credentials still pass the public identity gate.
Core owns conditional configuration fetches, binding-scoped acceptance,
revision ordering, current/previous persistence, and refusal reporting.
Core validates the bounded configuration envelope and projects cache limits,
reconciliation intervals, recovery policy, and active-hours scheduling.
The configuration host validates its remaining sections and receives the native
projection with the bounded document. Core carries the host projection without
interpreting Runtime or Linux settings. Edge separates its Runtime projection
from Linux kiosk and Presentation Network policy. Runtime fields keep their
existing values and defaults, including unknown bounded playback context fields.
Core now owns conditional manifest fetches, stable manifest identity,
binding-scoped target persistence, and native resource-claim validation.
Runtime-owned fields in the manifest stay opaque. Edge owns Runtime projection
and supplies explicit compatibility requirements. Core drives activation and owns
preparation-worker supervision, verified content preparation, repair, pin identities,
and target-bound pending storage. Core tests use SQLite and CAS to check repair
and replacement during a fetch.
Core worker tests cover replacement and shutdown cancellation, deterministic
rejection, transient retries, and cached-content repair. A separate, bounded
repair worker verifies the binding's active manifest even when a newer target
is rejected, backlogged, or downloading. It fetches verified bytes and refreshes
only active pins, rechecking the active digest before writing; target status,
pending, and activation facts are unchanged.
Core tests cover identity order, saved claims, storage failure, session
retirement, polling outcomes, reset suppression, and the enrollment retry budget.
The four existing Edge pairing integration tests pass after orchestration moves.
Core clock tests use SQLite to check precision and persistence after reopening.
The first stage-9 CI run passed 39 of 40 Linux playback tests. The clock
sampling test failed on a timestamp rewrite with a final offset change of 9 ms.
The sampling rule is unchanged. The same test passed in isolation in Linux
Docker, and all 40 playback tests then passed locally in that image.
Later qualification passed at `f19a6b88`, including that playback test.

## Core foundation

`crates/player-core` implements native schedule selection, command idempotency,
and Activity session semantics. Its implementation modules are private.
Selection skips a schedule that Core cannot interpret, such as an unknown time
zone, an unparseable time, or an unknown type. The other schedules, a Quick
Present, and a takeover still resolve. Manifest activation still refuses a
manifest that has such a schedule, so it never replaces the active manifest.
`PlayerCore::new(Dependencies)` receives durable state and a host clock.
Hosts supply fixed command handlers. `PlayerCore::run_commands` drives command delivery.
Edge supplies its migration hold outside Core.
Activity consumes semantic signals and injected clocks and IDs.
The persisted session encoding and parity fixtures remain unchanged.
Core drives durable Activity reporting, restart closure, overflow reporting,
and bounded shutdown flushing. Edge retains renderer signal projection and
supplies clocks, IDs, and timezone observations. Edge constructs one PlayerCore
with shared durable dependencies. It connects the narrow host services to
domain drivers and keeps Linux lifecycle and hardware tasks separate.
`PlayerCore::run_server_link`, `run_activity`, and `run_telemetry` use those
dependencies. Hosts do not construct a second set for these drivers.
Hosts generate Player, activation, command, capture, and telemetry IDs.
Core persists stable Player identity and correlates the supplied request IDs.
Core owns the renderer recovery ladder and meaningful-evidence rules.
Core tracks acceptance, errors, and evidence by connection and activation.
It refuses stale observations and bounds evidence logs and content-item sets.
Edge maps wire values and executes actions through its RendererPort adapter.
Core coordinates activation identity, profile checks, and recovery timers.
Core creates recovery Activity events with the existing escalation metadata.
Edge keeps Runtime projection inputs and constructs status payloads.

The renderer contract carries bounded opaque Runtime data and verified
object bindings. Edge uses prepared activations through
its RendererPort adapter. A temporary projection bridge remains in Edge.
Separate packaged and connected profiles check host features, presentation
schemas, declarative capabilities, and Widget component versions.
Release support does not replace a missing session advertisement.
The RendererPort interface defines semantic operations and immutable prepared
activations. Edge uses Core checks for decoded capture dimensions, size, and
JPEG signature. Transport decoding stays in Edge.
Core serializes captures across preview and Watch Live.
It checks protected states and applies the ten-second timeout.
Canceled and expired requests release their capture slot.
Edge decodes requested replies on the capture caller's task.
Core owns periodic preview leases, cadence, uploads, fault suspension, and
capability policy. Edge supplies captures, time, and provider identity.
Core also owns Watch Live leases, cadence, frame replacement, and checks after
capture. Edge owns socket delivery and checks protection again before sending.
Core correlates renderer command results with at most eight pending requests.
Disconnects, timeouts, and cancellation release command registrations.
Startup Website data clearing retries on readiness until one clear succeeds.
Edge maps wire results and user-facing failure text.
Edge owns resource encoding, media grants, and IPC queue operations.
The Edge port owns its renderer endpoint and caches grants for that session.
It prepares and activates grants and drains prior generations with its own clock.
The activation coordinator does not assemble media capabilities.
Core checks packaged and connected profiles before activation.

Keep command delivery in Core: fetch, validate, persist idempotency, acknowledge,
commit executing, invoke a typed handler, persist the result, report, and retry
reporting. Redelivery or restart must never execute a command twice.
`run_commands` settles commands that an earlier run left `executing` before it
fetches anything. If the state store fails, it retries with a bounded backoff
until it succeeds or shutdown starts. Hosts do not call `recover` themselves.
A command whose result could not be stored stays `executing`. The next delivery
settles it as `command_interrupted` and reports that result. The handler is
never run again, because its effect is unknown.
Display operations and Player installation use typed platform handlers.
Do not add arbitrary command execution.

## Configuration projections

Do not move monolithic `player_config.rs` into Core. Accept and bind a complete
validated `PlayerConfigEnvelope` with schema version and configuration revision.
Project it according to behavioral ownership:

| Projection                     | Behavior                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Core                           | Cache policy, reconciliation cadence, recovery policy, shared device policy                                         |
| Presentation Model and Runtime | Playback defaults, presentation formatting, Website behavior, Widget and Layout context, presentation accessibility |
| Platform                       | Linux kiosk, Presentation Network implementation, updater settings, OS integration                                  |

Core may preserve and route fields it does not interpret. A new platform
section must not require Core to implement its field behavior.
Preserve revision acceptance, binding, and previous valid configuration.
Do not duplicate presentation-default calculations in Core.

The configuration revision orders concurrent answers. It does not rank the
Server's answer against the document in force. Core accepts the answer to a
configuration fetch at a lower or equal revision when it differs from the
document the fetch was made against. A Server that restores its database from
a backup reports lower revisions, and the Player must converge to that answer
without another Server change. A document that equals the one in force, apart
from `generatedAt`, is a resend and changes nothing. If another reconciliation
accepted a document while the fetch was in flight, the answer needs a strictly
greater revision than that document. An answer that completes out of order
cannot replace a newer one.

## Playback health

Core decides whether the content on screen is doing what that content owes.
A connected renderer, an answering renderer, and healthy playback are three
different facts. Only the last one is playback health. A connected renderer that
never declares readiness is restarted after a 90-second startup budget,
independently of the playback recovery ladder. The reference for the
semantics is `apps/player-linux/src/core/render-progress.ts`.

The recovery supervisor does not reset on every accepted evidence event. Core
resets it when an event is a sign of life and the current item is not overdue
on evidence it owes. Absence of new pixels is not absence of healthy playback.
Generic renderer liveness must not hide evidence that is still owed. Item starts
and transitions do not reset the no-render budget; repeated failures must
recover even while the playlist advances. An explicit empty Widget skip may
sustain health without proving activation.

| Content           | Owes                                     | May stay unchanged            |
| ----------------- | ---------------------------------------- | ----------------------------- |
| Still image       | One first render                         | Yes, indefinitely             |
| Website or Widget | One first render                         | Yes, indefinitely             |
| Layout            | One first render from each declared zone | Yes, except a rotating zone   |
| Rotating zone     | Continuing renders at a bounded cadence  | No                            |
| Video             | Continuing playback progress             | No                            |
| Indefinite        | Renderer liveness                        | Yes, while liveness continues |

The Runtime declares the zones of a Layout. It reports `layout_zone_declared`
for a zone that owes one first render and `layout_zone_rotating` for a zone
that also owes continuing renders. It reports them during preparation, before
reporting the Layout shown, with the zone identifier. A declaration is not progress. Only the
Runtime knows which placements it mounted, so Core and the host never derive
zones from the manifest. A host that does not forward declarations gets a
Layout judged on its first render only. That is weaker detection, never a
false stall.

A zone owes continuing renders only when the Runtime controls its cadence: the
zone loops, has more than one entry, and every entry is an image of at most two
minutes. A zone that holds one entry, does not loop, or contains a video
entry owes its first render only.

`PlaybackHealth` is `Healthy` or `Stalled` with a reason, the time the stall
began, the item, and the zone when one applies. The reasons use the reference
vocabulary: `video_position_frozen`, `website_never_rendered`,
`layout_zones_silent`, and `renderer_not_responding`. The last reason applies
when the renderer reports nothing at all for the stall threshold.

Intentional differences from the reference player:

- Core does not carry item durations, so it has no `item_overran_expected_duration`
  rule. The Runtime owns item advancement.
- A still image that never renders is `website_never_rendered`, with or without
  an authored duration.
- An item transition is progress but not proof of a first render.
- The first-render and zone tolerances are fixed to the reference defaults (90
  seconds and five minutes). The stall threshold, ladder spacing, and Safe Mode
  limits are the existing configuration and are unchanged.

Hosts project the result. Edge writes a `playback_stalled` log line when a stall
starts. When the stall ends, `RendererCoordinator::stall_end` says how:
`playback_recovered` only when the content on screen paid what it owes after the
stall was reported (the same evidence that feeds the supervisor), and
`playback_stall_ended` with `outcome=safe_mode` or `outcome=evidence_reset` when
safe mode began or the evidence was cleared by a renderer reconnect or a new
activation. Edge adds the cause to every `heal_action`
log line and to the `self_heal.attempted` and `safe_mode.entered` Activity
events, and reports `stallReason`, `playbackStallDurationMs`, and
`expectedMotion` in telemetry. Logs name content kinds and identifiers and
never a location.

## Renderer semantics and authorization

Core uses a semantic `RendererPort` for activate, clear, typed
commands, capture, and restart or reload requests. It receives bounded typed
events for connection, readiness, acceptance, refusal, meaningful evidence,
playback errors, command results, capture results, and disconnection.

Runtime owns presentation fields. Core carries bounded opaque JSON and separate
resource bindings. Projection supplies explicit requirements, activation identity,
evidence expectations, and capture protection. Core does not infer these values
from arbitrary Runtime JSON. New transitions, Website options, and Layout visual
properties normally require no Core change. Unknown Runtime fields pass through
the Core and Edge preparation path except for declared resource bindings.

The combined document and context have a four MiB bound and at most 1,024
bindings. Bindings use valid JSON pointers without duplicates. Each binding must
refer to an object in the activation's verified-content set. Missing resources
fail closed. Core owns no visual status defaults. Edge constructs status payloads
and owns display-sleep policy, cursor configuration, and media-expiry time.

The host owns transport. Core must not contain `SessionHandle`, Unix renderer
sockets, Edge wire frames, WPE APIs, IPC Base64 encoding, renderer UID/PID,
process lineage, or `tcmedia` URLs. A capture result carries bounded JPEG bytes
and dimensions. Edge encodes those bytes for its existing wire contract.
Do not design future macOS IPC during this extraction.

Core owns valid presentation generations and verified object references.
The host authorizes media reads for those generations. A renderer may access
only verified content authorized for its valid generation. Preserve Edge's
random per-session and per-generation capability, Unix peer credentials,
renderer identity, process lineage, secure local file serving, and revocation.
Other hosts may use another safe media mechanism.

Keep two renderer profiles:

- `PackagedRendererProfile`: support declared by the installed release.
- `ConnectedRendererProfile`: support advertised by the current session.

Preparation checks the packaged profile. Activation also checks the connected
profile. Component version skew produces an incompatibility or error.
Do not assume these profiles match. Presentation schema, host features,
declarative capabilities, Widget capabilities, remote web, and synchronization
remain distinct contracts.

`RuntimeReadyV1.support` reports live presentation schemas and declarative
capabilities from Runtime constants, and Widget versions from live discovery.
WPE forwards this optional bounded metadata in `renderer.ready.support`.
Edge combines it with live host features for the connected profile.
An absent namespace stays empty. Generated release files remain the packaged
profile source. This additive readiness report leaves existing activation and
capture wire fixtures unchanged.

## Platform facts and optional features

Keep build identity separate from dynamic environment facts. Version,
architecture, and platform family are stable. Hostname, display dimensions,
locale, timezone, display state, free storage, and uptime can change.
Add a narrow snapshot provider only for fields that Core actually needs.

Core owns telemetry cadence, interval counters, serialization, and bounded
offline outbox policy. The telemetry host supplies semantic observations and
measured gauges. Linux owns measurements from `/proc` and hardware.
An unavailable measurement is omitted. Never report it as zero.
Core tests check offline sample storage, wire fields, queue bounds, and restart
persistence. Telemetry does not displace proof-of-play events.

Core validates Display Control payloads and applies committed scheduled actions
through a narrow provider. It owns retry settlement and power-readback result
semantics. Edge converts input identifiers to CEC physical addresses and keeps
probe timers, device access, and hardware readback. Unsupported results settle
until capabilities change; uncertain results retry.
Core validates non-secret Presentation Network assignments, identifies obsolete
profiles, and checks installed revisions and credential availability.
NetworkManager, Wi-Fi mechanics, helper sockets, and recovery stay in Edge.
Discovery supplies a candidate URL to the shared URL policy and pairing path.
Core needs no discovery abstraction until a real consumer requires it.
Generic capability values and IDs live in `player-types`.
WPE, systemd, PipeWire, CEC, and DDC provider IDs live in `edge-protocol`.

Edge updates remain intact: release family, signed archive, installer,
privileged helper, systemd guards, provisional activation, and rollback.
Core may dispatch `install_player_update`; it does not own this state machine.

## Extraction order and gates

Each row is a separate reviewable PR. No step may weaken existing Edge tests.

| Step | Change                                                                        | Required evidence                                                                                                                                                             |
| ---- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | This ownership contract and characterization                                  | No implementation moves; dependency gate and migration baseline                                                                                                               |
| 2    | Repository virtual Cargo workspace only                                       | One lockfile; explicit Edge release version; Edge-scoped commands; actual shipped-binary SBOM closure; cache, release, schema, and reproducibility consumers updated together |
| 3    | Generic types                                                                 | IPC fixtures unchanged; shared Rust Ubuntu and macOS gates; `player_core` affected area and all consumer edges                                                                |
| 4    | Durable state                                                                 | Migration bytes unchanged; durability and crash tests; platform repositories identified                                                                                       |
| 5    | CAS                                                                           | Verification, resume, corruption, and crash tests; narrow space and secure-opening seams                                                                                      |
| 6    | Server client                                                                 | Identity type gate and credential storage separation; Edge import retained                                                                                                    |
| 7    | Core composition, selection, commands, Activity                               | Existing fixtures; platform-independent tests; no duplicate implementations                                                                                                   |
| 8    | Renderer port, authorization, recovery, capture                               | Semantic Core; Edge IPC and media fixtures unchanged; separate renderer profiles                                                                                              |
| 9    | Server link, pairing, manifest preparation, offline, configuration, telemetry | Core outage and restart tests; configuration projections                                                                                                                      |
| 10   | Optional native capabilities                                                  | Narrow shared semantics; Linux hardware and service implementations retained                                                                                                  |
| 11   | Linux composition root                                                        | Obsolete forwarding modules removed; full Edge qualification                                                                                                                  |
| 12   | Architecture and macOS-readiness audit                                        | No Edge leakage, duplicated presentation policy, stale facts, or unnecessary public internals                                                                                 |

Do not use one root package version as every future product's release version.
The workspace migration must introduce an explicit Edge release-version source.
The root lockfile may include other products. Edge SBOM tooling must calculate
the locked dependency closure of shipped Edge binaries.

`default-members` controls unqualified root Cargo commands. It does not scope
`--workspace`. Edge scripts must explicitly select Edge packages.

Run the dependency gate with `python3 scripts/ci/check-player-architecture.py`.
It checks local paths, dependency aliases, workspace inheritance, normal,
development, build, and target dependencies. CI and `make check` run it.
Root Cargo and toolchain changes select shared Ubuntu/macOS validation and all
Edge integration tests. Shared Player crate changes select these same consumer
tests plus Android validation through the `player_core` area. Unknown root crates select all areas.

Keep Rust, real Linux builds, fake-server playback, real Server E2E, WPE E2E,
Runtime conformance, Activity parity, migration crash and power-loss tests,
systemd update and rollback, hardware-provider tests, packaged sandbox, and
release reproducibility qualification. Linux integration does not run on macOS.
Each new shared crate needs Ubuntu (x64 and ARM64), macOS, and Windows (x64
and ARM64) validation from its first PR.

Core tests use temporary SQLite and CAS, fake renderer and server ports,
provider fakes, and controllable clocks. Cover identity mismatch, rejection and
revocation, offline cached boot, reconnect, invalid or superseded preparation,
corrupt content, precedence transitions, configuration revisions, command
redelivery and execution crash, Activity outage persistence, renderer failures,
recovery and safe mode, protected capture, and renderer version skew.
These tests supplement Edge system tests.

## Other Players and non-goals

Android keeps Kotlin. Android hosts Core through the platform crate
`tilecast-player-android-native` below `apps/player-android/native`.
The crate owns one process-level host, a narrow JNI bridge, Android storage
locations, and Android platform TLS trust. Kotlin keeps lifecycle, setup UI, WebView hosting, Keystore, and OS effects.
The Android host keeps these renderer-report rules. A renderer generation
identifies one WebView and is unique in the process. The host sends `connected`
only after Core answers reports, and it retries a refused `connected` within
bounds. Core ignores a repeated `connected` for the live generation, refuses a
`connected` with a lower generation than the live one, and removes the live
link only for a `disconnected` with the live generation. Core replays the
current committed presentation when it accepts `ready`. A `fault` report with a
bounded code reaches the heartbeat as `lastRendererFailure`. See
[Android development](android-development.md#renderer-ownership-and-the-core-handshake).
Shared crates never depend on the Android crate. The dependency gate checks
this direction. Production uses the native Player Core host for pairing,
Server reconciliation, manifests, offline activation, commands, and recovery;
see [Android development](android-development.md) for the completed cutover.
Kotlin supplies private stores and device facts and keeps the credential
in the Keystore. A pairing reset clears the session and preserves an enrolled
credential; Core reserves credential removal for revocation. A session that
Core begins by itself, for a rejected binding or a renewal retry, is polled at
once, the same as a session that the host requests.

Independent Players share fixtures at the rule's natural
owner. `packages/player-contracts` contains only ownerless cross-player fixtures.
The Browser Player in `apps/player-web` uses Player Runtime and
shared presentation contracts without native appliance Core; see
[Browser Player](browser-player.md) for its separate host model.
Other browser-based platforms may reuse that family after qualification.
This project does not currently build a Tizen or webOS Player.
The Windows Player (`apps/player-windows`) is the second native host: it
proves the extraction by composing the same shared crates with a WebView2
renderer instead of a second Player implementation.
It does not replace Runtime or Presentation Model, rewrite shipped migrations,
create a universal updater or IPC framework, change Player API behavior,
or relax privilege boundaries.
The macOS Player (`apps/player-macos`) is the third native host. It is in
development; see [`tilecast-macos.md`](tilecast-macos.md).
The Windows and macOS hosts share one composition crate,
`crates/webview-host`. It is a host layer, not a sixth shared Player crate:
no shared Player crate depends on it, and it calls no OS API. Each platform
supplies narrow seams (`webview_host::host`) for identity, device facts, the
renderer, capture, updates, sealing, free space, and secure opening.

A new native host needs platform composition, a renderer host, capability
providers, lifecycle, distribution, and secure media delivery. It must not need
another implementation of pairing, reconciliation, manifests, offline
selection, idempotency, Activity, recovery, or content verification. A new
platform proposal records its own platform gaps rather than reopening the Core
extraction ledger.
The macOS platform contract and its remaining work are in
[`tilecast-macos.md`](tilecast-macos.md).

## Current characterization

The baseline remains in the existing Edge tests:

| Guarantee                                                            | Evidence                                                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Edge IPC representation                                              | `edge-protocol/tests/fixtures.rs` and C IPC fixtures                                            |
| Shipped migration bytes and durability                               | `crates/player-state/tests/state.rs` and `migration_baseline.rs`                                |
| CAS corruption, pins, resume, crash reconciliation                   | `crates/player-cas` tests                                                                       |
| Pairing and identity before credentials                              | `tilecastd/tests/pairing.rs` and `edge-server` tests                                            |
| Offline playback, superseded preparation, renderer recovery, capture | `tilecastd/tests/playback.rs`, `daemon.rs`, `media_channel.rs`                                  |
| Command redelivery and restart                                       | `player-core/tests/commands.rs`, `tilecastd/tests/commands.rs`, and `playback.rs`               |
| Native schedule selection                                            | `player-core/tests/schedule_contract.rs` and shared schedule fixtures                           |
| Native manifest compatibility                                        | `player-core/tests/manifest_compatibility.rs` and the host conformance corpus                   |
| Native activation requirements and advertised support                | `player-core` unit tests for `presentation_requirements` and `ConnectedRendererProfile::within` |
| Activity outage and restart parity                                   | Core and Edge `tests/activity_parity.rs` and Activity parity fixtures                           |
| Update and migration power-loss behavior                             | `tilecast-edge-update`, `tilecast-edge-migrate`, `tilecastd/tests/updates.rs`, systemd E2E      |

The existing implementation ledger is [`tilecast-edge-next.md`](tilecast-edge-next.md).
The [native projection ownership map](records/native-projection-ownership.md)
lists the host copies of projection rules and their owners.
These tests must keep exercising the implementation after it moves.
Architecture documentation does not establish physical hardware qualification.
