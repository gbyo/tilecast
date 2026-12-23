# Android player development

Tilecast Player uses JDK 17 and the checked-in Gradle wrapper. Install the SDK, build tools, NDK and Rust toolchain required by `apps/player-android/app/build.gradle.kts` and `rust-toolchain.toml`; the Gradle file is authoritative for `minSdk`, `targetSdk`, and `compileSdk`. Compiling with a newer SDK does not raise the minimum installable Android API level. The Player has no Google Play Services dependency.

## Native Player Core host

The APK embeds a Rust host for shared Player Core. The host crate is
`tilecast-player-android-native` below `apps/player-android/native`.
It owns one process-level host, a narrow JNI bridge, Android storage
locations, and Android platform TLS trust. Kotlin owns the host lifetime
through the application-scoped `PlayerCoreHost`. Production runs Core.
Kotlin keeps setup discovery, server-address entry, OS effects, the
trusted WebView renderer, capture, and self-update installation.

Preview and Watch Live capture use the same Android window. The Player discards
a capture if the window detaches or the capture policy changes to a protected
state. On Android 10 and later, window PixelCopy waits for a new committed
frame. Older releases draw the current view tree and copy visible video surfaces
where the platform supports it.

Watch Live H.264 uses MediaCodec with an input surface. Kotlin probes the
encoders and runs the encoder thread. Core selects the profiles and validates
every access unit. See the Android encoder section of `live-streaming.md`.

Kotlin calls `PlayerCoreHost.startDrivers` to open the host and start the
Core drivers. Core keeps the pairing session and enrollment. The Keystore
keeps the device credential. The file `player-core/pairing.json` keeps the
pairing session. Neither value enters Player State, Room, logs, or status
payloads. A JNI handler on Kotlin supplies the private stores and device
facts to Core through upcalls. `beginPairing` starts a session.
`resetPairing` clears only the session. It preserves an enrolled
credential, because Core reserves removal for revocation. Core reports
`Paired` immediately on enrollment. `resetServer` clears the credential
and parks the link unbound. The binding keeps the server URL, so the next
launch re-pairs without retyping the address.

The host qualifies the content store on Android storage. The native
`cas_qualify` checklist proves verified commits, size and digest
enforcement, symlink refusal, partial resume, crash reconciliation,
pin-aware eviction, and free-space reserve behavior on real
app-private storage. The instrumented `CasQualifyDeviceTest` runs it.
It uses a scratch directory and never touches live host state.

Core owns configuration acceptance. The Android host projects the
accepted document into Runtime values for the shared Player Runtime
and platform values Kotlin applies: reliability, power, managed
kiosk, accessibility, updates, and downloads. Structure is strict
and values fall back to defaults, the way the reference player
reads them. Install persists `installed-config.json`, narrows the
content-store policy, and publishes the accepted revision to
status. A restart applies the accepted document before any network
access. The one-shot `syncConfig` reconciles against the bound
server; the server-link driver reuses the same coordinator.

Core owns manifest identity, validation, and verified preparation.
The Android host contributes its packaged renderer profile: the
declarative presentation capabilities from the shared contracts
generator, the Widget components and component presentation schemas
(2 and 3) from `widgetctl`, baseline schema 1, and the packaged
feature set. Unknown capabilities, executable external Widgets (see
[Capability definitions](#capability-definitions)), bundled web
widgets, and malformed sync or span geometry are incompatible. Player
Core skips retired plugins in cached manifests and rejects unknown
plugin kinds.

Schema 3 needs nothing from the Android host beyond advertising it.
The verified manifest reaches the Runtime projector unchanged, so the
declared `empty` policy arrives intact. The shared Runtime skips an
empty `skip-eligible` fullscreen Widget, pauses an all-empty playlist
for one lap, and leaves synchronized groups and Layout zones on their
timelines. Its `widget-empty` evidence becomes the Core Activity
`empty_content` outcome, as on Edge and Windows. The
`widget-empty-policy` conformance fixture runs these cases on the
emulator against the Chromium reference, and `widget-catalog` renders
every bundled Widget there. The
[qualification record](qualification/android-widget-schema-3.md) lists
what ran on which host and what has not run on a device.
The one-shot `syncManifest` reconciles the target, prepares its
verified content, and pins the pending manifest; the instrumented
`ManifestSyncDeviceTest` proves prepare-once, conditional refetch,
and restart persistence against a stub server.

Core drives the server link: the identity gate, the player
WebSocket with fallback heartbeats, configuration and manifest
reconciliation, and publication of the verified server. The
Android host supplies the relationship credential, the renderer
profile for preparation, the heartbeat projection, and the
activity sink. Enrollment wakes the link at once. The heartbeat
reports device facts, uptime, the packaged profile, manifest
versions, configuration state, and store usage; renderer,
website, widget, command, update, reliability, and
commissioning fields arrive with the drivers that own them.
Status publishes the link token, the reason, and the last
server contact. The instrumented `ServerLinkDeviceTest` proves
unbound idle, enrollment wake, fallback heartbeat content,
same-pass reconciliation, and connected status.

Core owns command delivery: polling, idempotency, crash
recovery, and result reporting. Pure-state commands run in the
Android host; renderer, OS, and update-installer effects cross
JNI as one `ExecutePlatformCommand` message to the Kotlin
platform executor. The last executed command is projected into
the heartbeat. The instrumented `CommandsDeviceTest` proves
acknowledge, run, and report for a state and a platform
command, JNI routing with type and payload, and execution-once
across a restart while redeliveries re-send stored results.

Before you build an APK, install the Rust toolchain from
`rust-toolchain.toml` and the Android targets from the CI workflow. Install
`cargo-ndk`:

```sh
cargo install cargo-ndk --version 4.1.2 --locked
```

The Gradle task `buildNativeCore` compiles the host crate for `arm64-v8a`,
`armeabi-v7a`, and `x86_64` and packages the libraries into the APK. It
resolves the pinned NDK from `tilecastNdkVersion` in
`app/build.gradle.kts`. If the NDK is missing, install it:

```sh
sdkmanager "ndk;29.0.14206865"
```

Unit tests do not need the native library. The host crate has its own Rust
tests:

```sh
bash scripts/ci/cargo-player-android.sh test
```

Extended validation runs `CoreHostQualification` nightly on an API 34 emulator. It includes the MediaCodec H.264 Watch Live test and the production WebView host and byte-range tests. The H.264 test skips if no encoder passes the probe; a skipped encoder test does not qualify H.264 on physical devices.
The suite starts the native host and tests enrollment, reconnect, commands,
storage, offline activation, renderer recovery, Activity, preview and Watch Live.
The artifact includes the OS fingerprint and WebView version.
`WidgetFrameDeviceTest` needs a build with external Widget execution.
Run that test separately for frame qualification. Use a disposable emulator
for the Core suite because the tests clear local Player state.

```sh
cd apps/player-android
./gradlew :app:connectedDebugAndroidTest "-Pandroid.testInstrumentationRunnerArguments.class=org.tilecast.player.core.CoreHostQualification"
```

Every bundled native library must keep 16 KB page-size compatibility. CI
checks the assembled APK. You can run the same check locally:

```sh
python3 apps/player-android/ci/check-native-alignment.py apps/player-android/app/build/outputs/apk/debug/app-debug.apk
```

If the check reports a 4 KB alignment, do not ship the APK. Fix the
toolchain flags first.

## Production cutover

Power wake requests use `NEW_TASK`, `CLEAR_TOP`, and `SINGLE_TOP` together.
An existing top `MainActivity` receives the request without a new instance.
This preserves its ViewModel when configuration applies active-hours policy.
An explicit Activity restart retains its separate restart behavior.

Core owns pairing, configuration, manifest preparation, the server link,
presence, commands, activity, renderer recovery, and capture policy.
Kotlin owns server discovery, manual address entry, window, kiosk, and
power effects, renderer hosting, frame capture, readiness reporting,
and self-update installation. `PlayerViewModel` projects Core state onto the
setup and status screens. It makes no content decisions.

The cutover deleted the legacy Kotlin brains: the player state machine,
the pairing coordinator, the manifest and configuration managers, the
schedule engine, the playback screens, the preview and live-stream
coordinators, the activity queue, the plugin bars, the fallback policy,
and the Kotlin supervision ladder. The Kotlin HTTP client keeps only
self-update metadata, status reports, and verified downloads.

Production code has no Room dependency. The legacy Room schema lives in
the `androidTest` source set. Only the legacy-import device test uses it,
to seed a pre-migration database for the native importer. The native
importer reads the legacy database file directly.

`MainActivity` shows the process-owned `WebViewCoreRenderer` view for
paired playback. A native status surface covers the view until the
runtime owns the screen. [Renderer ownership](#renderer-ownership-and-the-core-handshake)
defines when that is. Idle, disabled, unavailable, safe-mode, and off-hours
states render inside the runtime page. Capture refuses admin, maintenance,
update, and pairing screens with a named reason. Each
capture request carries its own byte budget. The background worker proves
liveness through Core. A revoked credential drops at once. The Player then
requests a new pairing code from the retained server URL.

## Renderer ownership and the Core handshake

Core drives a renderer through renderer reports. A renderer that Core did
not register shows nothing, and Core reports `Renderer disconnected` for
it. Follow these rules so a live WebView is always a registered renderer.

### Who owns what

```text
Player Core (Rust, process-level host)
    -> Android renderer adapter (WebViewCoreRenderer, process-level)
    -> trusted shared Player Runtime WebView
    -> image, video, Layout, Widget, and website surfaces

Compose (MainActivity)
    -> setup, pairing, maintenance, update, recovery,
       and the status surface over the WebView
```

- `ProcessRenderer` owns one `WebViewCoreRenderer` for the process. The
  WebView uses the application context, so it does not need an Activity.
- `PlayerCoreHost` owns the Core connection. `MainActivity` never creates,
  numbers, connects, or closes a renderer.
- An Activity only attaches. `onCreate` attaches the capture hooks with
  `ProcessRenderer.attachPresentation`, and `AndroidView` adopts the view.
  `onDestroy` detaches the hooks and releases the view only while it is
  still parented to that Activity's window. A replacement Activity keeps
  its view.
- Activity recreation, a task restart, and a warm launch reuse the same
  renderer. They do not reload the runtime.
- A renderer-process death (`onRenderProcessGone`) creates a replacement
  WebView with a new generation. This is the only reason a renderer is
  replaced, apart from the operator action **Restart display**.

Do not move renderer creation, numbering, or closing into an Activity.
`onDestroy` cannot finish asynchronous work: the coroutine scope of the
Activity is cancelled with the Activity, so a close started there can stop
before it reports `disconnected` and before it destroys the WebView.

### Generations

A generation names one WebView instance. `RendererGenerations.allocate`
gives out generations from one process-wide counter, and `RuntimeCrashPolicy`
takes every generation from it. A generation is never reused in a process.

Core keeps one live renderer link. A `disconnected` report only removes the
link when its generation equals the live one. Core refuses a `connected`
report with a generation lower than the live one and ignores a repeated
`connected` for the live generation. A late disconnect from an old renderer
therefore cannot disconnect a newer renderer.

### Registration

`RendererHandshake` makes the `connected` report durable:

1. The renderer creates the WebView and calls `begin(generation)`.
2. The handshake waits for Core. `PlayerCoreHost.awaitReady` returns when
   the native host is open. It uses no polling and no delay.
3. The handshake sends `connected(generation)`.
4. Answer `APPLIED` registers the generation. Answer `BAD_HANDLE` (Core
   not ready) retries with a bounded backoff of 50, 100, 250, 500, 1000,
   2000, and 5000 ms, then fails with `registration_core_unavailable`. Any
   other answer is a permanent protocol error: the handshake stops and fails
   with `registration_rejected_<code>`.
5. Every wait stops when the generation is no longer current.

When the runtime page reports `ready` before registration, the handshake
keeps it and sends it after registration. When Core ignores a `ready` (it
has no live link for that generation), the handshake registers again and
resends `ready`. After three attempts it fails with `ready_not_applied`.

Core replays the current committed presentation when it accepts a `ready`
report. This applies to a first renderer, a replacement renderer, and a
renderer that reconnects after Core received new content while no renderer
was connected.

### What the screen shows

`RendererHandshake.lifecycle` holds a `RendererLifecycle` with a phase and a
stable reason code. The state comes from the handshake, never from pixels:

| Phase         | Meaning                                                        |
| ------------- | -------------------------------------------------------------- |
| `STOPPED`     | No WebView exists.                                             |
| `CONNECTING`  | A WebView exists. Core has not accepted its connection.        |
| `LOADING`     | Core accepted the connection. The page has not reported ready. |
| `READY`       | The runtime reported ready and Core accepted it.               |
| `FAILED`      | Registration or the runtime document failed. See `reason`.     |
| `UNSUPPORTED` | The installed WebView cannot host the secure runtime bridge.   |

`MainActivity` keeps the WebView attached so its page can load. It covers
the view with a native status surface until the phase is `READY`. After 15
seconds in any other phase, or at once in `FAILED`, the surface names the
reason code and offers **Restart display**. The surface appears on state, not
on pixel color, so authored black content is never mistaken for a failure.

### Diagnostics

The renderer writes structured events to logcat under the tag
`TilecastRenderer`. Each event is `event=<name>` followed by `key=value`
fields. Fields hold generations, attempt counts, activation IDs, and stable
codes. They never hold credentials, URLs, headers, or page data.

| Event                                        | Meaning                                                   |
| -------------------------------------------- | --------------------------------------------------------- |
| `renderer_owner_created`                     | The process created its one renderer.                     |
| `renderer_generation_allocated`              | A handshake began for a generation.                       |
| `webview_creating`, `webview_created`        | The trusted WebView is being created or exists.           |
| `runtime_document_started`, `_finished`      | The runtime entry page loaded.                            |
| `runtime_document_failed`                    | The entry page failed. `code` is `net_<n>` or `http_<n>`. |
| `runtime_asset_failed`                       | A packaged runtime file failed to load.                   |
| `connected_sent`, `connected_result`         | `connected(N)` and the Core answer code.                  |
| `connected_retry_scheduled`                  | Core answered `BAD_HANDLE`. A retry follows.              |
| `connected_accepted`                         | Core registered the generation.                           |
| `runtime_ready_received`                     | The page reported ready.                                  |
| `ready_sent`, `ready_result`                 | `ready(N)` and the Core answer code.                      |
| `reregister_scheduled`                       | Core ignored `ready`. The handshake registers again.      |
| `activation_queued`                          | Core pushed an activation to the runtime.                 |
| `activation_accepted`, `activation_rejected` | The runtime accepted or refused the activation.           |
| `first_playback_evidence`                    | The first evidence report for an activation.              |
| `renderer_replaced`                          | A new WebView replaced a previous one.                    |
| `disconnected_sent`, `disconnected_result`   | `disconnected(N)` and the Core answer code.               |
| `disconnect_stale_ignored`                   | A disconnect for a generation that is not current.        |
| `render_process_gone`                        | The WebView render process ended.                         |
| `renderer_failed`                            | The handshake failed. `reason` is the stable code.        |

Answer codes are `0` applied, `1` ignored, `2` malformed, and `3` bad handle.

A handshake failure also reaches the server. The handshake sends a `fault`
report, Core keeps its code, and the heartbeat carries it as
`lastRendererFailure`. Tilecast Studio shows it as **Last renderer failure**
in Player health.

## Capability definitions

External plugin frames use independent grants inside the current presentation
generation. The host verifies their files before a plugin update. A refused
update retains the previous grants. A successful update replaces only plugin
grants and keeps media and Widget grants. Plugin responses deny all passive
loads. The native message listener accepts only the main Runtime frame, and
the host bootstrap runs only in the entry document. Child navigation cannot
enter the trusted Runtime tree. Android reports `plugin.external-runtime@1`
and its Runtime host sets `externalPluginFrames`. See
[external Player plugins](external-player-plugins.md) for the shared contract,
the support matrix, and the hardware runs that remain.

`apps/player-android/renderer-profile.json` is the one definition of what the
Android renderer host provides: renderer features, the baseline presentation
schema, and the `web.remote`, `widget.external-runtime`,
`plugin.external-runtime`, and `interaction.session` capabilities. The
player contracts generator turns it into `native/src/renderer_profile.rs` and
`RendererProfile.gen.kt`. Declarative presentation capabilities, Widget
components, and component presentation schemas keep their existing generated
sources; the generator refuses a component schema list in the profile.

`externalWidgetRuntime` is the external Widget frame ABI, and
`externalPluginRuntime` is the external Plugin surface ABI. Each entry has
only a name and a version. Nothing in the profile gates them. Android reports
schema 3 and `widget.external-runtime@2` where its WebView proves the
component runtime, and `plugin.external-runtime@1` where the trusted Runtime
runs. A host that cannot keep the contract must not announce the ABI.

The shared extension security corpus runs on Android through
`ExtensionSecurityCorpusTest` and `conformance/run-security.sh`. Attach one
device or emulator, build the shared Runtime, and run:

```sh
node packages/player-runtime/conformance/security.mjs --engine android --out /tmp/security
```

Device tests reach host stubs and the canary at 127.0.0.1 through
`adb reverse`. The merged manifest takes its `networkSecurityConfig` from the
`rustls-platform-verifier` AAR. Its base config refuses cleartext and overrides
`android:usesCleartextTraffic`. `app/src/debug/res/xml/network_security_config.xml`
is a copy of that file with loopback added. Update it whenever the verifier
version changes. Release builds use the library's file. There, cleartext from
WebView and the platform HTTP stack reaches only the verifier's revocation
hosts. Player Core's own Server connections are unaffected, because they do
not use the platform stack.

The run fails if the device cannot reach the canary through `adb reverse`, if
a vector reaches the canary, or if a weakened control does not leak. Extended
validation runs it on an API 34 phone emulator and an API 34 Android TV
emulator. The TV image is 32-bit x86, so that run adds the x86 Player Core with
`-PtilecastEmulatorAbis=x86`. Release builds never set that property.

The native crate prepares manifests against `profile::packaged()`. The live
renderer sends `RendererReadyReport` after its WebView proves support. That
report is the shared Runtime's own support report, kept inside a host ceiling:
the Runtime decides what it can render, and the host removes what its WebView
did not prove (the trusted Runtime, the Widget component probe, and the
external Widget runtime qualification). The ceiling and the packaged profile
are built from the definitions above, so the live renderer never advertises
more than preparation accepts. A Runtime that sends no support report gets
the ceiling itself. Two tests enforce this:
`packaged_profile_equals_the_live_report_contract` in `manifest_host.rs` and
`RendererReadyReportTest`. Both rebuild the expected report from
`renderer-profile.json`. Change a capability in the definitions, then run
`npm run player-contracts:generate`. Never edit a list in `WebViewCoreRenderer`
or `manifest_host.rs`.

## Typography

Tilecast-owned native text uses Geist. `TilecastFontFamily` and
`SignalTypography` in `ui/theme/Type.kt` are the only place a font family is
chosen. The Gradle task `syncGeistFont` copies the vendored official Geist
variable font from `apps/ios/Tilecast/Resources/Fonts/Geist-Variable.ttf` into
a generated font resource, and copies its SIL Open Font License into the APK
assets. The Android build keeps no second font binary. The app never fetches a
font, so an offline display keeps its typeface. Android 8.0 and later draw
each weight as a variation of the file. Earlier releases draw the default
weight. Glyphs that Geist does not contain fall back to the system font.

The shared Player Runtime bundles its own Geist as WOFF2 from
`@fontsource-variable/geist`, and the WebView loads it from
`https://appassets.androidplatform.net/assets/shared-runtime/fonts/`.
`TilecastTypographyTest` fails when a native style leaves Geist, when
a source file selects a platform font family, and when the packaged runtime
loses its fonts.

## Hardware qualification

Run this procedure on a physical Google TV, Android TV, or Fire TV device
after any change to the renderer, `MainActivity`, `ProcessRenderer`, or the
Core renderer protocol. Emulators do not show every WebView behavior. Use a
test organization and a screen you can change in Tilecast Studio. Keep
`adb logcat` open in a second terminal:

```sh
adb logcat -c
adb logcat -v time TilecastRenderer:I '*:S'
```

Do not skip a step that fails. Stop and record the log.

1. **Clean install.** Run `adb uninstall org.tilecast.player`, then
   `adb install -r app-debug.apk`.
2. **Launch.** Run
   `adb shell am start -W -n org.tilecast.player/.MainActivity`.
   Expect the native setup screens.
3. **Pair.** Enter the server address and approve the pairing code in Studio.
   Expect `Connecting <screen name>…`, then playback or `No content assigned`.
4. **Connected and ready.** Expect this order in the log, with the same
   generation `N`: `webview_created`, `runtime_document_finished`,
   `connected_sent`, `connected_accepted`, `runtime_ready_received`,
   `ready_sent`, `ready_result code=0`. In Studio, **Player health** shows the
   renderer as Healthy or Waiting for playback, never Disconnected.
5. **Image.** Assign an image as default content. Expect `activation_queued`,
   `activation_accepted`, and `first_playback_evidence`. The image shows.
6. **Video.** Assign a video. Expect the same events and moving video.
7. **Layout.** Assign a Layout directly. Expect the Layout on screen.
8. **Playlist zone.** Assign a Layout with a Playlist zone that holds only
   images and videos. Expect the zone to play.
9. **Hot update.** Leave the Player running. Do not touch the device. In
   Studio, change the default content from the item in step 5 to a different
   item, and change it between a Playlist, a Layout, and back.
10. **New content appears** within one server push interval (seconds). The log
    shows a new `activation_queued` with a different `activation` value and
    **no** `renderer_replaced`, `webview_creating`, or `connected_sent`.
11. **Warm start.** Run the `am start` command from step 2 again, without
    force-stop. Expect the content to stay or return at once. The log shows no
    new `webview_created`.
12. **Content remains.** Confirm the content and **Player health** are
    unchanged.
13. **Background and foreground.** Press Home, wait 30 seconds, then reopen
    Tilecast from the launcher. The content returns. No `connected_sent`
    appears.
14. **Restart the task.** Run `adb shell am force-stop org.tilecast.player`,
    then `am start`. A new process starts the generation counter again.
    Expect `Connecting…`, then the step 4 events with a small generation
    number, then content.
15. **Renderer-process recreation.** Find the WebView process
    (`adb shell ps -A | grep -i webview` or `sandboxed_process`) and run
    `adb shell kill <pid>`. Expect `render_process_gone`, then
    `renderer_replaced` with a **higher** generation, `connected_accepted`,
    `ready_result code=0`, and the content again. The app process stays alive.
16. **Network loss.** Disable the network for 60 seconds, then enable it.
    Content keeps playing from the cache. After the network returns, Studio
    shows the Player online again without a restart.
17. **No indefinite black screen.** At every step above, the screen shows
    content, the Tilecast starting surface, or the **Display unavailable**
    surface with a reason code and **Restart display**. A pure black screen
    that persists for more than 15 seconds with the Activity in the
    foreground is a failure. Record `adb logcat -d`, `adb shell dumpsys
activity top`, and the **Player health** panel.
18. **Studio matches the device.** After each step, compare **Player health**
    with the screen. A Disconnected renderer on a screen that shows content,
    or a Healthy renderer on a black screen, is a failure.

Expected status transitions in Studio for a clean launch: Awaiting player,
Online with renderer Starting, then Waiting for playback, then Healthy once
the first evidence arrives. A renderer fault shows the code from the log as
**Last renderer failure**.

## Launcher branding

The launcher artwork comes from two authoritative SVG files in
`apps/player-android/branding/source/`:

| File                    | Use                                           |
| ----------------------- | --------------------------------------------- |
| `tilecast-mark.svg`     | Standalone mark. Launcher icon and Play icon. |
| `tilecast-wordmark.svg` | Full wordmark. Android TV banner.             |

The generator reads path data from these files. It does not redraw the logo.
It only moves and scales it. To change the artwork, replace the source SVG and
run:

```sh
npm run android:branding:generate
npm run android:branding:check   # fails when generated files are out of date
```

The generator writes these files. Do not edit them by hand.

- `res/drawable/ic_launcher_foreground.xml`: the mark as a VectorDrawable.
- `res/mipmap-*dpi/ic_launcher.png`: the fallback icon for Android 6.0 to 7.1.
- `res/drawable-xhdpi/tilecast_banner.png` (320×180) and
  `res/drawable-xxhdpi/tilecast_banner.png` (480×270): the TV banner.
- `branding/play-store/tilecast-play-icon-512.png`: the Google Play icon. It is
  not part of the APK.

`res/mipmap-anydpi-v26/ic_launcher.xml` is the adaptive icon. It has a
background layer (`tilecast_signal_background`) and a foreground layer. The
same single-color foreground is also the `<monochrome>` layer. Android and OEM
launchers apply the mask and any parallax. Tilecast does not change the logo
for a launcher. Android TV does not use phone-style themed icons, so the
monochrome layer has no effect on TV today.

The mark stays inside a 52 dp circle at the center of the 108 dp layer. The
Android safe zone is a 66 dp circle, so no launcher mask can crop the mark. The
legacy icon and the Play icon show the central 72 dp of the same layers, so all
three look the same.

The default treatment is a white mark on the Tilecast dark background
(`#0E141B`, the Player background in the design system). The banner is the
white wordmark on the same background, with no tagline. The wordmark is a
product name and is not translated, so there is one banner for all locales.

To inspect the artwork under circle, squircle, and rounded-square masks, run
`node apps/player-android/branding/generate-launcher-assets.mjs --preview <dir>`.
`LauncherBrandingContractTest` fails if the manifest stops using the adaptive
`@mipmap/ic_launcher` icon or if a required resource is missing.

## Setup flow

Setup is unattended. `PlayerViewModel` drives it, and `mapPlayerState`
projects it onto `PlayerState`. Setup does these steps:

1. Setup starts when the Player has no stored credential. Core may already
   show a pairing code. Setup then does nothing.
2. If Core reports `retainedServerUrl`, setup uses that server. Core
   reports it only after the server rejected the credential.
3. Otherwise, setup browses `_tilecast._tcp` for 5 seconds. If exactly one
   server answers and phone setup is unavailable or not active, setup uses
   that server. When phone setup is available, the direct setup surface
   lists the servers for selection. If no server answers, setup searches
   again after 10 seconds. Discovery stops when Core has a pairing session
   or renews it.
4. Setup reads the public identity of the server without a credential. It
   checks the product, the API version, and that pairing is enabled.
5. Setup asks Core for a pairing code. The pairing screen shows the code,
   the QR code, the server, and an HTTP warning for a local HTTP address.
   No separate confirmation screen is shown.
6. After approval, Core enrolls and playback starts. No local step follows.

A failure from a typed address stays on the address screen with a message.
Any other failure retries with `ReconnectBackoff`. The error screen shows
the countdown. The identity-mismatch screen is the only screen that waits
for a person. It needs an explicit reset.

Manual entry calls `ServerUrlPolicy.withDefaultScheme` before
`ServerUrlPolicy.normalize`. A bare private-network or `.local` address gets
`http://`. Any other bare address gets `https://`. An address with a scheme
is not changed, so HTTPS is never downgraded. The shared fixture in
`packages/player-contracts` still defines `normalize`.

### Remote control rules

- Each screen requests initial focus on its primary control with
  `rememberInitialFocus`. The pairing screen requests no focus, so a stray
  OK press does not discard the code.
- Text input uses `TvTextField`. Up and Down leave the field, OK opens the
  on-screen keyboard, and the keyboard action key submits. A plain
  `OutlinedTextField` keeps D-pad focus on a TV, and a remote cannot reach
  the next control.
- Every setup screen uses `SetupScaffold`. It shows the setup step, and
  a footer with the Player version, the device model, and the display
  IPv4 address.
- Native icons come from Lucide, the icon set that Studio uses, through
  `com.composables:icons-lucide-android`. Add an icon to `TvIcons`. An
  icon never replaces the text of a status.
- `MainActivity.dispatchKeyEvent` watches the maintenance sequence (Back,
  Back, Up, Down, OK) before any view gets the key. The playback WebView
  consumes D-pad and Back keys, so `onKeyDown` cannot see the sequence.

### Readiness reporting

`CommissioningController` reports readiness facts and blocks nothing. The
heartbeat sends `commissioningState` `complete` after the first enrollment
of the screen, `commissioningStep` `automatic`, and a `selfTestResult` that
the current facts give. Accessibility Control and the install permission
are optional. The maintenance menu opens their Android settings unless the `managed_kiosk.allow_settings_during_admin` policy is false. See
[Reliability and power](reliability-and-power.md#unattended-setup-and-readiness).

### Emulator verification

Use a Google TV or Android TV system image. The emulator reaches the host
at `10.0.2.2`. Multicast does not cross the emulator network, so enter
`10.0.2.2:<port>` on the address screen. Verify these items with remote
keys only (`adb shell input keyevent`):

- first launch, manual address entry, pairing, approval, and playback
- a restart that returns to playback without setup
- a server restart that reconnects
- a revocation that shows a new code without input, and re-approval
- a server with a different installation ID at the same address, which
  shows the identity-mismatch screen and does not show a code

Emulator tests cannot prove firmware foreground launch after boot,
physical-TV wake and standby, or vendor installer behavior.
`BOOT_COMPLETED` and `LOCKED_BOOT_COMPLETED` recovery state is stored in
device-protected preferences. Watchdog crash history is stored separately
from the activity, so process recreation does not reset escalation.

```sh
cd apps/player-android
./gradlew testDebugUnitTest lintDebug assembleDebug
```

The debug APK is `app/build/outputs/apk/debug/app-debug.apk`. Build an unsigned, optimized release artifact with `./gradlew assembleRelease`. For distribution, configure a release keystore through local Gradle properties or CI secrets. Never commit a keystore, alias password, or store password.

The single `org.tilecast.player` application ID is suitable for Play Store and direct APK distribution. Do not introduce Fire TV or Google TV variants unless a future store requirement cannot be handled through resources or manifest metadata.

The shared Player Runtime is the only presentation implementation. Playlists, Widgets (including V2 components), and Layouts play in the trusted Player Runtime WebView through generic references plus a projection context. Websites and YouTube use the `host-view` remote-web capability. The Runtime asks the host to create a surface. The host shows that surface in its own WebView above the Runtime view. The player keeps no Compose renderer and no Media3 dependency. The player skips unsupported entries in ordinary playlists. It keeps the other entries playing and reports the unsupported content. It does not start reliability recovery. A synchronized group stops if any entry cannot render. It must keep one shared timeline for all screens. Tickers and countdown bars project inside the runtime page. Core drives website data clearing through the renderer command channel. The website navigation policy stays host-owned. `RemoteWebLayer` (`runtime/RemoteWebLayer.kt`) creates one isolated WebView for each surface that `RemoteWebHostManager.Tracker` holds. A remote WebView never receives the trusted Runtime bridge. The layer places each WebView at the viewport that the Runtime sends. It reports `loaded`, `stream-ready`, `navigation-blocked`, `failed`, `media-ended`, and `process-terminated` to the Runtime. `RemoteWebNavigationPolicy` limits main-frame navigation to the allowed hosts, on the default port for the scheme, without user information. `YouTubeEmbed` builds the host-owned YouTube wrapper document from validated tokens only. Website credentials remain out of scope.

The Website WebView uses `MATCH_PARENT` for width and height inside the Runtime
viewport. This lets WebView calculate CSS percentage heights from the viewport.

The Android bridge collects device metadata for each Core request. It reports the current display width and height after an orientation change without restarting Core.

Calendar Sources project inside the shared runtime from sanitized manifest data. The Player does not fetch ICS, receive feed URLs, or use WebView for calendar content. Manifest validation bounds event counts and text before activation. Cached manifest startup preserves last-known-good prepared events.

RSS, Atom, JSON, and CSV Sources use manifest v8 and project inside the shared runtime. The Player validates provider, presentation, record count, and text/value bounds before activation. It never fetches feed/data URLs, executes expressions, or routes structured Sources through WebView. Prepared records live in the verified cached manifest, so offline startup uses the same last-known-good data.

Manifest v9 adds Clock, Date, QR Code, and Ticker Apps, which project inside the shared runtime. Structured date selection runs locally against the configured IANA timezone and uses calendar arithmetic rather than 24-hour durations. The Player reevaluates while running and after process restart. `empty`, `hide`, `fallback_text`, and `next_available` do not silently reuse an old record. `last_known_good` is an explicit administrator choice.

Layout schema v1 is validated at the shared contract and Player Core boundary before activation. Layouts travel to the shared runtime as references. Groups are structural and never inject markup. Canvas coordinates scale uniformly into landscape or portrait display bounds.

Unit tests cover URL policy, Core-to-UI state mapping, player-generated identity, secure-storage abstractions, and reconnect backoff. Core owns pairing enrollment, revocation, and scheduling, and the Rust tests cover them. Instrumented tests require an emulator or device:

The old Room database and Kotlin schedule engine are migration inputs, not current playback authorities. The native importer accepts the legacy database using the documented binding and integrity checks. Player Core owns offline manifest and scheduling policy; shared fixtures keep Server selection and Player behavior compatible.

Offline recovery verification should activate a Download-policy playlist, stop Tilecast or disconnect the network, force-stop and reopen the application, and confirm playback resumes. Stream-policy items are intentionally skipped while unavailable.

```sh
adb devices
./gradlew connectedDebugAndroidTest
```

Websites render through the trusted shared Player Runtime WebView and its host-owned navigation and isolation rules. Validate the remote-web layer on supported devices: viewport placement in multi-zone Layouts, exact-host policy, TLS failure, HTTP errors, D-pad focus, mute and visibility, YouTube playback, process termination, and installed WebView versions. Player Core accepts effective configuration revisions independently from manifests; platform adapters apply OS effects.

The effective configuration is authoritative for every setting the Android
Player advertises. Cache limits, free-space reserve, download concurrency and
thresholds, manifest/status intervals, website timeout/cookie/reload policy,
reliability limits, safe mode, playback defaults, branding, power/display
policy, and screen-location reporting are validated before application. A
configuration revision reschedules affected timers and updates supervisors;
`clearOnRestart` is evaluated only at process startup: the first installed
configuration decides it, and the clear is sent to the first ready renderer
before the first activation. A failed delivery retries on the next ready
renderer, and a later revision never starts a clear. Display-control-only
schedules are not assignable to Android screens until Android reports the
required display capability.

Cached manifests, configuration, downloads, and playback checkpoints carry
the installation ID, screen ID, and normalized server URL. A replacement
installation or screen assignment quarantines incompatible state. Cached
assets are accepted only after their expected SHA-256 and size verify, and an
APK installer selects the exact persisted release/artifact/path rather than
the newest staged file.

Production Player release signing is free and independent of app stores. Preserve one permanent Android keystore and a separate Ed25519 manifest key. Gradle reads signing values only from local environment variables, and `scripts/build-player-release.sh` fails closed when any secret is missing. See [player-updates.md](player-updates.md). Emulator/debug builds do not validate production-key replacement.

Manifest v12 adds the common typed Data Source contract and native Countdown, Metric, Cards, and Weather renderers. This Player accepts both v11 and v12. Release version code 22 or later before assigning v12 presentations. Studio blocks assignments when any target screen in the assignment reports an older or unknown Player version.

Manifest v13 adds the provider-neutral data document, declarative native interpreter, and constrained web descriptor host. The Player reports presentation schema 1, versioned native capabilities, web runtime version 1, and its bundle limit in heartbeat metadata. Validation enforces dataset, nesting, node, repeat, animation, URL, and capability bounds before activation. V11/v12 remain readable for cached startup and staged rollout.

Player 0.14.9 (version code 33) accepts manifest v14 and adds opt-in visual crossfades. Only playlist entries adjacent to a `crossfade` transition use a compositable video texture. `none` and `fade` retain the existing video surface path. Layout items aggregate first-frame readiness from their visible playlist, Widget, website, and media placements before releasing the outgoing item. Crossfade is visual only, so outgoing audio is muted at the item boundary.

Capability revision 2 adds actual line/bar/donut drawing, downloaded asset images, built-in status icons, target progress, repeat indexes, numeric/date conditions, and multi-series time data. Chart and image content must remain within manifest verification and offline cache policy.
