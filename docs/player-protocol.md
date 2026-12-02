# Player pairing and connection protocol

The bootstrap identity endpoint is public and returns only the product identifier, permanent installation ID, organization name, API version, and whether pairing is enabled. A configured player verifies the installation ID before sending any stored device credential. A native Player repeats this check during the session: see [Identity changes during a session](device-credential-security.md#identity-changes-during-a-session).

## Presentation capability reports

A heartbeat that omits all presentation capability fields keeps the last report.
An explicit empty schema list or capability map clears that part of the report.
A reduced WebSocket status must not clear the stored presentation capabilities.

## Website URL variables (`web.remote` 3)

A Player that reports `webRuntimeVersion` 3 can expand URL variables in a Website.
A Website that sets `urlTemplatesEnabled` requires `web.remote` 3.
A Website that does not set it requires `web.remote` 1 and its URL is never changed.

The compiled `web` descriptor carries `url`, `urlTemplatesEnabled`, and `dataSourceId`.
The raw Widget configuration is not in a v13 manifest.
A Player expands the variables when it shows the item, from the manifest `screenId`, its own clock, and the Data Sources in the manifest.

The variables are `{screen.id}`, `{date}`, `{time}`, `{datetime}`, `{data.FIELD}`, `{data.FIELD:N}`, `{data.values}`, and `{data.json}`.
A Player expands them only inside query parameter values.
It percent-encodes each value like `encodeURIComponent`.
It refuses to load the page if a variable is unknown, a value is missing, a placeholder is in the host, path, fragment, or a parameter name, or the result is longer than 2,048 characters.
A Player that cannot apply a Data Source date selection must refuse `{data.*}` variables for that source.
Do not choose a different record than the other Players choose.

Clock variables use the Player's local time.
The Player expands them when the Website surface starts, not when it projects the Playlist.

## Pairing

1. The player reads `GET /api/v1/system/identity`.
2. It creates a pairing session with device metadata and the expected installation ID.
3. The server returns a six-character visible code, a separate private poll secret, an expiry, and an approval URL.
4. An authenticated Owner or Administrator resolves the visible code, reviews the metadata, and approves or rejects it.
5. The player polls with `Authorization: Pairing <poll-secret>`. The visible code cannot poll.
6. The first approved poll atomically marks the session claimed and returns a one-time enrollment token.
7. The player exchanges that token once. The server creates `tc_device_<public-id>.<secret>`, stores only the secret hash, clears the enrollment-token hash, and returns the credential once.
8. The player stores the credential with Android Keystore and removes all temporary pairing secrets.

Pairing sessions expire after ten minutes. The Player does not compare the `expiresAt` value to its own clock. It records the time it received the session and expires the session after the lifetime that `expiresAt` minus `serverTime` gives, so a wrong device clock does not shorten the session. Codes use an unambiguous alphabet and are compared through indexed SHA-256 hashes. Expired records are marked during pairing activity and may be removed by later maintenance.

### Approval URL

The approval URL has this form: `/screens/pair/<code>?installation=<uuid>`. The installation ID is non-secret context. It lets Studio match a scanned QR code to the active installation. The URL carries no poll secret, no enrollment token, and no device credential.

The Player shows the visible code and the approval URL as a QR code. The visible code stays the manual fallback. The QR code never replaces it.

Studio extracts the code from a scanned QR code and resolves it against the active Tilecast Server. Studio never loads the scanned URL. A QR code from the same installation resolves even when its origin differs from the configured address, for example a LAN address against a public hostname. A QR code from another installation cannot trigger a pairing lookup.

### Pairing recovery

The player installation UUID remains stable across upgrades and is used to recognize a previously paired screen. Studio shows the existing screen name and requires the deliberate **Repair and replace credential** action when that screen still has an active credential. Approval records the authorization but does not revoke the old credential. Only a successful one-time enrollment creates the replacement credential and revokes the previous active credentials in the same database transaction. The existing screen ID, assignments, groups, schedules, policies, and history remain unchanged.

### Screen replacement

Hardware replacement is a separate approval mode from pairing recovery. Studio can select **Replace hardware for an existing screen** for a new player installation. The server records the target logical screen ID in the pairing session but leaves its name, location, Display Group membership and geometry, assignments, schedules, policies, scopes, and snapshots untouched. The target screen is updated with the new physical metadata only during successful one-time enrollment.

The new credential is inserted before the old credential is retired. The hardware update, history transition, old-credential revocation, and enrollment-token consumption commit together; any failure rolls back the whole replacement and leaves the old player usable. `screen_player_history` stores the installation ID, platform, version, hardware metadata, pairing time, retirement time, and reason. Credential repair continues to use the stable player installation UUID and does not create a hardware-replacement history row.

Only the latest pending or approved pairing session for a player installation is actionable. Player Core stores its session ID, private poll secret, visible code, expiry, and polling interval in its private pairing file. Core resumes that session after activity or process recreation and clears it after enrollment or expiry. A stored device credential is attempted first and is cleared only after an authenticated endpoint confirms that it is invalid or revoked.

### Revocation recovery

After the server rejects a device credential, the binding keeps the server URL. The credential state becomes `rejected`. The Android host reports that URL as `retainedServerUrl` in its status. It never reports the credential.

The Player then creates a new pairing session against the same server and shows the new code. It does not search the network again. An Owner or Administrator approves the code to restore the screen. When Core creates a session by itself, it polls that session at once, as it does after an explicit request.

An explicit reset sets the credential state to `none`. The Player then searches for a server again.

## Authenticated connection

Browser Player uses a separate Secure, HttpOnly, SameSite Strict session cookie.
Browser enrollment consumes the ordinary pairing token in the same transaction as device-key registration.
It never returns a permanent bearer credential to JavaScript.
A single-use P-256 device-key challenge can restore a lost session cookie.
Managed recovery advances the binding epoch and invalidates older bindings.
Browser cookie requests require the same HTTPS origin.
They reach the shared Player handlers only through an explicit route allowlist.
They cannot authorize Studio, native updates, capture, or platform provisioning.
See [Browser Player architecture](browser-player.md).

Player endpoints accept `Authorization: Bearer <device-credential>`. Dashboard cookies are never accepted. `/api/v1/player/socket` uses protocol version 1 and supports `player.hello`, `player.status`, `server.ping`, and `player.pong`. The `server.ping` `timestamp` is RFC 3339 with sub-second precision (servers before this change sent whole seconds), so a player can sample its clock offset from it. `/api/v1/player/heartbeat` is the lower-frequency fallback.

The same authenticated socket carries bounded binary `TCLS` version 1 frames
only while Studio holds an ephemeral live-stream lease. The fixed header is
magic plus version, session UUID, capture time in Unix milliseconds, unsigned
width and height, followed by a JPEG of at most 100 KiB. The server accepts a
frame only for the socket's own screen and its current in-memory session.
Frames never enter the preview, snapshot, Activity, audit, or backup paths.
See [Ephemeral live streaming](live-streaming.md).

Authenticated `player.status` messages and HTTP heartbeats share the same contact and Activity derivation path. The server records socket contact even when optional status metadata cannot be decoded or validated, while rejecting that metadata and logging only the error, screen ID, and invalid field names. A bad optional field therefore cannot leave an active Player with a stale `lastContactAt`, and it cannot silently bypass uptime measurement. Replacing a socket also uses connection-scoped cleanup, so the old socket cannot mark the replacement as disconnected.

### Heartbeat identifier contract

Presentation capability fields are optional in reduced status reports.
An omitted capability array or map keeps its previous value.
An explicit empty array or map clears that value.
Omitting the full presentation capability block also keeps the stored
Runtime version and bundle limit.

Every identifier field in a heartbeat (`currentItemId`, `currentAssetId`, `currentPlaylistId`, `currentScheduleId`, `currentWebsiteAssetId`, `currentWidgetId`, `activeTakeoverId`, `assignedPlaylistId`, `lastCommandId`, `currentUpdateDeploymentId`) is a UUID. A player that has no valid UUID for one of them omits the field; it must never send a synthetic renderer key such as `layout-<uuid>`, and the server never accepts a non-UUID string in a UUID field. Renderer-local keys belong in bounded string telemetry (`POST /api/v1/player/telemetry` carries `currentItemId` as free text), not in the heartbeat contract. Tilecast Player for Linux validates each identifier before assigning it, logs the omission at debug level, and translates the synthetic key of a directly assigned Layout back to that Layout's UUID.

Server-side handling is deliberately asymmetric. A malformed **optional playback identifier** — the eight fields listed first above — is dropped, named in the warning log, and returned in `data.ignoredFields`; the rest of the heartbeat is then processed normally. This exists because the same message carries the lifecycle facts that settle a self-update (`playerVersion`, `playerVersionCode`, `lastHealthyPlaybackAt`, `playbackState`, `safeMode`), and one unusable telemetry field must not strand a deployment on a healthy screen. A malformed **required, deployment, command, or credential-bearing** field still rejects the whole heartbeat: `currentUpdateDeploymentId` or `lastCommandId` with an unreadable value would misattribute an update or a command result. Dropped values are recorded as absent, never coerced or substituted.

Render-progress measurements belong to the bounded telemetry snapshot, not the
strict heartbeat document. Players report item start time as `itemStartedAt`
and progress, stall, expected-motion, and renderer-response measurements through
`POST /api/v1/player/telemetry`. The heartbeat carries liveness and supported
device status; adding telemetry-only keys to it makes the strict HTTP fallback
reject the full heartbeat.

Edge reports renderer recovery facts in the heartbeat: `recoveryLevel` and
`recoveryCount` (the recovery-ladder position), `lastRendererFailure` (the
categorized Core rejection token), `rendererRestartCount` with
`lastRendererRestartAt` and `lastRendererRestartReason`, and `safeModeReason`
while in safe mode. Each is omitted when unknown. The server stores them in
`screen_player_status` and derives one `playerHealth` presentation for Studio
from connection state, player status, and the telemetry snapshot. A new
heartbeat field ships server-first: the strict HTTP fallback rejects a
heartbeat with unknown fields, so the server accepts a field before any
player sends it.

Edge also reports stream-backed video: the `media-streaming` presentation
capability and the activation's `streamBackedAssetCount`, the number of
videos playing through origin range reads without a complete local copy.
A count of zero is known-empty; omission means a player that never reports
it. The server persists the count and passes it through `playerHealth`.
A `download`-policy video that does not fit the store fails preparation
with `media_cache_too_small` in `lastSynchronizationError`; it never
falls back to streaming.

Stored renderer failures do not override intentional `sleep`, `disabled`, or
`idle` playback in `playerHealth`. Active recovery and current renderer
telemetry keep their priority. The reliability response retains the last
renderer failure as a diagnostic fact.

### Release family

A heartbeat may carry `playerFamily` (`android`, `electron-linux`, `edge`, `windows`, `browser`, or a future identifier matching `^[a-z][a-z0-9-]{0,31}# Player pairing and connection protocol

The bootstrap identity endpoint is public and returns only the product identifier, permanent installation ID, organization name, API version, and whether pairing is enabled. A configured player verifies the installation ID before sending any stored device credential. A native Player repeats this check during the session: see [Identity changes during a session](device-credential-security.md#identity-changes-during-a-session).

## Presentation capability reports

A heartbeat that omits all presentation capability fields keeps the last report.
An explicit empty schema list or capability map clears that part of the report.
A reduced WebSocket status must not clear the stored presentation capabilities.

## Website URL variables (`web.remote` 3)

A Player that reports `webRuntimeVersion` 3 can expand URL variables in a Website.
A Website that sets `urlTemplatesEnabled` requires `web.remote` 3.
A Website that does not set it requires `web.remote` 1 and its URL is never changed.

The compiled `web` descriptor carries `url`, `urlTemplatesEnabled`, and `dataSourceId`.
The raw Widget configuration is not in a v13 manifest.
A Player expands the variables when it shows the item, from the manifest `screenId`, its own clock, and the Data Sources in the manifest.

The variables are `{screen.id}`, `{date}`, `{time}`, `{datetime}`, `{data.FIELD}`, `{data.FIELD:N}`, `{data.values}`, and `{data.json}`.
A Player expands them only inside query parameter values.
It percent-encodes each value like `encodeURIComponent`.
It refuses to load the page if a variable is unknown, a value is missing, a placeholder is in the host, path, fragment, or a parameter name, or the result is longer than 2,048 characters.
A Player that cannot apply a Data Source date selection must refuse `{data.*}` variables for that source.
Do not choose a different record than the other Players choose.

Clock variables use the Player's local time.
The Player expands them when the Website surface starts, not when it projects the Playlist.

## Pairing

1. The player reads `GET /api/v1/system/identity`.
2. It creates a pairing session with device metadata and the expected installation ID.
3. The server returns a six-character visible code, a separate private poll secret, an expiry, and an approval URL.
4. An authenticated Owner or Administrator resolves the visible code, reviews the metadata, and approves or rejects it.
5. The player polls with `Authorization: Pairing <poll-secret>`. The visible code cannot poll.
6. The first approved poll atomically marks the session claimed and returns a one-time enrollment token.
7. The player exchanges that token once. The server creates `tc_device_<public-id>.<secret>`, stores only the secret hash, clears the enrollment-token hash, and returns the credential once.
8. The player stores the credential with Android Keystore and removes all temporary pairing secrets.

Pairing sessions expire after ten minutes. Codes use an unambiguous alphabet and are compared through indexed SHA-256 hashes. Expired records are marked during pairing activity and may be removed by later maintenance.

### Approval URL

The approval URL has this form: `/screens/pair/<code>?installation=<uuid>`. The installation ID is non-secret context. It lets Studio match a scanned QR code to the active installation. The URL carries no poll secret, no enrollment token, and no device credential.

The Player shows the visible code and the approval URL as a QR code. The visible code stays the manual fallback. The QR code never replaces it.

Studio extracts the code from a scanned QR code and resolves it against the active Tilecast Server. Studio never loads the scanned URL. A QR code from the same installation resolves even when its origin differs from the configured address, for example a LAN address against a public hostname. A QR code from another installation cannot trigger a pairing lookup.

### Pairing recovery

The player installation UUID remains stable across upgrades and is used to recognize a previously paired screen. Studio shows the existing screen name and requires the deliberate **Repair and replace credential** action when that screen still has an active credential. Approval records the authorization but does not revoke the old credential. Only a successful one-time enrollment creates the replacement credential and revokes the previous active credentials in the same database transaction. The existing screen ID, assignments, groups, schedules, policies, and history remain unchanged.

### Screen replacement

Hardware replacement is a separate approval mode from pairing recovery. Studio can select **Replace hardware for an existing screen** for a new player installation. The server records the target logical screen ID in the pairing session but leaves its name, location, Display Group membership and geometry, assignments, schedules, policies, scopes, and snapshots untouched. The target screen is updated with the new physical metadata only during successful one-time enrollment.

The new credential is inserted before the old credential is retired. The hardware update, history transition, old-credential revocation, and enrollment-token consumption commit together; any failure rolls back the whole replacement and leaves the old player usable. `screen_player_history` stores the installation ID, platform, version, hardware metadata, pairing time, retirement time, and reason. Credential repair continues to use the stable player installation UUID and does not create a hardware-replacement history row.

Only the latest pending or approved pairing session for a player installation is actionable. Player Core stores its session ID, private poll secret, visible code, expiry, and polling interval in its private pairing file. Core resumes that session after activity or process recreation and clears it after enrollment or expiry. A stored device credential is attempted first and is cleared only after an authenticated endpoint confirms that it is invalid or revoked.

### Revocation recovery

After the server rejects a device credential, the binding keeps the server URL. The credential state becomes `rejected`. The Android host reports that URL as `retainedServerUrl` in its status. It never reports the credential.

The Player then creates a new pairing session against the same server and shows the new code. It does not search the network again. An Owner or Administrator approves the code to restore the screen. When Core creates a session by itself, it polls that session at once, as it does after an explicit request.

An explicit reset sets the credential state to `none`. The Player then searches for a server again.

## Authenticated connection

Browser Player uses a separate Secure, HttpOnly, SameSite Strict session cookie.
Browser enrollment consumes the ordinary pairing token in the same transaction as device-key registration.
It never returns a permanent bearer credential to JavaScript.
A single-use P-256 device-key challenge can restore a lost session cookie.
Managed recovery advances the binding epoch and invalidates older bindings.
Browser cookie requests require the same HTTPS origin.
They reach the shared Player handlers only through an explicit route allowlist.
They cannot authorize Studio, native updates, capture, or platform provisioning.
See [Browser Player architecture](browser-player.md).

Player endpoints accept `Authorization: Bearer <device-credential>`. Dashboard cookies are never accepted. `/api/v1/player/socket` uses protocol version 1 and supports `player.hello`, `player.status`, `server.ping`, and `player.pong`. The `server.ping` `timestamp` is RFC 3339 with sub-second precision (servers before this change sent whole seconds), so a player can sample its clock offset from it. `/api/v1/player/heartbeat` is the lower-frequency fallback.

The same authenticated socket carries bounded binary `TCLS` version 1 frames
only while Studio holds an ephemeral live-stream lease. The fixed header is
magic plus version, session UUID, capture time in Unix milliseconds, unsigned
width and height, followed by a JPEG of at most 100 KiB. The server accepts a
frame only for the socket's own screen and its current in-memory session.
Frames never enter the preview, snapshot, Activity, audit, or backup paths.
See [Ephemeral live streaming](live-streaming.md).

Authenticated `player.status` messages and HTTP heartbeats share the same contact and Activity derivation path. The server records socket contact even when optional status metadata cannot be decoded or validated, while rejecting that metadata and logging only the error, screen ID, and invalid field names. A bad optional field therefore cannot leave an active Player with a stale `lastContactAt`, and it cannot silently bypass uptime measurement. Replacing a socket also uses connection-scoped cleanup, so the old socket cannot mark the replacement as disconnected.

### Heartbeat identifier contract

Presentation capability fields are optional in reduced status reports.
An omitted capability array or map keeps its previous value.
An explicit empty array or map clears that value.
Omitting the full presentation capability block also keeps the stored
Runtime version and bundle limit.

Every identifier field in a heartbeat (`currentItemId`, `currentAssetId`, `currentPlaylistId`, `currentScheduleId`, `currentWebsiteAssetId`, `currentWidgetId`, `activeTakeoverId`, `assignedPlaylistId`, `lastCommandId`, `currentUpdateDeploymentId`) is a UUID. A player that has no valid UUID for one of them omits the field; it must never send a synthetic renderer key such as `layout-<uuid>`, and the server never accepts a non-UUID string in a UUID field. Renderer-local keys belong in bounded string telemetry (`POST /api/v1/player/telemetry` carries `currentItemId` as free text), not in the heartbeat contract. Tilecast Player for Linux validates each identifier before assigning it, logs the omission at debug level, and translates the synthetic key of a directly assigned Layout back to that Layout's UUID.

Server-side handling is deliberately asymmetric. A malformed **optional playback identifier** — the eight fields listed first above — is dropped, named in the warning log, and returned in `data.ignoredFields`; the rest of the heartbeat is then processed normally. This exists because the same message carries the lifecycle facts that settle a self-update (`playerVersion`, `playerVersionCode`, `lastHealthyPlaybackAt`, `playbackState`, `safeMode`), and one unusable telemetry field must not strand a deployment on a healthy screen. A malformed **required, deployment, command, or credential-bearing** field still rejects the whole heartbeat: `currentUpdateDeploymentId` or `lastCommandId` with an unreadable value would misattribute an update or a command result. Dropped values are recorded as absent, never coerced or substituted.

Render-progress measurements belong to the bounded telemetry snapshot, not the
strict heartbeat document. Players report item start time as `itemStartedAt`
and progress, stall, expected-motion, and renderer-response measurements through
`POST /api/v1/player/telemetry`. The heartbeat carries liveness and supported
device status; adding telemetry-only keys to it makes the strict HTTP fallback
reject the full heartbeat.

Edge reports renderer recovery facts in the heartbeat: `recoveryLevel` and
`recoveryCount` (the recovery-ladder position), `lastRendererFailure` (the
categorized Core rejection token), `rendererRestartCount` with
`lastRendererRestartAt` and `lastRendererRestartReason`, and `safeModeReason`
while in safe mode. Each is omitted when unknown. The server stores them in
`screen_player_status` and derives one `playerHealth` presentation for Studio
from connection state, player status, and the telemetry snapshot. A new
heartbeat field ships server-first: the strict HTTP fallback rejects a
heartbeat with unknown fields, so the server accepts a field before any
player sends it.

Edge also reports stream-backed video: the `media-streaming` presentation
capability and the activation's `streamBackedAssetCount`, the number of
videos playing through origin range reads without a complete local copy.
A count of zero is known-empty; omission means a player that never reports
it. The server persists the count and passes it through `playerHealth`.
A `download`-policy video that does not fit the store fails preparation
with `media_cache_too_small` in `lastSynchronizationError`; it never
falls back to streaming.

Stored renderer failures do not override intentional `sleep`, `disabled`, or
`idle` playback in `playerHealth`. Active recovery and current renderer
telemetry keep their priority. The reliability response retains the last
renderer failure as a diagnostic fact.

### Release family

) and, for Tilecast Edge and Windows Player, `playerArchitecture` (`x86_64` or `aarch64`). The Server preserves valid future family identifiers for inventory, but they are not eligible for current native Player releases. An invalid family identifier is recorded as absent without rejecting the heartbeat. Player Updates target a release only at screens of its family and architecture. Only a missing family uses the historical platform mapping: `linux` is `electron-linux`, `windows` is `windows`, and other native platforms are `android`. Browser Players never participate in native updates.

`install_player_update` payloads carry `playerFamily` and `expectedArtifactSha256` beside `expectedVersionCode` and the Android field `expectedApkSha256`. A player refuses a payload of another family and never downloads it: Tilecast Edge answers the command with `update_wrong_family`, and the Electron Linux Player reports the deployment `failed`.

For a Tilecast Edge release, a new version code in the heartbeat does not settle the update. Tilecast Edge keeps the new release provisional until it has held a live server link, a ready renderer and meaningful playback evidence for 120 seconds, and then reports `succeeded` to `POST /api/v1/player/update-deployments/{deploymentId}/status`. A release that does not confirm is rolled back on the screen, which reports `failed` with `installerStatus: "rolled_back"` and a reason code.

A signed Tilecast Edge update envelope can require a source version through `minimumUpdaterVersion`. The Server uses the reported Edge version and deployment status to evaluate the prerequisite. The daemon and helper refuse an older source with `update_bootstrap_required`. The release process defines the [bootstrap step](release-process.md#edge-system-unit-bootstrap).

Status thresholds are centralized on the server: connected socket is `online`, contact within two minutes is `recent`, contact within fifteen minutes is `stale`, and older contact is `offline`. Administrative disable and credential revocation override those states.

Display Control is optional heartbeat metadata. A Linux Player may report
`displayControlProvider`, `displayControlProviders`,
`displayControlCapabilities` (capability-to-provider), `displayPowerState`,
`displayPowerStateConfirmed`, `displayPowerStateObservedAt`,
`displayControlPolicyState`, and a bounded `displayControlError`. These fields
never change the Player's connection status. A successful Display Control
command means that the Player accepted and attempted its fixed provider call;
state confirmation is a separate observation.

Any Player may also report the generic capability status
`playerCapabilities`: capability IDs to `{version, provider}`, for example
`{"display.power": {"version": 1, "provider": "hdmi_cec"}}`. Versions are
explicit and providers are diagnostic metadata. Unsupported capabilities
stay absent. An omitted report keeps the stored value; an explicit empty
report clears it, so a disconnected provider disappears promptly. Unknown
capabilities, versions, and providers are dropped, and an oversized
report keeps the stored value. Like Display Control, this status never
changes the connection state. See [Player capabilities](player-capabilities.md).

## Manifest synchronization and playback

`GET /api/v1/player/manifest` uses the active device credential. It returns schema version 1, a persisted per-screen version, a single-zone playlist or `null`, exact compatible variants, hashes, sizes, and authenticated relative download paths. `If-None-Match` returns 304 without incrementing the version.

Playback-relevant changes send only `{ "type": "manifest.changed", "manifestVersion": 12 }` on the authenticated socket. Players also reconcile every five minutes and on connection. They save a pending manifest, resume `.part` downloads with `Range` and `If-Range`, verify size and SHA-256, and atomically promote verified files. A replacement activates at the next item boundary; failed preparation never overwrites active content.

The manifest version is a label, not an order. A Server that restores its database from a backup reports a lower version. Native Players accept that manifest as the current target and converge to it.

Native Players try a replacement on screen before they commit it. A refusal of the whole activation, no content evidence in 30 seconds, or failure to promote at the deadline fails the trial. A failed item does not fail the trial. After a failure, the Player shows the committed presentation and tries the replacement again after one minute, then five minutes, fifteen minutes, and one hour. While the replacement is held back, the heartbeat omits `pendingManifestVersion` and reports `lastSynchronizationError` as `activation_trial_failed:<reason>`. The reasons are `renderer_refused`, `no_content_evidence`, `activation_rejected`, `promotion_failed`, and `trial_interrupted`. See [Native Player Core](player-core.md#activation-trials).

The manifest’s `serverTime` samples the clock after content projection, immediately before response encoding. Players use it to correct their clocks; it does not participate in the stable manifest identity or ETag. Scheduling and availability within the manifest use a consistent snapshot taken at the beginning of the build.

Synchronized playlists use that same boundary rule. Their monotonic shared timeline supplies the boundary, so rapid manifest revisions coalesce without remounting the current item several times. Takeovers and root Layout presentations still activate immediately; root Layouts do not emit playlist boundaries.

Native Players can refresh plugin state without a presentation activation.
The active and pending manifests must differ only in `plugins` and transport
metadata (`manifestVersion`, `generatedAt`, `serverTime`). The complete
projected presentation must remain equal. The Player verifies and pins the
pending resources before delivery. Edge sends `plugin.state`. Windows and
Android send the independent Runtime `plugins` message. Delivery retains the
activation ID, generation, item position, media grants, synchronized timeline,
and presentation evidence. A failed delivery retries without promotion. A
successful delivery permits the existing target-fenced manifest promotion.
Content, Layout, Widget, timing, and resource changes use normal activation.

Delivery is deterministic: Download always caches; Stream requires connectivity; Automatic downloads images and videos up to 256 MiB when cache and reserved disk space permit, otherwise it streams video. The cache limit is 8 GiB, free-space reserve is 1 GiB, and at most two downloads run concurrently.

Manifest schema 18 carries external Widget components. Each component names its package ID, the verified package digest, and the bundle SHA-256, size, and download path. The Player fetches each bundle from `GET /api/v1/player/packages/{packageId}/widgets/{widgetId}` with its device credential, verifies size and SHA-256, and pins the bytes before the manifest becomes pending. A bundle that is missing or fails verification keeps the last known playable presentation active. Retrieval never executes the bundle.

Manifest schema 19 carries executable external Widget components for Players reporting `widget.external-runtime@2`. Each component names its package ID, the verified package digest, and a `frame` block with the sandbox frame SHA-256, size, and download path. The Player fetches each frame from `GET /api/v1/player/packages/{packageId}/widgets/{widgetId}/frame` with its device credential, verifies the exact size and SHA-256, pins the bytes in a frame resource domain separate from raw bundles, and only then stores the pending manifest. Preparation is prepare-before-switch: a failed frame keeps the last known playable activation, and old frame bytes stay pinned while the draining activation needs them. Each frame document carries its own policy meta tag, pinned equal to the delivery response policy minus `sandbox`. Bytes-loading hosts enforce the meta tag. Navigating hosts add the iframe sandbox attribute, or navigate bare and take the served `sandbox` directive when their serving layer only sees bare navigations; see [Browser Player architecture](browser-player.md).

Every host runs the same frame lifecycle. The manifest claim joins verified bytes at preparation. The port mints one grant per claim and builds the projection authorization table. The projector joins each claim to its authorized URI and rejects the activation on any mismatch. The serving layer answers only tabled URIs, as `text/html`, under the shared sandbox policy. A revision mints new grants and drains the old ones with their generation. A downgrade to a manifest without frames activates with an empty table, and the old frame URIs stop resolving. The URI shape, headers, and execution-ABI version are pinned in `packages/player-contracts/fixtures/widget-frames.json`; hosts assert that fixture in their own suites.

Native Players retry a missing, corrupt or unreachable frame for the same
manifest digest. The preparation worker applies bounded exponential backoff
from five seconds to five minutes, subject to the next synchronization pass.
The committed presentation stays in place. A retry never bypasses verification
of the exact size and SHA-256 of the frame.

Manifest schema 20 carries executable external Plugin surfaces for Players reporting `plugin.external-runtime@1`. This capability is separate from `widget.external-runtime@2`. A Player that reports only the Widget capability receives no external Plugin entry. A capable Player receives schema 20 even when the plugin array is empty, so the first surface can use the plugin-only refresh. Each entry names its verified package, a frame claim, its surfaces, bounded state, and a deadline at most five minutes ahead. The Player fetches the frame from `GET /api/v1/player/packages/{packageId}/plugins/{pluginId}/frame`, verifies it, and serves it under a stricter response policy than a Widget frame. Plugin frame grants are independent of presentation media grants and Widget grants. A plugin-only change does not activate a presentation. See [External Player plugins](external-player-plugins.md) for the contract and the support matrix.

## Scheduled playback and offline limits

Server schedule previews check every day in the next seven days for a
weekly transition.
Calendar arithmetic uses local noon to avoid daylight-saving gaps.
The schedule's start and end times keep their existing daylight-saving rules.

Manifest schema v2 is activated atomically only after all Download-policy content for the direct fallback and included schedules is verified. Selection uses `[start, end)` intervals. The player evaluates with one server-corrected clock shared by schedules, availability windows, takeovers, Presentation Overrides, transitions, plugins, and cached playback. The measured offset is persisted/reconstructed before cached selection after restart. Weekly schedules continue offline indefinitely while their definitions and assets remain cached. A future one-time schedule that was not received before disconnection cannot activate. Stream-policy media still requires connectivity and is not guaranteed offline.

Manifest schema v10 adds published Layout presentations. The Player validates the Layout document and its dependency references, prepares every required media file with size and SHA-256 checks, and activates the complete presentation atomically. Playlist zones advance independently, Apps use native provider renderers, and structured bindings reevaluate cached Source data at local date and clock transitions. A failed secondary placement is isolated; an invalid root Layout leaves the previous verified presentation active.

Clock changes, timezone changes, app foregrounding, startup, manifest activation, availability transitions, and transition wake-ups cause reevaluation. A malformed server timestamp leaves the last valid offset in force; players never silently replace the shared policy clock with an unrelated compile-time default.

## Website playback

Manifest v3 adds `websites` and website playlist items. Website items have no media variant and are not included in download selection. A referenced fallback image does have normal asset/variant metadata and must be verified before manifest activation. Website failures never invalidate an otherwise prepared manifest.

The player reports only website asset ID, state, timestamps, safe failure category, blocked-navigation count, origin host, fallback state, and renderer recovery count. Full URLs and query strings are excluded. Website clearing uses the general persistent command protocol.

## Source playback

Manifest schema v5 adds `sources`, each with an asset ID, name, closed provider name, configuration version, and validated provider configuration. Website Sources are adapted into the existing hardened WebView path. YouTube Sources use the YouTube IFrame API with the Tilecast server origin and an origin referrer, require no API key, and report safe states such as ready, playing, paused, ended, autoplay blocked, and player error.

Source playlist items may run until the provider signals completion or for a fixed `durationMs`. Switching items disposes the provider renderer. A configured failure may show a verified fallback image, retain a safe placeholder, or advance to the next playlist item. Heartbeats report only Source ID, provider, safe state, and safe error code—not URLs or page contents.

## Takeover and command protocol

Manifest v4 may contain one active Takeover with its playlist and half-open activation/expiration interval. The released manifest retains the `emergency` property for backward compatibility; current heartbeat and activity contracts use Takeover names. The player prepares it atomically, interrupts normal playback when ready, and re-evaluates schedules on restoration. `commands.available` prompts authenticated retrieval; acknowledgement and safe result endpoints make delivery persistent and idempotent. A socket notification is a wake-up, not a command to execute: Players also poll, so missing pushes recover without forced socket resets. Studio supplies a fresh idempotency UUID for each intentional command action and reuses it when retrying that same request. The server returns the original operation for matching retries, rejects the same key with a different command type or JSON payload, and never starts two physical actions for one key. Cancellation is allowed only before player acknowledgment; afterward the command may already be executing, so Studio cannot claim it was safely cancelled. Takeover overrides playback-disabled state, then returns to disabled after expiration.

Quick Present is carried as the optional `presentationOverride` field in the
same manifest. It references a projected playlist, Layout, or deterministic
one-item asset playlist and includes its start, optional expiration, and
playback anchor. Players select it below an active Takeover and above schedules,
reevaluate at both boundaries, and use the anchor for synchronized playback.
The field is optional so older Players continue their normal assigned or
scheduled presentation while the server stack is upgraded. AirPlay remains a
runtime presentation path and keeps its existing priority over this field.

Player configuration is retrieved separately from `/api/v1/player/config` with device authentication, ETag, schema version, and monotonic effective revision. `config.changed` contains only the revision. The player validates and stores current and previous valid configurations; it never receives administrative inheritance sources or deployment secrets.

Player-config v1 optionally includes organization-owned `playback.regionalFormat`: a canonical BCP-47 locale, IANA timezone, date-format preference, time-format preference, and resolved first day of week. It is added within the extensible `playback` object while the v1 top level stays closed. Existing v1 Players can ignore the unknown playback property and continue using the rest of the configuration. A new Player talking to an older Server receives no profile and preserves its previous platform behavior: Linux uses its old `en-US`/UTC formatter and Android uses the device locale/timezone. This is a compatibility fallback only; a new Server never uses the device locale to format signage. Settings changes still advance config and manifest revisions through the existing invalidation path.

Regional formatting changes do not add a Player-config version or a required field. This keeps a rolling upgrade safe in either direction: new Players accept old v1 responses, and old Players ignore the additive property in the extensible `playback` object. Organization-authored widgets with blank timezone and `locale` format inherit the regional profile; saved explicit timezone and 12/24-hour/date-style choices remain authoritative.

Currency remains field metadata rather than a locale default. Manual and typed data-source projections carry an optional ISO 4217 code through their field descriptors. A legacy field of type `currency` without that metadata renders as a locale-formatted number with no currency symbol; Players must not guess USD, EUR, or another currency.

Data Document field descriptors also carry an optional semantic `role`. The
Server preserves it from the Data Source field, and Player schemas accept a
lowercase identifier of up to 40 letters, digits, or underscores, beginning
with a letter. The shared Widget role vocabulary is defined in
`docs/widgets-v2-authoring-and-first-wave.md`.

Configuration v1 also carries typed `reliability`, `power`, `managedKiosk`, and `accessibility` sections. Status reports distinguish configured and effective reliability mode and include throttled foreground, boot attempts, commissioning step and completion, cached fallback, last healthy playback/sync/connection, lock-task, accessibility, active-hours, sleep/wake, recovery, safe-mode, self-test, update-readiness, and maintenance-session state. Foreground package is omitted from non-administrative diagnostics and is never retained as unbounded history.

The persistent command allowlist includes bounded recovery operations: retry or skip the current item, recreate the renderer or playback session, restart the activity or Player process, resynchronize content and configuration, clear safe mode, and run the local self-test. Payloads cannot specify applications, URLs, paths, or executable actions. Device reboot is not exposed without confirmed device-owner capability.

The same persistent command system carries `display_power_on`,
`display_power_off`, `display_set_input`, `display_set_volume`,
`display_mute`, `display_unmute`, `display_set_brightness`, and
`display_probe`. Payloads are closed and range-checked by the server and the
Player. Linux executes only fixed shell-free `cec-ctl` or `ddcutil` calls with
bounded time and output. A Display Group with a Display Control schedule only
accepts Linux Players. When group membership moves a screen's Display Control
schedule to the group, all group members must be Linux Players.
A Display Control schedule uses the normal manifest
schedule entry with `displayAction`; it has no playlist or Layout and is
evaluated by the same timezone, priority, and offline transition resolver.
