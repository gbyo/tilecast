# Browser Player architecture

Browser Player is available in Tilecast 1.7 without an experimental opt-in.
See [Implementation status](#implementation-status) for test evidence and remaining
coverage. Hardware and browser API limits still apply.

## Ownership

| Layer                    | Responsibility                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| Server                   | Screen identity, browser sessions, recovery, manifests, configuration, scheduling authority |
| Browser Host             | Browser lifecycle, networking, verified local content, authentication, capabilities         |
| Player Runtime           | Visual presentation and playback                                                            |
| Presentation Model       | Pure shared presentation decisions                                                          |
| Presentation resolver    | Pure shared lookup of the selected content, its exact media, and the Runtime messages       |
| Player Core              | Native durable orchestration and offline scheduling                                         |
| Future browser extension | Optional providers for additional host capabilities                                         |

`apps/player-web` must not become a TypeScript clone of `player-core`.
The Browser Host installs `TilecastRuntimeHostV1` before the production Runtime starts.
It must load the same Runtime artifact as native hosts.
It must not import Studio application code.

## Presentation resolution

The Server selects the content for a Browser Player. The Host copies that selection.
The Host does not evaluate schedules, takeovers, or active hours.
The shared presentation resolver in `@tilecast/player-runtime/projection` is a pure function.
It does no I/O and has no knowledge of the Host that calls it.
It is not a schedule engine. It compares no times and ranks nothing.

The Host supplies these inputs:

- the verified manifest and the accepted Player configuration;
- the Server selection and the corrected Server instant;
- the Server `nextEvaluationAt` boundary;
- the live Runtime support report.

Resolution has two steps:

1. `planPresentation` names the selected playlist or Layout. It returns the exact resource closure, compatibility, selection facts, and `validUntil`.
2. `realizePresentation` returns the Runtime presentation, projection context, and plugin snapshot. The Host first authorizes a media binding for every required resource.

The resource closure comes from the Runtime projector itself.
The resolver runs the projector with placeholder bindings and collects the placeholders it emits.
Playlist media, Layout media, Widget media, Website fallback images, the branding logo, and plugin media enter the closure only when the presentation uses them.
The closure cannot differ from what the Runtime requests.

`validUntil` is the first instant at which an availability window changes or the Server must select again.
The Host plans again at that instant.

Status surfaces, branded copy, Website defaults, and playback defaults come from the accepted Player configuration through the same resolver.
The Host supplies only its own connection wording.
Behavior follows Runtime capabilities. It never follows a platform name.
`scripts/ci/browser-player-architecture.test.mjs` fails when `apps/player-web` makes a presentation decision or when the Runtime branches on a host name.

## Media authorization

Runtime consumes host-authorized media bindings.
The compatibility projector rejects a missing binding.
Runtime does not construct a native media URL for plugin surfaces.
An optional host resolver supports native activation-bound media protocols.
Other hosts supply explicit bindings in each plugin snapshot.
The native media handler remains the authorization authority for its protocol.

Browser Player downloads each complete object to an OPFS partial file.
It checks the expected size and SHA-256 before publication.
IndexedDB records the verified object only after publication completes.
A crash can leave an orphan object but cannot authorize unverified bytes.
Startup reconciliation must remove partial and orphan objects.
The active activation pins every required object.
Eviction removes only unpinned objects in deterministic order.
The media layer validates an activation grant before it serves bytes.
It serves a single byte range from a complete verified local object.
It rejects invalid ranges with `416`.
It never publishes a network `206` as a complete object.

## Authentication boundary

Browser Player must use an independent HttpOnly session cookie.
Each slot has its own cookie name under the `__Host-tilecast_player_` prefix.
HTTP requests select the slot with `X-Tilecast-Player-Slot`.
The WebSocket uses the non-secret `browserSlot` query parameter.
The Server checks that the selected session belongs to the requested slot.
It must not use Studio sessions or store permanent bearer credentials in JavaScript storage.
Each installation keeps a non-extractable P-256 private key in IndexedDB.
The Server verifies a single-use challenge before session renewal.
The challenge response contains `nonce`, `message`, and `expiresAt`.
The device key signs the exact `message`:
`tilecast-browser-player-v1:<slotId>:<bindingId>:<nonce>`.
The Server rebuilds this message from the slot, the binding, and the nonce.
It never accepts signing text from the client.
The Host also refuses to sign a message that names another slot or binding.
A signature over the nonce alone is not valid.
Enrollment can commit while its response is lost.
The browser then has a key but no saved slot or binding.
Before it requests a new pairing code, the Host sends its registration to `POST /api/v1/player/browser/binding`.
The Server returns the `slotId` and `bindingId` of the active binding for that installation ID and public key.
The response contains no session.
The Host then does the challenge and renewal above, which needs the device key.
The endpoint returns `401` when no active binding matches.
The managed launch fragment contains a recovery capability for one Screen.
The bootstrap removes the fragment before it parses the secret.
It must keep the secret in memory only.
Recovery replaces the active binding epoch and invalidates previous bindings.
Cookie `Path` is not a security boundary.

## Browser lifecycle and offline behavior

The Browser Host holds an exclusive Web Lock for the active slot.
A second tab must not connect as a Player.
Hidden, frozen, unreconciled, or revoked instances cannot report meaningful playback evidence.
A wall-clock or monotonic-clock discontinuity requires reconciliation and a new timing anchor.
After a clock change or resume, the Host samples Server time on the manifest
request. It updates active hours, Activity, Widgets and Plugins even when
the selection and manifest revision stay the same. For a single Screen,
the Runtime keeps the video and its grants when only the offset changes.
Timer delay alone does not establish a clock discontinuity.

### Display Groups

The Runtime uses the group epoch for direct assignments. For a schedule,
takeover or Quick Present, it uses the start time of the selected occurrence.
The Host supplies the corrected clock offset. After a clock change or
resume, it sends the timeline again. A Plugin revision alone keeps the
timeline and media grants. An invalid anchor gives an unavailable state.
Span uses the manifest viewport, canvas and Server video variants.

For qualification, measure video frame times on both panels after a late
start. The proposed limit for the 95th percentile is 100 ms. Measure
physical display skew separately on each supported device combination.

### Startup and offline cold start

Five facts decide whether the Host may show content and report playback.
The Host keeps them separate:

| Fact                        | Meaning                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------- |
| `serverBindingConfirmed`    | The Server accepted this installation, slot, and binding since the last discontinuity.      |
| `selectionCurrent`          | The Host reconciled with the Server selection since the last discontinuity.                 |
| `localActivationAuthorized` | The committed activation matches the Server, slot, and binding, and every resource matches. |
| `runtimeActivationAccepted` | The Runtime accepted the activation that the Host sent last.                                |
| `foregroundEligible`        | The page is visible and not frozen.                                                         |

Startup order is the same online and offline:

1. Acquire the slot Web Lock.
2. Load the saved browser identity.
3. Revalidate the last committed activation. The Host hashes every resource again.
4. Start the exact shared Runtime and send the restored activation.
5. Contact the Server. Check the installation identity. Authenticate, renew, or recover the binding.
6. Reconcile the manifest, the configuration, and the Server selection.
7. Prepare and atomically activate newer content when needed.

If the Server is unreachable, the Host stops at step 4.
The Runtime continues the last fully prepared activation.
The Host follows prepared Server decisions when their start time arrives.
The Host does not report meaningful playback evidence.
It retries step 5 after 2 seconds, then after longer intervals up to 15 seconds.
A browser `online` event or a visible page ends the wait at once.

When the Server answers, the Host acts on the answer:

- An installation identity that changed, a revoked binding, or a replaced binding removes the local activation, its grants, and its pins.
- A disabled Screen stops local playback. The Host keeps the stored content.
- A current binding leads to reconciliation with the Server selection.

A restored activation must match the saved server installation, slot, and binding.
One missing, resized, or corrupt resource discards the whole activation.
If no valid activation exists, the Host shows the connection surface.

### Prepared Server decisions

The Server can include upcoming selections in the next 24 hours. It uses
the current selection snapshot and the same schedule, override and takeover
rules. It evaluates at most 64 boundaries for one request. A denser
schedule gets a shorter forecast that ends at the last boundary it
evaluated, never an estimate past it. Native Players walk the same
schedules offline, and `packages/manifest-schema/schedule-forecast-fixtures.json`
holds timelines that the Server forecast, Player Core and the Browser Host
must all reproduce or accept.
The Host checks the manifest version, interval order and time limits.
It uses the Runtime planner to split intervals at availability changes,
with a maximum of 128 prepared intervals. Content validity and the end of
the forecast are never extended.

Preparation is incremental. The Host first works out the longest run of
intervals whose objects fit in the cache beside the active content, and
then prepares them in order. A download that fails, or a poll that runs out
of time, keeps the intervals already prepared. The next poll after the
connection returns resumes from the first unprepared interval and does not
fetch a verified object again.

The Host pins the required objects after it verifies them. It grants access
only when the selected interval starts. The active and future objects must
fit in the cache together. A failed preparation keeps the active content.
At startup and during an outage, the Host can activate the current interval
with the same grant transaction as an online selection. It checks the
objects again before activation. A missing object, an expired forecast or
an invalid clock prevents a switch. The last verified activation continues
until the Server supplies a new decision. Active hours still apply.

## Local media

Browser Player prepares only the resource closure of the selected activation.
It does not download unrelated manifest assets.
Each object has one full SHA-256 check when it is downloaded and committed.
A page load rehashes the active objects once, at restoration.
A Range request does not hash the object again.
It checks the object metadata and stored size, then reads only the requested bytes.
Serving a range costs time in proportion to the bytes served.

Trust has four levels:

1. Stored metadata says the object is verified.
2. Restoration or commit verified the bytes in this page load. This marks the grants trusted.
3. A live, trusted activation grant authorizes the service worker request.
4. The Range request reads the requested bytes.

Metadata without bytes, or with a different size, invalidates the object.
Bytes without metadata are removed during reconciliation.
The periodic check includes media, Widget frames and Plugin frames.
A missing or resized object invalidates all grants for that activation.
The Host must prepare a full activation before it can report playback again.
A Plugin update checks the retained resources and the cache limit before
it commits the new snapshot and clock offset.

## Sandbox frames

Browser Player prepares each Widget frame like other objects.
It downloads the frame document, checks size and SHA-256, and pins the bytes.
Activation mints one frame grant per frame, separate from media grants.
A media grant never serves the frame route, and a frame grant never serves media.
The grant usage is fixed when the grant is minted.

The Runtime navigates a bare iframe to the grant URL.
A service worker never sees a sandboxed iframe navigation, so the sandbox attribute would bypass the verified store.
The served frame response carries the `sandbox` directive instead.
The document runs at an opaque origin and completes the production handshake.
The shell policy allows frame navigations only to `<host>/player/widget-frame/`.
The Server builds this `frame-src` source from the request host.
A frame therefore cannot navigate itself to another origin or to another path on this origin.
Navigations carry no client, so the grant capability and its active-trusted state authorize them.

A service worker never controls a sandboxed document.
A request that a frame makes goes to the network, not to the verified store.
The host therefore sets `externalFrameMedia: "blob"`.
The Runtime reads each granted media URI in its own document, through the worker and the client authorization roundtrip.
The bridge carries the bytes to the frame, and the frame loads them from an object URL of its own document.
The frame response policy allows only `data:` and `blob:` for images, media, and fonts.
The worker refuses every media read from a frame client.
See [Widget sandbox spike](records/widget-sandbox-spike.md) for the measured behavior.

### External Plugin surfaces

The Browser Player reports `plugin.external-runtime@1` while a service worker controls the page.
See [External Player plugins](external-player-plugins.md) for the surface ABI.
The shared projection lists the frames of the valid external Plugin entries in the plan.
An entry is valid at the plan instant only if the Runtime accepts it.
Its download path must be the frame route of its own package and contribution.
The host downloads each frame with the device credential, checks size and SHA-256, and pins the bytes.
Activation mints one Plugin frame grant for each frame, below `/player/plugin-frame/`.
A Plugin frame grant serves only that route.
A Widget frame grant or a media grant never serves it.
The worker serves a Plugin frame with the external Plugin response policy from `@tilecast/package-sdk/player-frame`.
That policy denies all image, media, and font sources.
The shell `frame-src` allows the Plugin route beside the Widget route.
The Runtime navigates a bare iframe to the grant, as for a Widget frame (`externalFrameSandbox: "response"`).
The host resolves the stored route path to an absolute URI when it sends the plugin snapshot to the Runtime.

A manifest revision can change only the plugin snapshot.
The host then follows the Player Core rule for a plugin-only refresh.
The manifest must be equal except for `plugins`, `manifestVersion`, `generatedAt`, and `serverTime`.
The configuration revision, the selection, and the media and Widget frame requirements must be equal.
The presentation, realized with the active grants, must equal the active presentation.
The host then keeps the activation ID, the generation, the presentation, and the media and Widget frame grants.
It sends only the plugins message.
A Plugin frame that did not change keeps its grant URI, so the Runtime keeps the mounted frame and sends it the new state.
A removed surface loses its grant and its pin in the same transaction.
The stored activation holds the new plugin snapshot, so an offline restart shows it.
Any other change makes a new activation.

## Installation identity

Each managed Browser Player has its own install manifest at `/player/<slot>/manifest.webmanifest`.
Its `id`, `start_url`, and `scope` are the stable slot route `/player/<slot>/`.
An installed Browser Player reopens as the same Screen.
The slot ID is not secret.
The recovery capability is never part of the start URL.
It remains in the one-time launch fragment, and the Host removes it before it parses it.
The unmanaged `/player/` route keeps its own manifest and identity.

### Visitor sessions

The Host sets the `interaction` capability of the Runtime. The media of each
page that a visitor can open is part of the resource closure, so navigation
needs no request.

`visitor-hold.ts` applies the rule that Player Core uses
([Visitor sessions](player-core.md#visitor-sessions)). A new Server decision
and a prepared decision wait while a visitor uses the screen, for one session
and for at most its limit. These changes do not wait: a takeover, a Quick
Present, the end of either, a new Player configuration, a clock correction,
media that is no longer available, the end of an item in a Playlist that the
visitor can open, and a plugin-only change. The rest policy
runs independently, so active hours end on time.

A change that waits is not downloaded until the session ends. The Host then
fetches the current Server decision and activates it.

## Capabilities

`apps/player-web/capabilities.json` is the one source of this matrix.
`node scripts/generate-browser-capabilities.mjs` generates the Host, server, Studio, and these tables from it.
`npm run player-contracts:check` fails when a generated file is stale.

<!-- browser-capabilities:start -->

| Capability                                | Browser Player v1 | Detail                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Image and video playback                  | Supported         | The shared Player Runtime plays them.                                                                                                                                                                                                                                                                                |
| Playlists and transitions                 | Supported         | The shared Player Runtime advances items and runs transitions.                                                                                                                                                                                                                                                       |
| Layouts                                   | Supported         | Layout zones render in the shared Player Runtime.                                                                                                                                                                                                                                                                    |
| Widgets                                   | Supported         | Widgets and Widget components render in the shared Player Runtime.                                                                                                                                                                                                                                                   |
| Content schedules chosen by the server    | Supported         | The server selects the content. The Browser Player does not rank schedules.                                                                                                                                                                                                                                          |
| Takeovers                                 | Supported         | The server selects a Takeover like any other content.                                                                                                                                                                                                                                                                |
| Active hours and rest                     | Supported         | The shared active-hours policy runs in the browser, including while the server is unreachable. The browser shows the rest surface. It does not power off the display.                                                                                                                                                |
| Last verified content offline             | Supported         | The last completely prepared activation continues while the server is unreachable.                                                                                                                                                                                                                                   |
| Choosing future content schedules offline | Conditional       | The browser can follow up to 24 hours of Server decisions if it has verified and stored the required content.                                                                                                                                                                                                        |
| Persistent media cache                    | Conditional       | Supported when the browser grants persistent storage. Otherwise the browser can remove downloaded content.                                                                                                                                                                                                           |
| Activity and proof of play                | Supported         | The Browser Player reports the same Activity events as other Players. It keeps them in a durable local queue until the server accepts them.                                                                                                                                                                          |
| Identify, retry, skip, sync and reload    | Supported         | The Browser Player runs the commands listed under Commands.                                                                                                                                                                                                                                                          |
| Installed app                             | Supported         | Chrome and Microsoft Edge can install each Browser Player as its own app.                                                                                                                                                                                                                                            |
| Synchronized playback                     | Conditional       | Display Groups require a foreground tab and a valid Server playback time. Span video requires prepared panels.                                                                                                                                                                                                       |
| Watch Live and screenshots                | Conditional       | Needs the Tilecast Browser Companion, with capture turned on at the player each time the page loads. Watch Live uses H.264 at up to 960x540, or 1280x720 with a qualifying hardware encoder, otherwise MJPEG.                                                                                                        |
| Websites and YouTube                      | Conditional       | Each surface is a sandboxed frame that can go only to its approved hosts. The disabled and first-party cookie policies need credentialless frames, which Chrome and Microsoft Edge provide. The Player refuses a custom user agent and a scroll position. YouTube uses the IFrame Player API from an isolated frame. |
| Display control (CEC and DDC)             | Not supported     | A web page cannot control the display.                                                                                                                                                                                                                                                                               |
| Device restart                            | Not supported     | A web page cannot restart the device.                                                                                                                                                                                                                                                                                |
| Player updates                            | Not applicable    | The server supplies the Browser Player. Update targeting excludes it.                                                                                                                                                                                                                                                |
| Operating system network setup            | Not supported     | A web page cannot change the network.                                                                                                                                                                                                                                                                                |

<!-- browser-capabilities:end -->

## Commands

A Browser Player runs only the command types in this table.
The server refuses every other command type for a Browser Screen.
Studio offers only these command types for a Browser Screen.

<!-- browser-commands:start -->

| Command                                       | Detail                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `sync_now` (Sync now)                         | Refreshes the manifest, the configuration and the server selection.                                                                         |
| `resynchronize_player` (Resynchronize Player) | Refreshes the manifest, the configuration and the server selection, as Sync now does.                                                       |
| `reload_playback` (Reload playback)           | Activates the current content again from the start.                                                                                         |
| `disable_playback` (Disable playback)         | Shows the disabled surface instead of content until playback is enabled again, after a reload too. A Takeover or Quick Present still shows. |
| `enable_playback` (Enable playback)           | Plays the selected content again after playback was disabled.                                                                               |
| `identify_screen` (Identify screen)           | Shows the Screen name through the shared Runtime.                                                                                           |
| `retry_current_item` (Retry current item)     | Asks the shared Runtime to restart the item on screen.                                                                                      |
| `skip_current_item` (Skip current item)       | Advances to the next item only during independent playback.                                                                                 |
| `clear_media_cache` (Clear media cache)       | Removes cached media that the current content and its prepared schedule do not need.                                                        |
| `run_player_self_test` (Run self-test)        | Checks local storage, the media cache, the Runtime, the Server connection and the configuration.                                            |
| `restart_player_process` (Restart Player)     | Reports the result, then loads the Player page again.                                                                                       |

<!-- browser-commands:end -->

`restart_player_process` stores its result and reports it before the page loads again.
If the report fails, the page loads again and reports the stored result after the reload.
`clear_media_cache` removes only objects that no activation and no preparation pins.
The current activation and its prepared agenda pin their objects.
`run_player_self_test` reports the same parts and states as the native self-test: `state`, `cache`, `renderer`, `server` and `config`.
`disable_playback` stores the disable for the binding that received it, durably, before it reports `playback_disabled`.
The page then shows the shared disabled surface, and so does every later load of the page, until `enable_playback`.
As in Player Core's activation gate, rest outside active hours outranks the disable, and a Takeover or Quick Present still plays.
The heartbeat reports `playbackDisabled`, and the playback state `disabled` while the surface shows.
A different binding starts enabled.

A Browser Player refuses the remaining native commands with `unsupported_command`, for these reasons:

- `clear_website_data`: Website frames are other origins, and a page cannot clear another origin's storage.
- `recreate_renderer`, `recreate_playback_session` and `restart_activity`: the Runtime runs in the Player page itself, so only a page load recreates it, which is `restart_player_process`.
- `retry_player_recovery` and `exit_safe_mode`: the Browser Player has no native recovery ladder or safe mode to retry or leave.
- `install_player_update`: the service worker updates the page; there is no native package to install.

## Validation

`apps/player-web` has its own continuous integration lane, `Browser Player`.
It installs the whole workspace, because the production Runtime declares its own build dependencies.
It runs unit tests, builds the exact Runtime and the Host, and runs Chromium end-to-end tests against the real Go server and PostgreSQL.
The end-to-end tests cover authentication, replaced and revoked bindings, single ownership, media preparation, service worker range responses, a browser restart while the Server is stopped, and Runtime output for each representative presentation.
`npm run test:e2e:frames` covers verified frame grants separately: the production worker build serves two grants, two bare navigations complete the handshake under the production shell policy, and an ungranted capability answers 404.
The same command runs the shared external extension security corpus (`security.spec.ts`) and writes its evidence to `e2e/frames/test-results/extension-security-browser.json`.
That run mounts the shared Widget through the production sandbox executor and the shared Plugin surface through the production surface host.
It checks containment, a state update to the same Plugin frame, a second surface that navigates itself, and a weakened-policy control for each frame kind.
Set `TC_BROWSER_CHANNELS=chrome,msedge` to run the frame specs also in the installed Google Chrome and Microsoft Edge.
Each channel writes its own evidence file, for example `extension-security-browser-msedge.json`.
CI runs all three.
The Activity tests read proof of play back from the Server.
They cover an image playlist, a video that ends by itself, a manual skip, and a Layout that a takeover replaces.
A Go test verifies a WebCrypto signature from `apps/server/internal/devices/testdata/browser_webcrypto_golden.json`.
Regenerate it with `node apps/player-web/scripts/generate-webcrypto-golden.mjs`.

The Runtime reports its first evidence while it handles a presentation.
The Host must tell the proof tracker what it presents before it sends the presentation to the Runtime.
If the order is reversed, the tracker drops the first `item-started` report and the first item has no recorded play.

## Player socket

The Host opens one Player socket for its binding after the Server accepts its session.
The socket does not depend on the Browser Companion or on capture.
While the socket is open, the Screen status is `online`.
Watch Live sends its frames on this socket, but it does not open or close the socket.
The Host polls the Server every 10 seconds, with or without the socket.
A Server nudge makes the Host poll sooner.

When the socket closes, the Host connects again after 1, 2, 5, 15, then 30 seconds.
Each delay changes by up to 20 percent at random, so Players do not all connect at the same time after a Server restart.
A browser cannot read why a WebSocket upgrade failed.
Thus, after three attempts that do not open, or a close with code 1008, the socket waits.
It tries again only after the Server accepts an HTTP request from the Host.
When the Server refuses the session, the Host closes the socket and does not connect again.
A new binding gets a new socket.
When the page resumes or the browser comes online again, the Host connects at once.
The socket closes on `pagehide`.

## Progress and telemetry

The Host uses the progress rule of Player Core, `packages/player-contracts/fixtures/progress-evidence.json`.
Player Core and the Browser Player run this file in their tests.
Only evidence for the presented activation counts.
Liveness reports count only for content that has no better signal.
An empty Widget and a Layout zone declaration never count.
A heartbeat, an open socket, a timer, or a successful request is not progress.
The Host counts evidence only while the page is visible, not frozen, authorized, and anchored to the Server clock.
A new activation starts with no progress.

Each minute, the Host puts one sample for `POST /api/v1/player/telemetry` in a queue.
The sample has `lastMeaningfulProgressAt`, the renderer state, the current item, storage values, and the time with and without the socket.
Playback in a hidden or frozen page counts as stalled time.
The queue keeps the 15 newest samples while the Server is not available.
A sample that the Server refuses as not valid is discarded.
A new binding discards the queue.

## Capture

Previews and Watch Live read the presented pixels of the Player tab only.
Capture starts automatically when Chrome permits it, but can stop after three automatic grant attempts. A person must open the Companion popup on that tab one time, because Chrome gives a tab stream only after a person invokes the extension. The Companion continues capture after a same-origin reload. After the tab closes or the browser restarts, a person must open the popup again ([Browser Companion architecture](browser-companion.md)).
The stream is video only. It never includes browser chrome, another tab, or audio.

The capture gate sees each message that the Host sends to the Runtime, before the Runtime shows it.
It uses the protected states of Player Core: setup, pairing, safe mode, an external presentation, and the identify overlay.
While a protected state shows, the Player captures nothing.

A timer alone does not prove that the pixels are clean.
The capture source records when each frame was taken, from the `captureTime` that `requestVideoFrameCallback` gives.
After a protected state ends, the Player reads a frame only when it was taken after that end and the settle time of one second is over.
A stream that was requested after that end also qualifies, because no frame is older than the request that opened its stream.
The arrival time of a frame proves nothing, because a stalled capture pipeline can deliver an old frame late.
A browser that reports no capture time therefore captures nothing after a protected state until the person disconnects and reconnects the Companion to obtain a newer stream.
Before the source has a frame, it proves nothing and the Player waits.

Each capture keeps the authority of the moment the Player read the pixels: the gate epoch and the stream generation.
The gate epoch changes when a protected state or the identify overlay starts, and when the Host stops.
The stream generation changes when a stream starts or stops.
The Player checks this authority again after it encodes a still, immediately before the upload, and before it sends each Watch Live frame.
If the authority changed, the Player discards the result.

The Host ends capture and tells the Companion why when:

- the Server gives it a different binding (`binding_replaced`);
- the Server refuses its session (`session_ended`);
- the page stops.

A new grant after a binding replacement or session termination needs the person again. A same-origin reload is an exception: the new document's handshake attempts to obtain a new grant automatically.
Stills are at most 960x540 and 500 KiB. See [Live streaming](live-streaming.md) for Watch Live.

## Origin and extensions

Only trusted bundled first-party runtime plugins may execute in the Player origin.
Untrusted marketplace or custom plugin JavaScript must not execute as trusted top-level code there.
Future runtime extensions need isolated execution or a separate origin.
The Player aggregates a small capability-provider registry: each provider describes its current capability set and invokes typed operations, the heartbeat repeats the merged set, and persistent commands outside the static matrix route through the registry when a provider covers them.
The optional Tilecast Browser Companion extension contributes additional providers after an explicit per-origin grant.
Runtime behavior must not depend on a platform name or extension presence flag.
Capture and Watch Live need the Browser Companion and a capture grant that a person gives at the player.
See [Browser Companion architecture](browser-companion.md) and [Player capabilities](player-capabilities.md).

## Implementation status

Implemented. Unit tests cover each item. Chromium end-to-end tests cover authentication, enrollment, offline restart, activation, and Activity:

- The Host, the shared resolver, and the verified store.
- Browser sessions, key challenges, managed slots, recovery, ordinary pairing enrollment, and current Server selection.
- The typed commands in the command table, with at-most-once execution.
- Activity and proof of play, with a durable outbox and the shared session tracker.
- Active hours and rest, with the policy saved with each activation.
- Lifecycle facts, the capability matrix, and Studio diagnostics.
- One Player socket for each binding, independent of the Companion and of capture.
- Telemetry samples with `lastMeaningfulProgressAt` and the renderer state.
- Websites and YouTube.

Remaining validation coverage:

- Full lifecycle and reliability coverage on recorded Chrome and Microsoft Edge versions. The Browser Player CI lane runs branded browser extension security and video continuity tests.
- Lifecycle and reliability behavior in a real browser: a hidden page, a frozen page, wake lock, fullscreen, storage eviction, and a clock change.
- Command end-to-end cases: duplicate delivery, a lost result, a replaced binding, and an offline Player.
- Active hours, staged service worker updates, and long video playback.

Tilecast 1.7 enables Browser Player and its implemented features by default.
Remaining validation work is test coverage, not a feature enablement condition.
Runtime requirements such as a controlling service worker and a user-granted capture stream still apply.
Browser screens remain outside native update targets.
