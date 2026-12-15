# External Player plugins

Installation review shows the verified surface set and priority tier for each
executable contribution. Descriptor bytes must match the authenticated OCI
layer. An operator with restricted screen access must control both previous and new target definitions
to replace configuration or disable an instance.

Android uses an independent plugin frame grant set for each presentation
generation. The adapter stages verified files before delivery and commits
grants after the narrow update succeeds. Media and Widget grants stay active.
The response policy follows the frame kind. The native message listener
accepts only the main Runtime document. Native capability reporting remains
a separate qualification gate.

External Plugin API 2 is separate from the bundled plugin APIs.
An external package contributes a local `tilecast.plugin.json` descriptor.
The Server gives the contribution a qualified identity.
The descriptor must declare `playerManifest: true`.
It declares one to seven surface slots and one tier.
It cannot name Go, React, or arbitrary executable entrypoints.
External API 1 plugin rows remain inert.

## Verified frame

The fixed Player bundle path is `runtime/index.js` inside the contribution.
The bundle assigns `window.__tilecastExternalPlugin`.
The package SDK builds the external surface bootstrap.
The Server uses the generated template in
`apps/server/internal/extensions/sandbox/plugin_frame.gen.go`.
Run `npm run packages:generate` to update it.

The Server escapes inline script closers before assembly.
It calculates the SHA-256 and exact byte size of the complete document.
The document has the same byte limit as an external Widget frame.
The manifest names these bytes, not an arbitrary URL or bundle import.

Production catalog rebuilds and frame delivery read executable bytes directly
from authenticated OCI content layers.
The read calculates the digest from the same stream that supplies the bytes.
A changed extraction cache cannot change the authenticated frame.
The reader rejects links, duplicate files, invalid paths, excess expansion,
excess file count, and an invalid content digest.
Wasm module cache misses use this reader too.

`GET` and `HEAD /api/v1/player/packages/{packageId}/plugins/{pluginId}/frame`
require a device credential.
Unknown packages, inert contributions, and missing frames return
`package_plugin_unavailable` with status 404.
The response supports ETags and byte ranges.
The host must apply the response sandbox when it serves verified bytes to
its renderer.

The authoritative response policy grants only scripts and inline styles.
It denies images, media, fonts, network, workers, objects, forms, and base URLs.
It grants no same-origin access, popups, or top navigation.
Hosts must refuse frame navigation outside the verified grant.
Untrusted frame code must never receive a native bridge or a device credential.

## State service

The package requests `plugin-runtime.state@1`.
The host derives the package ID, artifact digest, and execution epoch.
Guest JSON cannot supply or replace these values.
Every operation checks ownership of the named qualified contribution.
It requires an active external API 2 descriptor with `playerManifest: true`.
The check and mutation hold the package lifecycle fence.

| Operation   | Context            | Behavior                                        |
| ----------- | ------------------ | ----------------------------------------------- |
| `get`       | Studio, background | Read configuration and last published state.    |
| `configure` | Studio             | Save enabled state, configuration, and targets. |
| `publish`   | Studio, background | Publish expiring Player state.                  |
| `clear`     | Studio, background | Clear Player state and keep configuration.      |

`configure` takes `contributionId`, `enabled`, `configuration`, `targets`, and
`expectedConfigurationRevision`.
An unconfigured contribution has revision zero.
A changed configuration increments the host-owned revision.
The operation requires the `plugins.manage` and `screen.assign` capabilities.
The target check also enforces the account's screen access.
The Server records an operator audit event without the configuration body.
It clears the previous Player state.
It invalidates the union of old and new targets.
An identical configuration produces no revision or audit event.

`publish` takes `contributionId`, `configurationRevision`, `state`, and
`validUntil`.
The revision must match current configuration.
The contribution must be enabled.
The state must be an object with at most 16 KiB of canonical JSON.
It may have at most sixteen nested levels and 2048 values.
Numbers must be finite and must not use exponent notation.
A stored state that is no longer valid removes only its own entry from the manifest.
The deadline must be after the Server clock and at most five minutes ahead.
Only current target screens with the reported external surface capability
receive a manifest invalidation.
Unsupported Players receive no entry or state-driven revision.
An identical state and deadline produce no revision.
Publication does not record an operator configuration event.

`clear` takes `contributionId` and `configurationRevision`.
It invalidates current targets only when state exists.
Package removal deletes configuration and state through the installation
foreign key.
An update keeps configuration.
State from a different descriptor definition version is not projected.

## Targets

`targets.resolve@2/resolve` takes the target definition directly.
It returns resolved `screenIds` in stable order.
The definition has `mode`, `screenIds`, `groupIds`, and `locationIds`.
Mode is either `all` with no IDs or `selected` with a nonempty union.
There are at most 1000 selected targets.
IDs must be valid, unique, current organization targets.
Empty selection never means all.

`targets.resolve@2/options` is Studio-only.
It takes `kind` (`screen`, `group`, or `location`), `search`, `page`, and
`pageSize`.
Search has at most 100 bytes.
The default page size is fifty; the maximum is one hundred.
The response contains only target IDs, names, kind, pagination, and
`canSelectAll`.
An account with restricted screen access cannot select all.
Its group and location options require a direct matching scope grant.
Its screen options use the canonical account scope predicate.
This prevents a selected directory target from acquiring unauthorized future
members.

The bundled screen/group target host shares the core targeting implementation.
Its version 1 empty-selection-means-none contract does not change.
Group membership mutations already invalidate affected screens.
A screen location change now invalidates that screen in the same transaction.

## Player manifest and surface ABI

The generic Player capability is `plugin.external-runtime@1`.
Only a Player that reports it receives external entries.
Such a Player receives manifest schema 20 even when the plugin array is empty.
Adding the first surface can then use the plugin-only refresh path.
Older Players keep their existing manifest contract.

An entry uses `type: external_plugin` and `version: 1`.
Its `id` equals its qualified `package.contributionId`.
It carries `definitionVersion`, verified package identity and frame claim,
declared `runtime.surfaces` and `runtime.tier`, bounded `state`, and
`validUntil`.
The frame claim has `sha256`, `fileSize`, and authenticated `downloadPath`.
It carries no configuration, targets, private storage, or operator facts.

Native projection preserves a validated external entry as Runtime data.
It does not resolve the entry through the bundled `plugin.<type>` registry.
Player Core identifies the external entry for all native hosts.
Frame verification and the independent renderer channel remain mandatory.
This routing rule does not grant or report the generic capability.

The frame bridge protocol is `tilecast.plugin.surface/1`.
The attach token is a random 128-bit URL fragment.
The parent accepts one hello from the exact opaque frame window.
It transfers one MessageChannel port with a separate random nonce.
Further messages use that port, nonce, and increasing input revision.
One bridge message may have at most 32 KiB.
The parent must bound message rate and structure.
The shared Runtime permits a burst of twenty-four messages and refills twelve
messages per second. JSON has at most sixteen nested levels and 2048 values.
The Runtime closes a frame that exceeds a message bound.
It must retire the port on navigation, removal, replacement, or disposal.

The definition supplies `update(state, context, bridge)`.
It may supply `grant(value, context, bridge)` and `dispose()`.
`bridge.now()` uses the corrected Tilecast clock.
`bridge.claim(claim)` requests one declared slot; null releases it.
The host owns tier, arbitration, geometry, z-order, visibility, expiry, motion,
and wake state.
Expiry has its own corrected-clock timer; it does not wait for a periodic tick.
The Runtime retains one frame per instance across public-state changes.
It changes its host-owned container geometry without moving the frame node.
A previously accepted claim has a maximum 500 ms handoff on an input change.
A current-revision reply renews or releases it. More inputs cannot extend an
unanswered claim. This permits a short exit animation without a stale holder.
The frame cannot claim a different tier or an undeclared surface.
Native preparation must verify and pin each frame before accepting a pending
manifest.
Plugin frame grants must not replace presentation media grants.
See [Player Core](player-core.md) for plugin-only revision proof.

## Compatibility and qualification

Package API 4 is required for realtime jobs.
The external descriptor and surface ABI have independent versions.
The package compatibility range must require the first coordinated Tilecast
release that contains all required host support.
Do not infer this version from a development build or a platform version file.
Native hosts must not report the capability before they implement the complete
verification, grant, navigation, and sandbox contract.

`plugin.external-runtime@1` is the external Plugin surface ABI.
`widget.external-runtime@2` is the external Widget frame ABI.
They are separate capabilities. A Player that reports one does not support the
other. The Server checks `plugin.external-runtime` only.

### Support matrix

| Player     | Frame routing and grants | Reports `plugin.external-runtime@1` | State                                                      |
| ---------- | ------------------------ | ----------------------------------- | ---------------------------------------------------------- |
| Edge (WPE) | Implemented              | Yes                                 | Enabled. Software and WPE qualification passed. See below. |
| Windows    | Implemented              | Yes                                 | Enabled. WebView2 security corpus passed. See below.       |
| Android    | Implemented              | Yes                                 | Enabled. WebView security corpus on emulators. See below.  |
| Browser    | Implemented              | Yes, under a service worker         | Experimental. Chromium corpus run passed. See below.       |

A host that does not implement the complete contract fails closed. It does not
set `externalPluginFrames` in its Runtime host capabilities, and its heartbeat
does not include `plugin.external-runtime`. The Server then sends it no
external entry and no state-driven revision.
`packages/player-runtime/src/host/external-support.test.ts` checks that the
Windows and Android hosts announce the ABI from their own host sources.

### Edge enablement

The packaged WPE bridge (`apps/edge/renderer-wpe/web/tilecast-bridge.js`) sets
`externalPluginFrames: true`. The shared Runtime then announces
`plugin.external-runtime@1` in its support report. The Edge heartbeat reports
the same capability from `EXTERNAL_PLUGIN_RUNTIME_CAPABILITY` and
`EXTERNAL_PLUGIN_RUNTIME_VERSION`. These three places change together.
Unit tests pin each one, and the WPE test below runs the packaged Runtime
without any test-time change.

The WPE surface test (`apps/edge/renderer-wpe/ci/run-e2e.sh external-plugin`)
uses the assembled production Runtime. It fails if the bridge does not enable
the ABI or if the heartbeat does not report it. It runs twice: with an ordinary
playlist and with a synchronized group playlist. Each run checks these results:

- The Server frame is fetched with the device credential, verified, and
  pinned.
- Real WPE draws the surface. The parent DOM and the native bridge are not
  reachable from the frame.
- No request reaches the network canary.
- A state change reaches the same frame. It does not fetch the frame again.
- A corrupt replacement is refused and the last verified surface stays.
- Removal clears only the plugin surface.
- Through every step, the presentation generation and the number of
  activations do not change, the video item does not restart, and the video
  keeps progressing on its own timeline. The synchronized run starts the video
  inside the second half of its timeline, so a reset would show.
- A surface that tries to navigate or reload itself fails closed. The Runtime,
  the presentation, and the video stay in place.

The `playback.rs` scenario
`external_plugin_surface_changes_leave_synchronized_video_playback_untouched`
checks the daemon side of the same change sequence with the real
synchronization machinery. It checks that the activation, generation, current
item, timeline anchor, and presentation grants do not change. It also checks
that the plugin frame grant differs from every presentation grant.

`test-frame-navigation` checks, in a real engine, that a frame cannot load the
trusted Runtime or another grant, and that a reload is refused. It has a
negative control.

### What this does not qualify

The WPE lane builds with `TILECAST_ALLOW_UNSANDBOXED_WEBKIT=ON` because its
container cannot create user namespaces. It does not prove the WebKit process
sandbox. The release workflow runs the production sandbox check
(`apps/edge/release/run-sandbox-check.sh`) on the finished Edge tree. That
check runs the self-test with the sandbox on. The production-configuration
checks in `run-e2e.sh external-plugin-production` run the surface scenario with
a renderer built without the opt-out.

Physical display hardware and DRM output are a separate qualification. It is a
manual canary on one Edge screen after the coordinated release exists.

### Browser enablement

The Browser host sets `externalPluginFrames` while a service worker controls
the page, the same condition as for Widget frames. The heartbeat reports the
Runtime support, so it includes `plugin.external-runtime@1` only then. See
[Browser Player](browser-player.md#external-plugin-surfaces) for preparation,
grants, and the plugin-only refresh.

`apps/player-web/e2e/frames/security.spec.ts` runs the shared Plugin surface
from the shared security corpus in Chromium. It uses the production service
worker, the production surface host, and the production shell policy. It
checks these results:

- The worker serves the verified frame from its Plugin grant with the Plugin
  response policy, and the surface claims its slot only after the probe
  found no escape.
- No request reaches the canary.
- A state change reaches the same frame document.
- A second surface that navigates itself is retired. The first surface keeps
  its slot and the page stays on the Player.
- The same bytes with a weakened meta policy and header leak to the canary.

Unit tests cover the grant kinds, the Plugin response policy, the plugin-only
refresh, the removal of a surface, and the refusal of a refresh when the
active activation changed. The Browser Player is experimental. The `Browser
Player` CI lane runs the adapter in Playwright Chromium, Google Chrome stable,
and Microsoft Edge stable on Linux, and writes one evidence file for each. Google
Chrome 158 on macOS also passed locally. The Browser Player continuity test
installs a bundled overlay through the Server, changes its message, and
removes it while a video plays. It checks the video element, playback time,
media grant, and activation across each revision and a clock change.
An installed external package still needs this playback check with
an ordinary playlist and a synchronized group playlist.

### Windows and Android enablement

Tilecast 1.7 enables external Plugin surfaces on Windows and Android. Each
host uses the same verification, grant, navigation, and sandbox contract as
Edge. Hardware qualification does not gate the enablement. The sections below
keep the software evidence apart from the hardware runs that remain.

Windows sets `externalPluginFrames: true` in its Runtime host capabilities
(`crates/webview-host/src/presentation.rs`). Its packaged profile and its
heartbeat include `plugin.external-runtime@1`. The WebView2 `tcwidget`
handler serves a Plugin frame only from its Plugin grant, with the Plugin
response policy. The navigation guard refuses a frame navigation.

Android adds `externalPluginRuntime` to
`apps/player-android/renderer-profile.json`. The generator writes it into the
Rust packaged profile and the Kotlin ready report. The Runtime install script
in `HostChannel.kt` sets `externalPluginFrames: true`. `TcWidgetBridge`
serves a Plugin frame with the Plugin response policy, which denies image,
media, and font sources. `TrustedRuntimeWebView` refuses a subframe
navigation to anything other than a frame grant.

The shared extension security corpus runs on both hosts through the
production delivery path:

- Windows: `packages/player-runtime/conformance/security.mjs --engine
webview2` in the `ci-windows.yml` security job. It passed 114 cases on
  Windows Server 2025 (build 26100) and Windows 11 on ARM (build 26200) with
  WebView2 158.0.4370.61.
- Android: `security.mjs --engine android` in the Extended validation
  `extension-security` job, on an API 34 phone emulator and an API 34 Android
  TV emulator. `PluginFrameDeviceTest` in the Core host qualification job runs
  a Plugin surface through production Player Core. It covers the credentialed
  frame fetch, the grant, the claim, a silent canary, the credential kept out
  of the page, and clearing. An external entry is valid for at most five
  minutes, and the test keeps its entry inside that window.

The corpus covers checks 2, 3, and 6 of the list below. The other checks are
automated on Edge only.

1. The host verifies, pins, and shows the Server frame that it fetched with the
   device credential.
2. The frame cannot reach the parent DOM, the native bridge, or the network. A
   network canary receives no request.
3. A state change reaches the same frame without a new fetch of the frame.
4. The host refuses a corrupt replacement and keeps the last verified surface.
5. Removal clears only the plugin surface.
6. A surface that tries to navigate or reload itself fails closed. The Runtime,
   the presentation, and the video stay in place.
7. Through checks 3 to 6, the presentation generation and the activation count
   do not change, and a video item does not restart. Run the checks with an
   ordinary playlist and with a synchronized group playlist.
8. The plugin frame grant differs from every presentation media grant.

Hardware qualification that remains:

- Windows 10: GitHub has no hosted Windows 10 runner. Run the corpus and the
  checks above on one Windows 10 22H2 host with the WebView2 Runtime that it
  updates to.
- Android TV or Google TV: run the corpus and the checks on one physical
  device with the WebView version that it ships.
- Fire TV: run the corpus and the checks on one Fire TV device with its
  Amazon WebView.

Record each hardware run in this section. A failure on a device is a defect to
fix in the host. It is not a reason to remove the capability.

## Relation to Plugin API v2

Bundled [Plugin API v2](plugin-api-v2.md) does not change this ABI. The
external descriptor, the frame, the bridge, and `plugin.external-runtime@1`
stay as they are. `plugin.host@2` and `plugin.external-runtime@1` are
independent capabilities.

A future external API can map its reviewed grants onto the v2 service
vocabulary. Installation review would show the `name@version` services that a
contribution requests. The frame bridge would expose only the granted
services, each with its own bounded message contract. Native services are
never granted to external packages.
