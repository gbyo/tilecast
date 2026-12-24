# GitHub Player updates

Tilecast distributes Android APKs, Tilecast Edge release archives, and
Windows Player MSIX packages through signed published releases at
`gbyo/tilecast`. The Linux AppImage Player is retired starting with Tilecast
1.6. Historical signed AppImage releases remain importable for recovery of
existing installations. No Google Play, Amazon Developer,
or paid Android developer account is required. Unknown-app installation remains
an optional, one-time local Android permission. On Android 12 and newer, eligible
signed self-updates request Android's supported unattended-update mode. Older
Android and Fire OS installers may still require local confirmation.

## Release contract

One coordinated GitHub release carries the Player platforms for a version. Android and Edge are required for every release. The Windows Player is required for Stable and optional for Beta.
The release is `vX.Y.Z` (Stable) or `vX.Y.Z-beta.N` (Beta, a GitHub
pre-release). [`release-process.md`](release-process.md) specifies the
process. Tilecast Server imports each Player family in the release on its own.
A release that carries only some of the families imports those families.

Each family in a release must contain exactly named assets:

Android:

- `tilecast-player.apk`
- `tilecast-player-update.json`
- `tilecast-player-update.json.sig`

Linux (the legacy Electron Player; not part of a coordinated release, and
imported only from the existing `player-linux-v*` releases):

- `tilecast-player.AppImage`
- `tilecast-player-update-linux.json`
- `tilecast-player-update-linux.json.sig`

Tilecast Edge (one set for each architecture, `x86_64` or `aarch64`):

- `tilecast-edge-<version>-<arch>.tar.zst`
- `tilecast-edge-update-<arch>.json`
- `tilecast-edge-update-<arch>.json.sig`

Windows Player (one set for each architecture, `x86_64` or `aarch64`):

- `tilecast-windows-<version>-<arch>.msix`
- `tilecast-windows-update-<arch>.json`
- `tilecast-windows-update-<arch>.json.sig`

A coordinated release also contains `SHA256SUMS`, the inventory
`tilecast-release.json`, and for Edge the signed release manifest and the SBOM
of each architecture. The server ignores these files. A GitHub release for the
Server or for a WPE prebuild has no Player assets, and the server ignores it.

A direct upload of an Edge release names the envelope `tilecast-edge-update.json`
and its signature `tilecast-edge-update.json.sig`. A direct upload of a Windows
release names the envelope `tilecast-windows-update.json` and its signature
`tilecast-windows-update.json.sig`.

The schema-1 JSON identifies `tilecast-player`, its platform, version code/name,
stable or beta channel, artifact name/size/SHA-256, and release notes. Android
also carries application ID `org.tilecast.player`, minimum SDK 23, and signing
certificate SHA-256. Historical releases carry a base64 Ed25519 signature over
the exact JSON bytes. With a pinned [ML-DSA-65 release policy](release-process.md#ml-dsa-65-qualification),
releases above the bridge version require ML-DSA-65 instead.
Official Tilecast Server builds include the public release-verification key.
`TILECAST_UPDATE_MANIFEST_PUBLIC_KEY` may override it for custom Player builds;
the private key is never installed on Tilecast Server.

The Tilecast Edge JSON is the signed update envelope
([`tilecast-edge.md`](tilecast-edge.md) §15). It identifies `tilecast-edge`,
`playerFamily: "edge"`, platform `linux`, the architecture, the version code and
name, the channel, the archive name, size and SHA-256, the SHA-256 of the signed
release manifest inside the archive and of its SBOM, and the state database schema
of the release. The same key signs it in the same way. The server refuses an Edge
envelope that carries Android fields, a wrong archive name, an unknown
architecture or a version code that does not match its version name.

The Windows Player JSON is the same schema-1 signed envelope. It identifies
`tilecast-windows`, `playerFamily: "windows"`, platform `windows`, the
architecture, the version code and name, the channel, and the package name,
size and SHA-256. The Edge-only release-manifest fields must be absent: the
MSIX package carries the signed Windows publisher identity, and the envelope
binds the package. The same key signs it in the same way. The server refuses a
Windows envelope that carries Android or Edge release-manifest fields, a wrong
package name, an unknown architecture or a version code that does not match
its version name.

## Player families

Every release belongs to one Player family:

| Family           | Artifact                                 | Architecture               |
| ---------------- | ---------------------------------------- | -------------------------- |
| `android`        | `tilecast-player.apk`                    | Not architecture-specific. |
| `electron-linux` | `tilecast-player.AppImage`               | Not architecture-specific. |
| `edge`           | `tilecast-edge-<version>-<arch>.tar.zst` | `x86_64` or `aarch64`.     |
| `windows`        | `tilecast-windows-<version>-<arch>.msix` | `x86_64` or `aarch64`.     |

A manifest without `playerFamily` is `android`, `electron-linux` or `windows`
by its platform. Version codes must increase within one family and
architecture.

Screen inventory keeps the reported Player family, including identifiers
this Server does not yet support for deployments. Only a missing family
uses the historical platform fallback. A newer Linux Player with its own
family is ineligible for Legacy and Edge releases.

### Version ordering

The version code of a coordinated release is `(MAJOR * 1000000 + MINOR * 1000 +
PATCH) * 100 + slot`. The slot is the Beta number for a Beta and 99 for Stable.
Beta 1, Beta 2, Stable, and the next version therefore have increasing codes,
and a screen on a Beta can update to the next Beta or to Stable. A version below
`0.26.0` keeps its legacy code, which ignores the suffix. The server, Edge, the
Windows Player, and the Android build apply this rule to the version name, the
version code, and the channel, and each refuses a signed manifest in which they
disagree. See [`release-process.md`](release-process.md) for the rule and for
the screens that need a bridge release.

The record of a release is keyed by the GitHub release ID, the family, and the
architecture. One GitHub release can therefore hold an Android release, two Edge
releases, and two Windows releases. A GitHub release that is complete in the
database is not downloaded again. The server reads up to five pages of 100
releases, so a Server release or a WPE prebuild release cannot hide a Player
release. A family that fails verification is recorded as the reason of the last
check and in the server log. It does not stop the other families.

Studio maps a GitHub pre-release to the `beta` channel and any other release to
the `stable` channel. The server refuses a manifest whose signed channel is the
other one. A deployment reaches only screens of its release's family: a
screen reports its family (`playerFamily`) and, for Edge and Windows, its
architecture (`playerArchitecture`) in the heartbeat. An Edge or Windows
screen that has not reported them, or reports another architecture, is
`incompatible`. A release never reaches a screen of another family. The
Electron Player also refuses an `install_player_update` command whose
`playerFamily` is not `electron-linux`. The `install_player_update` payload
carries `playerFamily` and `expectedArtifactSha256` beside the existing
fields.

The Electron Player keeps an update that waits for a maintenance window in
`staged-update.json` in its data directory. The record holds the deployment ID,
the window start, and the SHA-256 and size of the verified AppImage. After a
restart, the Player checks the staged file again, waits for the rest of the
window, and installs. It deletes the record before it replaces the AppImage.
If the staged file is missing or does not match, the Player reports the
deployment as `failed` so that the operator can retry it.

Drafts, arbitrary repositories, arbitrary asset names/URLs, invalid signatures, downgrades, incompatible SDK declarations, checksum mismatches, invalid APK signatures, and signing-certificate mismatches are rejected. A verified APK is streamed to a temporary file beneath `/data/updates`, checked, and atomically renamed. Players download only from their paired Tilecast server using authenticated range requests.

GitHub metadata requests have a 30-second total timeout. Asset downloads use a
separate 15-minute total timeout and retain the caller's cancellation and the
same redirect allowlist. An interrupted stream is a download error, not a
checksum mismatch. Cache errors distinguish interrupted downloads, local save
failures, size mismatches, and SHA-256 mismatches. Every failure removes the
partial file and keeps any previously verified artifact.

## Permanent signing keys

Create the Android key once and preserve secure offline backups:

```sh
keytool -genkeypair -keystore tilecast-player-production.jks -alias tilecast-player -keyalg RSA -keysize 4096 -validity 10000
openssl genpkey -algorithm Ed25519 -out tilecast-update-private.pem
openssl pkey -in tilecast-update-private.pem -pubout -out tilecast-update-public.pem
openssl pkey -pubin -in tilecast-update-public.pem -outform DER | tail -c 32 | openssl base64 -A
```

Never rotate the Android signing key casually: Android accepts an APK update only when its signing identity matches the installed application. Never commit either private key, keystore, aliases, passwords, signed APKs, or GitHub tokens.

For a local signed build, install the Go toolchain specified in `apps/server/go.mod`.
Set `TILECAST_ANDROID_KEYSTORE_PATH`, `TILECAST_ANDROID_KEYSTORE_PASSWORD`,
`TILECAST_ANDROID_KEY_ALIAS`, `TILECAST_ANDROID_KEY_PASSWORD`,
`TILECAST_UPDATE_MANIFEST_PRIVATE_KEY`, `TILECAST_UPDATE_MANIFEST_PUBLIC_KEY_FILE`,
and `ANDROID_HOME`. For versions above the pinned signing cutoff, also set
`TILECAST_PLAYER_RELEASE_ML_DSA_PRIVATE_KEY` to the ML-DSA-65 private key file.
Run `scripts/build-player-release.sh`. The script builds the policy-aware release
verifier from the current checkout before it starts Gradle. To use a verifier
already built from this checkout, set `TILECAST_RELEASE_VERIFIER` to its path.
Outputs go to ignored `release-output/` unless overridden.

## Release builds

The workflow `.github/workflows/release.yml` builds, signs, and publishes every
platform. It reads the secrets below and fails closed when one is missing. The
workflows `player-release.yml` (Android), `windows-player-release.yml`, and
`edge-release.yml` build one platform and upload Actions artifacts. They never
publish. A tag push does not start a release. The tags `player-v*` and `server-v*`
no longer publish anything.

Android needs `TILECAST_ANDROID_KEYSTORE_BASE64`, the two Android key passwords,
`TILECAST_ANDROID_KEY_ALIAS`, `TILECAST_UPDATE_MANIFEST_PRIVATE_KEY_PEM`, and
`TILECAST_UPDATE_MANIFEST_PUBLIC_KEY_PEM`. The build checks that the public key
equals the repository key, builds and verifies the signed APK, extracts package
and version metadata from the APK, signs and verifies the update manifest, and
verifies that the APK size and hash agree. The build checks the APK signing
certificate against the pinned permanent certificate. Secret files exist only in
the Actions runner temporary directory.

Windows builds natively: x64 on `windows-latest` and ARM64 on `windows-11-arm`.
Emulation is never ARM64 support. It needs the two update keys, the code-signing
identity `TILECAST_MSIX_PFX_BASE64` with `TILECAST_MSIX_PFX_PASSWORD`, and the
manifest publisher `TILECAST_MSIX_PUBLISHER`. The public key must match the
repository key in `apps/edge/release/tilecast-update-key.pem`, and the PFX
subject must equal the manifest publisher, or the build fails before it
compiles. Each architecture builds the Player and the `tilecast-msix-version`
helper, stages the executable with its Player Runtime artifact, renders the MSIX
manifest from the template, packs and signs the package with the Windows SDK,
writes the update envelope, and signs it with the Tilecast Ed25519 key. A build
provenance attestation covers the package and the envelope.

The release workflow runs the server importer over the assets before it
publishes. See [`release-process.md`](release-process.md).

## Studio and player flow

The full-width **Settings → Player Updates** workspace has a Player family
filter (all Player families by default) and three views: **Overview**,
**Deployments** and **Releases**. Overview is the default. The URL stores the
family in `platform` and the view in `view`. Studio preserves unrelated
query parameters. A family change discards the deployment draft.

Overview starts from screens, not artifacts. It shows current versions, the
latest compatible Stable release, unknown/unavailable screens, and active
rollouts. An update action opens the Rollout review with the build and screen
already selected. Multiple screens recommended the same concrete artifact can
be reviewed together, including from a selection on Screens. Different artifacts
are reviewed separately. Screen detail uses the same recommendation.
Owners can approve a signed uncached artifact in the review; Studio starts the
existing server cache job and waits for full verification before a fresh
preflight and create request. Select **Cancel** during preparation to stop the
unsubmitted rollout without cancelling the server cache job. Once Studio submits
the create request, the review cannot be dismissed until it settles.
Administrators can only deploy already prepared artifacts.

Owners can select **Sync releases** to refresh the fixed GitHub catalog.
Sync failures are shown above the workspace views without changing tabs.
**More → Upload release** accepts the exact three-file set above.
The upload dialog separates transfer progress from server verification.
The server applies the same manifest-signature, artifact hash, size, platform,
and version checks to both sources.
Android releases also require valid package, minimum-SDK, and certificate metadata.
A verified direct upload enters the private update cache atomically.
GitHub availability is optional.

Tilecast refreshes an empty GitHub catalog or a catalog older than 15 minutes.
Studio retains existing releases during refresh.
The Releases view shows provider and verification errors with a retry action.
GitHub variants with the same tag and release metadata share one library row.
Direct uploads remain separate.
Every Edge and Windows artifact shows its architecture.
One deployment selects one concrete artifact.

Select **Prepare artifact** on a verified GitHub artifact to cache it.
During caching, Studio polls every second and shows actual downloaded bytes
against the signed artifact size.
Studio uses a slower interval when no artifact is downloading.
If the download times out, the server records a cache failure.
Select **Prepare artifact** again to retry the download.
The release detail shows notes, verification state, cache state, and active use.
Technical details include the artifact name, hash, and signature state.
Cache removal requires confirmation.
An active or paused deployment prevents cache removal.
A purged direct upload must be uploaded again.

The Owner opens **More → Configure source** to select GitHub access.

- **Default:** Retrieve public releases without a GitHub account.
- **Authenticated:** Connect with the official Tilecast Updates OAuth App for a higher API allowance. Tilecast requests no repository or write scopes.
- **Advanced:** Use a custom GitHub OAuth App with Device Flow enabled. Enter its public client ID in Studio or set `TILECAST_GITHUB_CLIENT_ID` on the Server. The Server setting takes precedence. The optional `TILECAST_GITHUB_TOKEN` overrides all Studio authorization.

GitHub requires a callback URL for a custom OAuth App but does not use it for device flow.
Tilecast Server does not require an OAuth client secret.

The Owner starts sign-in, opens GitHub's device page, and enters the displayed code.
The private device code stays in server memory.
After approval, Tilecast validates the account.
Tilecast stores the access token and any refresh token in `/data/updates/github-oauth.json` with owner-only permissions. When a token expires, the Server refreshes it before a release request. If the refresh token is no longer valid, the Server returns to public access.
The API, audit metadata, diagnostics, and logs never contain the tokens.
Disconnect removes the local credential and returns to Default access.
The GitHub account can revoke the OAuth App grant separately.
`TILECAST_GITHUB_TOKEN` is an environment-managed override.
Studio cannot disconnect that override.

## Unpaired Edge provisioning

Studio reads `GET /api/v1/install/edge` to get the effective public Server
URL and the latest installable release of each architecture. It links to
the existing release library when the account has `player.releases`.
Reports from a connected screen identify its current Player family.
Migration acceptance remains in the local migrator's attempt record.

## Setup downloads

A new installation has an empty release cache. When the Add screen flow
finds no cached Stable release for the selected device, and the account has
`player.releases`, Studio sends `POST /api/v1/install/prepare` with
`playerFamily` (`android`, `windows` or `edge`) and `architecture` (empty
for Android, `x86_64` or `aarch64` otherwise). For Edge, Studio sends one
request for each architecture, because the display computer has not
reported its CPU.

The Server does these steps:

1. If a verified Stable release for the device is cached, it returns
   `ready`.
2. If no Stable release is listed, it reads the provider release list once.
3. It starts the cache job for the newest listed Stable release and
   returns `preparing`. The cache job is the job that **Prepare artifact**
   starts, with the same signature, size, and hash checks.

A repeated request while the download runs does not start a second
download. `GET /api/v1/install/prepare` returns the same state and never
starts a download; it requires `screen.pair`. The state `failed` reports a
failed download or verification. The state `unavailable` reports that no
Stable release is listed, for example when the Server has no Internet
access. Studio then shows the installation guide.

The public Linux provisioning API uses the release cache and the installation
rate limit. Ask for `GET /api/v1/install/edge/latest/{architecture}` with
`x86_64` or `aarch64`. The Server selects the latest cached and verified
Stable release of the `edge` family. Releases from the configured provider
and manual uploads use the same cache and permissions.

Use the returned `data.releaseId` for all three asset requests under
`/api/v1/install/edge/releases/{releaseId}/`. The `envelope` response has
the exact signed JSON bytes. The `signature` response contains the Base64
Ed25519 signature. The `archive` response supports byte ranges. These
requests check the selected release each time. If it is removed during
installation, start a new installation to select another release. Verify the
signature with the separately trusted release key and verify the archive
against the signed envelope before decoding it.

`GET /install-edge.sh` serves the direct-display bootstrap. It embeds the
Server public URL, the Tilecast release public key, and the release's Debian
runtime package list. The local root key override is the only alternative
key for bootstrap. See the [migration threat review](tilecast-edge-migration-threat-review.md)
and the [installation guide](../apps/docs/src/content/docs/edge/install.mdx).

Studio offers bootstrap commands only for HTTPS origins. For supported local
HTTP origins, use a separately authenticated script or the signed release-file
procedure. For other HTTP origins, including IPv6 literals, configure HTTPS.
During migration, Studio uses the reported CPU architecture or requires the
operator to confirm it on the host. A cached release for a different
architecture does not enable the migration command.

## Deployment preflight and creation

Owners and Administrators can also select **Deploy update** to open the advanced three-stage workflow.
The screen-first path opens the final review directly; it uses the same preflight and rollout controls.
The status counts filter the screen list. Select screens individually or select
all visible screens with a recommended artifact that the caller can deploy or
prepare. Studio groups the selection by release ID. A change to the status,
family, or search filter clears the selection. A catalog refresh cannot replace
the selected release ID with a new recommendation.

1. **Release** selects a verified cached artifact (or an Owner selects a signed, uncached GitHub artifact).
   Edge and Windows choices show the family and architecture.
2. **Targets** searches screens and Display Groups.
   Server preflight expands groups and removes duplicate screens.
   Incompatible screen options show the server reason.
   A selected group with an incompatible member blocks submission.
   Offline and already-current screens have separate warnings.
3. **Rollout** selects install now, download only, or maintenance window.
   The maintenance time control appears only for that mode.
   The optional canary switch shows the cohort-size control.
   The final summary shows the artifact, resolved count, mode, and canary size.
   **Deploy update** submits that review without a second confirmation.

`POST /api/v1/update-deployments/preview` accepts `releaseId`,
`screenIds`, and `groupIds`.
The operation requires an Owner or Administrator session, CSRF, and write scope.
It authorizes direct and expanded targets.
Optional `allowUncached: true` permits advisory planning from a signed GitHub
manifest; it never allows deployment creation from an uncached artifact.

`GET /api/v1/update-deployments/recommendations` returns read-only, scoped
recommendations for paired native screens, using the local signed Stable catalog
and the same family, architecture, SDK, and updater compatibility evaluation as
preflight. A ready download-only target does not suppress recommendations for
installation; a ready target still awaiting installation retains its rollout link.
Recommendations do not authorize or enqueue commands.
It reads a consistent database snapshot without changing deployments,
commands, audit records, release cache, or provider state.

The response includes each screen and its exact incompatibility reason.
Counts distinguish eligible, offline, already-current, and incompatible targets.
Eligible count includes offline screens that can receive a queued command.
Offline count describes the existing 15-minute update-contact criterion.
It is not the computed fleet status.

Preview and creation use one target-expansion and compatibility resolver.
Creation evaluates the current metadata again inside its transaction.
Preview does not reserve targets or grant authorization.
Creation preserves family exclusion and deterministic canary selection.
Preview includes wrong-family group members so Studio can show the conflict.
Unknown Android SDK remains subject to verification on the Player.
Known SDK below the release minimum is incompatible.
Current-version rules remain unchanged.

Offline commands wait for the Player to reconnect.
Each install attempt expires seven days after creation, or seven days after the scheduled maintenance window if it is in the future. A retry creates a new command and deadline. Reconciliation fails unfinished attempts after their deadline and pauses canary deployments whose canaries fail. Paused deployments without intervention for seven days are cancelled, along with their unfinished targets and commands. Terminal records remain in history.
Already-current screens receive no update command.
Canary size is 1–50 and must leave targets for the next cohort.
Studio disallows a canary selection that contains already-current screens.
The server chooses canaries only among eligible screens, in screen ID order.
Incompatible and already-current screens are never canaries.
If the canary size is not smaller than the eligible count, the deployment rolls out to every target at once.
The next cohort starts once every canary has installed, or, for a download-only rollout, once every canary has verified the download and reports ready.

After creation, Studio closes the workflow and opens the new deployment.
Players retrieve artifacts from their paired Tilecast Server.
Players never contact GitHub for deployment.

## Reading a deployment in Studio

The **Deployments** view shows active deployments grouped into **Needs attention** and **In progress**, followed by terminal deployment history. A completed or cancelled deployment does not return to active work because it contains failed or incompatible targets.
Deployment summaries include incompatible target counts.
Those targets need attention and do not count as work in progress.
Studio shows an empty-state message when there are no active rollouts.
Each deployment has one responsive row with its artifact, architecture,
status, family, mode, time, and target count.
The segmented meter includes text counts.
Its accompanying sentence describes the next operator action.

**View rollout** reads `GET /api/v1/update-deployments/{id}`.
The detail shows mode, phase, canary size, times, and any safe pause reason.
Search and the **Needs attention**, **In progress**, **Finished**, and **All**
filters select screen rows.
Each row shows the current and expected version, canary status, report time,
and a plain-language state.
Failed and incompatible rows preserve the exact safe reason.

Only a downloading target shows percentage progress.
Studio computes that percentage from reported bytes and the signed artifact size.
Other states show a status without invented progress.
Owners and Administrators can retry failed targets.
Permission and TV-approval states do not offer retry.
**Cancel deployment** requires confirmation.
Cancellation does not revert an installed release.
An Android Player that waits for a maintenance window or for Takeover to end
reports its status to the server before it starts the installer.
When the server answers that the deployment is cancelled or complete,
the Player discards the staged APK and does not install.
When the Player cannot reach the server, it installs as scheduled.
Initial loading uses skeleton rows.
Background refresh retains the current rows.

## CI publishing

Set `TILECAST_RELEASE_PUBLISH_TOKEN` to a high-entropy secret to enable narrowly scoped CI publishing. A CI job may send the same three multipart files to `POST /api/v1/player-releases/upload` with `Authorization: Bearer <token>`. This token grants only release upload access. Studio uses the normal Owner session and CSRF token instead. Keep the publishing token in CI and deployment secret storage; it is never returned by the API or written to audit metadata. The update-manifest private key and Android keystore must never be installed on Tilecast Server.

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $TILECAST_RELEASE_PUBLISH_TOKEN" \
  -F "files=@tilecast-player.apk;type=application/vnd.android.package-archive" \
  -F "files=@tilecast-player-update.json;type=application/json" \
  -F "files=@tilecast-player-update.json.sig;type=text/plain" \
  https://tilecast.example.org/api/v1/player-releases/upload
```

The player resumes `.part` downloads, verifies available storage, SHA-256, package name, version code, minimum SDK, signing certificate, install permission, and Takeover state, then uses Android `PackageInstaller`. For API 31 and newer it declares `UPDATE_PACKAGES_WITHOUT_USER_ACTION` and requests `USER_ACTION_NOT_REQUIRED` for its own signed update. Android can still return `STATUS_PENDING_USER_ACTION`, so the Player preserves an explicit confirmation fallback instead of claiming universal silent installation. Takeover playback delays installation but not downloading. The Player checks Takeover again when a person approves a pending update or grants the install permission. If a Takeover is active at that time, the update returns to its delayed state and asks for approval again after the Takeover ends. Pairing credentials, manifests, configuration, disabled state, and media cache live outside the APK and survive replacement. The package-replaced receiver and the already-enabled bounded Accessibility service both request a return to Tilecast after replacement; Accessibility never reads or clicks installer controls. Success is recorded after the updated Player reconnects at the expected version, remains up for at least 120 seconds or does not report uptime, is not in safe mode, and reports no update error. Healthy playback is not required, so a sleeping screen can settle the update.

The Android Player writes a durable staging marker before it copies the APK into a `PackageInstaller` session.
It removes the marker after the session is committed.
If the Player process stops while the marker exists, no installer result can arrive.
At the next start, the Player abandons the unfinished session and returns the update to `WaitingForUser` with an **Install update** control.
If the staged APK is no longer present, the Player reports the update as failed with `staged_update_missing`, and an Owner or Administrator can retry the target in Studio.

Deployments may start with a deterministic canary cohort. Other targeted screens remain held until every canary reconnects successfully. The rollout pauses when a canary reports failure, enters safe mode, or remains reconnecting beyond the bounded health window. Studio shows the rollout phase and safe pause reason; it never treats `WaitingForUser` as failure.

## Settling a deployment

A Tilecast Edge target settles only on the screen's explicit report. The Edge
update helper keeps a new release provisional until the running release
confirms it (a live server link, a ready renderer and meaningful playback
evidence for 120 seconds), and only then does the screen send `succeeded`.
Heartbeat reconciliation never settles an Edge target, and the server refuses a
`succeeded` report for any other family. A release that does not confirm is
rolled back on the screen, which reports `failed` with `installerStatus:
"rolled_back"` and a reason code such as `confirmation_timeout`,
`rebooted_while_provisional`, `candidate_daemon_restarting` or
`candidate_daemon_failed`. A canary rollback pauses the deployment like any other
canary failure.

For the other families, including Windows, a target in `reconnecting` becomes
`succeeded` when an accepted heartbeat or bounded reconciliation confirms all
of these conditions:

- Player version code is at or above the expected version.
- Player uptime is at least 120 seconds, or the Player does not report uptime.
- Player is not in safe mode.
- Player reports no update error.

Healthy playback is not required. A sleeping screen can settle the update. The transition touches only non-terminal states, so it is idempotent. A repeated heartbeat does not change the target, double-count it, or move a completed deployment back to active. The deployment becomes `completed` when no target remains unfinished. Its original completion time remains unchanged.

The heartbeat path drops malformed optional playback identifiers instead of
rejecting the whole message (see [`player-protocol.md`](player-protocol.md)).
The lifecycle fields can therefore still settle the update. Reading the
deployment list or detail runs bounded reconciliation. Reconciliation settles a
target when the screen contacted the server within five minutes, reports the
expected version, meets the uptime condition, is not in safe mode, and reports
no update error. The reconciliation also completes an active deployment when
all targets are terminal. It runs before the canary pause check.

An offline Player receives a queued update command after it reconnects within the command expiry period. `WaitingForPermission` and `WaitingForUser` are expected operational states, not failures. Physical Fire TV and Google TV validation remains required for each device/OS family.
