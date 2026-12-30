# Tilecast API

The generated [OpenAPI specification](openapi.yaml) is the canonical endpoint schema, composed from `docs/openapi/core.yaml` and extension fragments. This document describes cross-endpoint and operational behavior.

`GET /api/v1/update-deployments/recommendations` returns advisory Stable release recommendations for accessible paired screens.

`POST /api/v1/update-deployments/preview` checks a release and its direct or
Display Group targets without writing deployment, command, audit, or cache data.
It requires an Owner or Administrator session, CSRF, and write scope.
The response includes resolved targets, compatibility reasons, and eligible,
offline, already-current, and blocked counts.
Preview and creation use the same resolver.
Creation checks current metadata again in its transaction.
Preview does not reserve targets or grant authorization.
See [Player updates](player-updates.md#deployment-preflight-and-creation).

The Server exposes JSON endpoints under `/api/v1`. Successful responses use `{"data": ...}`. Errors use `{"error":{"code":"...","message":"..."}}`. Unknown JSON fields and request bodies over 1 MiB are rejected.

Player updates use release check/cache endpoints, Owner-only GitHub device-authorization start/poll/disconnect endpoints, deployment list/detail/create/cancel/retry endpoints, and device-authenticated update metadata, byte-range APK, and status endpoints. Only targeted screens can retrieve APK data. GitHub access tokens are never included in API responses. See [player-updates.md](player-updates.md) and `openapi.yaml`.

Every Player release has a family (`android`, `electron-linux`, `edge` or `windows`) and, for Tilecast Edge and Windows Player, an architecture (`x86_64` or `aarch64`). `GET /api/v1/player-releases` and the deployment list and detail return `playerFamily` and `architecture`. The upload accepts a Tilecast Edge archive with its signed envelope `tilecast-edge-update.json`, or a Windows Player package with its signed envelope `tilecast-windows-update.json`. A deployment targets only screens that report the release's family and architecture in their heartbeat (`playerFamily`, `playerArchitecture`); other screens of the family are `incompatible`, and a deployment with no compatible target is refused with `422`. `GET /api/v1/player/updates/{releaseId}` returns the signed envelope (`signedManifest`, `manifestSignature`) and `architecture` for an Edge or Windows release (`stateSchemaVersion` is Edge only), and `GET /api/v1/player/updates/{releaseId}/artifact` serves the artifact of every non-Android family with range requests. `POST /api/v1/player/update-deployments/{deploymentId}/status` accepts `succeeded` only for an Edge release; it is the only way an Edge target settles, while a Windows target settles from the heartbeat of the new build. The Edge contract is in [tilecast-edge.md](tilecast-edge.md) §15 and its security review in [tilecast-edge-update-threat-review.md](tilecast-edge-update-threat-review.md).

Playlist items may reference either a ready Asset (`assetId`) or a published Layout (`layoutId`), never both. Layout items require a positive `durationMs`, play fullscreen for that interval, and use stream delivery because their referenced media and widgets are projected separately into the Player manifest. A Layout that transitively contains the destination playlist is rejected to prevent recursive playback.

Android reliability exposes `GET /screens/{id}/reliability` for capability-versus-requested-state diagnostics and `PUT /screens/{id}/power-assist` for explicit administrator confirmation of physical sleep, wake, TV, input-selection, and startup test results. Persistent commands add `retry_player_recovery`, `exit_safe_mode`, `power_assist_sleep`, and `power_assist_wake`; all use empty typed payloads and remain Owner/Administrator-only.

Installable built-in plugins are listed at `GET /plugins`, with installation and status plus `unsupportedInstallations` for old rows. The normalized plugin store at `GET /plugin-store` presents the same plugins as entries with provenance, with one entry at `GET /plugin-store/{packageId}`. Custom repositories join the store as entries with source kind `custom` once added. Owner or Administrator with CSRF resolves a public GitHub repository to an install review with `POST /plugin-store/resolve-github`, installs a marketplace or custom entry with `POST /plugin-store/{packageId}/install`, and manages installations at `GET /packages`, `GET /packages/{packageId}`, `POST /packages/{packageId}/update-check`, `POST /packages/{packageId}/update`, `POST /packages/{packageId}/rollback`, `POST /packages/{packageId}/studio/bridge`, and `DELETE /packages/{packageId}`. Any signed-in account reads the Studio interface frame at `GET /packages/{packageId}/studio/frame` and the background jobs at `GET /packages/{packageId}/jobs`. Update, rollback, and removal are refused with `package_in_use` (409) while content still uses a contribution the operation would drop. This release offers Bell Schedule, Countdown Bar, Emergency Alerts, Forms, Now Serving, Planning Center, Room Sign, and Square Menu Board. See [Extension packages](packages.md) for resolution, provenance, and lifecycle rules. Owner or Administrator with CSRF can install a supported plugin with `POST /plugins/{pluginId}/install` and remove an installation with `DELETE /plugins/{pluginId}/installation`. Removing a row never deletes plugin data. The retired `brand_bug` and `noise_meter` rows are marked `retired: true`, remain inert, and can be removed; unknown rows from newer releases remain distinguishable. Countdown Bar instances are managed below `/plugins/countdown-bar/instances`, Room Sign rooms below `/plugins/room-sign/rooms`, Bell Schedule schools below `/plugins/bell-schedule/schools`, Now Serving queues below `/plugins/now-serving/queues`, Planning Center lists below `/plugins/planning-center/calendars` and `/plugins/planning-center/services`, and Square Menu Board menus below `/plugins/menu-board/menus`. The host generates these routes for a Plugin Manifest API 3 plugin, and an update must send `expectedRevision` (see [Plugin Manifest API 3](plugin-api-v3.md)); Forms retain their form and record endpoints below `/forms` and `/data-sources/{id}`. A Plugin Manifest API 3 plugin that declares connections has connection records at `GET`/`POST /plugins/{pluginId}/connections` and `GET`/`PUT`/`DELETE /plugins/{pluginId}/connections/{connectionId}`. The network consents change only through `PUT /plugins/{pluginId}/connections/{connectionId}/consents`. Reading needs `plugins.use`; every change needs `plugins.manage` with CSRF. An update needs `expectedRevision`, a changed origin clears the consents, and a referenced connection answers `409 plugin_connection_in_use`. An `oauth2` connection also takes `clientId` and a write-only `clientSecret`, and has `POST .../oauth/start`, `POST .../oauth/complete` (Studio session and CSRF only), and `POST .../oauth/disconnect`. The provider redirects to `GET /plugins/{pluginId}/connections/{connectionId}/callback`, which needs no credential, changes nothing, and redirects to the connection's fixed Studio page with the answer in the URL fragment. A connected record answers `409 plugin_connection_connected` to a delete. A plugin that declares feeds has `GET /plugins/{pluginId}/feeds`, `GET /plugins/{pluginId}/feeds/{datasetId}/records` (both `plugins.use`), and `PUT /plugins/{pluginId}/feeds/{datasetId}/overrides` (`plugins.manage` with CSRF). See [Plugin feeds](plugin-feeds.md). Tilecast is the OAuth client of the provider here; this is separate from the first-party OAuth server below. See [Plugin connections](plugin-connections.md). A version 5 extension package has organization settings at `GET /packages/{packageId}/settings/organization` (`plugins.use`) and `PUT /packages/{packageId}/settings/organization` (`plugins.manage` with CSRF and `expectedRevision`), and its connection records at `/plugins/{packageId}/connections` with the routes above. A package connection has fixed origins, so it has no consents and no OAuth routes. Removal of the package deletes its settings, secrets, and connection records. See [Extension packages](packages.md#settings-and-connections). The Dependency Explorer is a Studio system tool at `GET /plugins/dependency-graph`. Old Players may send a `noiseMeter` object on `POST /player/heartbeat`; the server accepts and ignores it without storing history or updating status. See [Installable built-in plugins](plugins.md) for the current contract.

## Playback Plan

`GET /api/v1/screens/{id}/playback-plan` returns structured expected-selection
evidence. The route requires management authentication, the `read` scope,
and access to the Screen. Omit `at` for captured server time. Use one RFC 3339
`at` instant with a time zone to inspect another time.

Current and future requests use current configuration. Past requests use
recorded expected playback windows. Historical gaps remain explicit. Current
selection includes schedule reasoning, manifest synchronization, and Widget
capability assessment. These reports do not prove actual playback. See
[Playback Plan evidence](playback-plan.md) for the contract and limits.

## Browser Player authentication

Browser Player is available by default. See [Browser Player](browser-player.md) for its host contract, features and remaining validation coverage.
The `/api/v1/player/browser/` endpoints provide recovery, enrollment,
single-use key challenges, session renewal, session metadata, and current Server selection.
They require same-origin HTTPS requests.
The session cookie is independent from Studio authentication.
Shared Player endpoints accept this cookie only for the Browser Player route allowlist.
`GET /api/v1/player/browser/selection` can return `current.upcoming` for the
bound Screen. Each interval contains the Server decision for its start time.
The synchronization record identifies the manifest version for all intervals.
The optional `playbackAnchor` is the original start of the selected
schedule occurrence, takeover or Quick Present session.
Native platform administration and update endpoints do not accept it.
See [Browser Player architecture](browser-player.md) and the OpenAPI contract.

An Owner or Administrator can create a Browser Player slot through
`POST /api/v1/screens/browser`.
The Screen remains `awaiting_player` until enrollment or recovery completes.
A device-key challenge returns `nonce`, `message`, and `expiresAt`.
The key signs the exact `message`. The Server rebuilds it and rejects a signature over the nonce alone.
Recovery credentials authorize only that slot.
Creation and regeneration return the recovery secret once.
The Server stores only its SHA-256 digest.
Revoking the Screen also disables recovery and revokes its bindings.

## System

- `GET /healthz` — process liveness; does not depend on PostgreSQL.
- `GET /readyz` — readiness; returns 503 when PostgreSQL, writable media storage, FFmpeg, or FFprobe is unavailable.
- `GET /api/v1/system/health` — versioned liveness response.
- `GET /api/v1/system/identity` — public, safe installation bootstrap identity.
- `GET /api/v1/system/mosaic`, `GET /api/v1/system/mosaic/preview`, `PUT /api/v1/system/mosaic/preferences`, `POST /api/v1/system/mosaic/prompt`, `POST /api/v1/system/mosaic/report`, `POST /api/v1/system/mosaic/deletion` — Mosaic consent, report preview, manual report and deletion. They need `system.manage`. See [Mosaic](mosaic.md).

## Linux provisioning

Provisioning routes are public because a new player has no credential until it
pairs. They are rate-limited and expose only embedded installer assets or
verified artifacts selected by the operator.

- `GET /install.sh` — Retired Legacy Linux recovery script with this server's public URL embedded by default. It refuses fresh installations and account creation. Use `?network=local` to embed the configured local Player origin; `?network=public` explicitly selects the default.
- `GET /install-airplay.sh` — AirPlay support installer with this server's public URL embedded.
- `GET /install/tilecast-player.service` — managed Linux user-service template.
- `GET /api/v1/install/linux` — metadata and SHA-256 for the latest stable, verified, cached Linux Player release.
- `GET|HEAD /api/v1/install/linux/artifact` — that verified AppImage.
- `GET|HEAD /api/v1/install/airplay/uxplay` — embedded UxPlay 1.73.6 source archive.
- `GET /api/v1/install/airplay/uxplay.sha256` — pinned SHA-256 for that archive.
- `GET /install-presentation-network.sh` — Linux installer for the root-owned
  `tilecast-networkd` helper.
- `GET /install/tilecast-networkd.service` — the helper's systemd unit.
- `GET|HEAD /api/v1/install/presentation-network/helper` and
  `GET /api/v1/install/presentation-network/helper.sha256` — the embedded,
  checksum-pinned helper and its checksum.

The AirPlay installer verifies the published checksum against its own pinned
value before downloading and again against the archive bytes before building.
It does not direct the signage player to GitHub or any other source-code host.

## Studio player setup

These authenticated, read-only endpoints are rate-limited and require the `screen.pair` capability and read scope.

- `GET /api/v1/install/options` — canonical server URL and the latest available cached, verified Stable Android and Windows releases per family and architecture (requires `screen.pair`).
- `GET /api/v1/install/native/{id}` — download an exact cached, verified Stable Android or Windows release by ID (requires `screen.pair`; no public access).
- `POST /api/v1/install/prepare` — cache the newest Stable Android, Windows or Edge release for one device so setup can offer it; reads the provider release list first when none is listed (requires `player.releases` and CSRF). See [Setup downloads](player-updates.md#setup-downloads).
- `GET /api/v1/install/prepare` — the same state without starting a download (requires `screen.pair`).

## Presentation Networks

Presentation Networks are organization-level Wi-Fi definitions for supported
Linux Players. The normal dashboard routes require an Owner or Administrator;
every mutation requires the session's `X-CSRF-Token`. Responses contain SSID,
authentication metadata, revision, assignment count, and `credentialSet`, but
never the PSK/password or its encrypted database envelope.

- `GET /api/v1/presentation-networks` — list redacted networks, whether the
  server encryption key is available, and the supported authentication types.
- `POST /api/v1/presentation-networks` — create a network. The body requires
  `name`, `ssid`, `hidden`, `security`, and a write-only `secret`.
- `GET /api/v1/presentation-networks/{id}` — read redacted network detail and
  assignments.
- `PATCH /api/v1/presentation-networks/{id}` — update metadata. Include
  `secret` only to rotate the credential; omitting it retains the saved value.
- `DELETE /api/v1/presentation-networks/{id}` — delete the network, cascade its
  assignments, and revise affected player configuration.
- `PUT /api/v1/presentation-networks/{id}/screens` — replace the assigned
  Linux screen IDs (at most 500).
- `GET /api/v1/screens/{id}/presentation-network` — read server-derived
  readiness, helper, Wi-Fi, revision, failure, and wired-address state.
- `PUT /api/v1/screens/{id}/presentation-network` — assign one network to a
  Linux screen.
- `DELETE /api/v1/screens/{id}/presentation-network` — remove that assignment.
- `POST /api/v1/presentation-networks/{id}/test` — queue a bounded connection
  test for an assigned Linux screen. Its durable command carries only the
  network ID, timeout, and screen ID; it never carries a credential.

Readiness states include `not_applicable`, `network_manager_unavailable`,
`helper_missing`, `helper_unhealthy`, `unsupported`,
`wifi_adapter_unavailable`, `unassigned`, `reporting_pending`, `connected`,
`failed`, `configuration_pending`, and `ready`. Failure codes such as
`authentication_failed`, `ssid_not_found`, `dhcp_timeout`, and
`ethernet_default_route_lost` are safe, bounded identifiers from the Linux
Player and are translated into operator-facing detail by the server.

The only secret-bearing route is `GET /api/v1/player/presentation-network`.
It requires the permanent device Bearer credential, derives the network from
the authenticated screen's assignment, accepts no network ID, and returns
`Cache-Control: no-store` and `Pragma: no-cache`. A dashboard cookie is not a
player credential, and a player credential is not a dashboard session. The
plaintext credential is returned only to that assigned player so it can create
the temporary NetworkManager profile; it is never included in `/player/config`,
AirPlay commands, audit metadata, logs, or Studio responses. See
[Presentation Networks](presentation-networks.md) for the external encryption
key and recovery implications.

## Authentication

- `GET /api/v1/auth/status` — returns `setupRequired`, `setupCodeRequired` (only while setup is required on an installation with a setup code), `authenticated`, `passkeysAvailable`, `passkeysUnavailableReason`, and, for a valid session, the user, CSRF token, `authMethod`, and `mfaEnrollmentRequired`. A signed-out response after setup also returns `loginBackground`: `default` when the built-in sign-in artwork applies, or `custom` when an administrator chose an image. The sign-in page uses it to decide whether to request `GET /api/v1/auth/background`.
- `POST /api/v1/auth/setup/code` — checks the setup code without consuming it or creating an account. It shares the setup code and authentication rate limits. Container installations return `setup_code_not_used`.
- `POST /api/v1/auth/setup` — creates the single organization and first owner. After setup is complete, the endpoint returns `409 setup_complete`. While setup is open and `TILECAST_SETUP_CODE_FILE` is set (Tilecast Managed), the body must carry `setupCode`. A missing, wrong, or expired code returns `403` (`setup_code_required`, `setup_code_invalid`, `setup_code_expired`). Ten wrong codes in 15 minutes return `429 setup_code_locked`. The optional `timezone` is a canonical IANA timezone that becomes `organization.timezone` and the schedule default. An invalid value returns `422 validation_failed`. When it is omitted, the organization starts with UTC.
- `POST /api/v1/auth/login` — verifies a password. Creates a session, or returns a multi-factor challenge.
- `POST /api/v1/auth/logout` — revokes the current session. Requires the session cookie and `X-CSRF-Token` header.

Setup body:

```json
{
  "organizationName": "North Library",
  "ownerName": "Taylor Morgan",
  "username": "owner@example.org",
  "password": "a long unique password"
}
```

Login body:

```json
{ "username": "owner@example.org", "password": "a long unique password" }
```

In Demo Mode (`TILECAST_ENV=demo`), the status response also contains `"demoMode": true`, and a request with no valid session receives a new session for the demo Owner with `authMethod` `demo`. Two Demo Mode endpoints exist only on such an installation:

- `GET /api/v1/demo` — returns the scenario and the state of each simulated player.
- `POST /api/v1/demo/reset` — replaces all data with a scenario, for example `{ "scenario": "basic" }`. Requires the Owner role and `X-CSRF-Token`. Refer to [`demo-mode.md`](demo-mode.md).

Authentication and setup are rate-limited per client address. In 10 minutes, one address can send 10 requests that fail and 300 requests in total. A request that succeeds does not count against the limit of 10. The Server reads the client address from `X-Forwarded-For` only when the request comes from a proxy in `TILECAST_TRUSTED_PROXIES`.

A new password must have at least 12 characters and must not contain only spaces.

When `TILECAST_COOKIE_SECURE=true`, the Server sends `Strict-Transport-Security: max-age=15552000`.

## Multi-factor authentication

A correct password on an account with a confirmed second factor does **not** create a session. The response instead carries a single-use challenge, and no cookie is set until the second factor is presented:

```json
{
  "data": {
    "mfaRequired": true,
    "challengeToken": "…",
    "methods": ["totp", "passkey", "recovery_code"]
  }
}
```

Challenges expire after ten minutes, are stored only as a SHA-256 hash, and are destroyed after five incorrect attempts.

- `POST /api/v1/auth/mfa/verify` — completes a challenge with `{ "challengeToken": "…", "code": "…" }`. The code may be an authenticator code or a recovery code; the server decides which.
- `POST /api/v1/auth/mfa/passkey/options` — exchanges a pending challenge for a WebAuthn assertion request restricted to that account's credentials.
- `POST /api/v1/auth/passkey/login/options` — starts a discoverable (username-free) WebAuthn ceremony.
- `POST /api/v1/auth/passkey/login` — posts the raw WebAuthn assertion with the challenge in an `X-MFA-Challenge` header. A verified passkey satisfies multi-factor authentication on its own.

Every path that produces a session returns the same shape:

```json
{
  "data": {
    "user": {},
    "csrfToken": "…",
    "authMethod": "totp",
    "mfaEnrollmentRequired": false
  }
}
```

`authMethod` is one of `password`, `totp`, `passkey`, or `recovery_code`.

When `security.mfa_required_scope` covers a user's role and that user has no factor, the session is issued with `mfaEnrollmentRequired: true`. Such a session reaches only `/auth/*` and `/me/security/*`; every other dashboard route answers `403 mfa_enrollment_required` until a factor is enrolled. The flag clears in place, so enrollment does not require signing in again.

### Managing your own factors

These endpoints require the session cookie, and mutations require `X-CSRF-Token`. Adding a factor, removing a factor, and generating recovery codes additionally require the account password in the body, so a borrowed session cannot change sign-in security on its own. A borrowed session that could add a factor could use it to sign in again after the session is revoked.

- `GET /api/v1/me/security` — enrollment state, passkey list, remaining recovery codes, passkey availability, and the `relyingPartyId` and `userHandle` the browser needs to report accepted credentials back to the user's passkey provider.
- `POST /api/v1/me/security/totp` — returns a provisioning URI and typed secret for a new, unconfirmed authenticator.
- `POST /api/v1/me/security/totp/confirm` — activates it with `{ "code": "123456", "password": "…" }`.
- `POST /api/v1/me/security/totp/remove` — requires `{ "password": "…" }`.
- `POST /api/v1/me/security/recovery-codes` — replaces every unused code and returns the ten new ones exactly once.
- `POST /api/v1/me/security/passkeys/options` — requires `{ "password": "…" }` and begins WebAuthn registration.
- `POST /api/v1/me/security/passkeys` — posts the raw credential with `X-MFA-Challenge`. Only the challenge token from the options request is accepted, so this step does not ask for the password again. The passkey is named from the authenticator's AAGUID; no name is accepted.
- `PATCH /api/v1/me/security/passkeys/{id}` — renames a passkey.
- `POST /api/v1/me/security/passkeys/{id}/remove` — requires `{ "password": "…" }`.
- `GET /api/v1/me/security/grants` — lists this account's OAuth authorization grants newest first, revoked included.
- `DELETE /api/v1/me/security/grants/{id}` — revokes one grant and every token under it, effective immediately. Personal access tokens are revoked through this same endpoint.
- `GET /api/v1/me/security/pats?search=` — lists this account's personal access tokens newest first with display metadata only, never secrets. Expired and revoked tokens stay listed until explicitly revoked.
- `POST /api/v1/me/security/pats` — enrolled session plus CSRF, or a Bearer [REDACTED] the admin scope. Creates a named personal access token (`{ "name", "scopes", "expiresInDays" }`, lifetime one of 7, 30, 90, or 365 days — there is no permanent token) and returns the plaintext secret exactly once. Only SHA-256 hashes are stored.

### First-party OAuth clients

The installation acts as its own authorization server for first-party clients. It uses authorization codes with PKCE S256 and approval in Studio at `/oauth/approve`. The CLI and MCP use loopback redirects. The iOS app uses the fixed `tilecast-ios://oauth/callback` redirect. There is no client registration UI. The client IDs `tilecast-cli`, `tilecast-mcp`, `tilecast-ios`, and `tilecast-watchos` are constants in code, not database rows. `tilecast-watchos` has no browser authorization: the iPhone app delegates it. Personal access tokens use the generic grant table without an OAuth client.

- `GET /api/v1/oauth/authorize` — enrolled session. Describes the request (client, scopes, redirect) for the approval screen. Stores nothing.
- `POST /api/v1/oauth/approve` — enrolled session plus CSRF. Records the grant and returns the validated redirect carrying the single-use, ten-minute code, the state, and `iss` (RFC 9207): the approval page's origin from the browser's `Origin` header. A `tilecast-ios` approval without a usable `Origin` is refused with `invalid_request` instead of returning a redirect without `iss`.
- `POST /api/v1/oauth/deny` — answers the client with `access_denied` and records nothing. A `tilecast-ios` denial without a usable `Origin` is refused the same way.
- `POST /api/v1/oauth/token` — public and rate-limited. Exchanges a code with its verifier, or rotates a refresh token. The first exchange that finds the code uses it, also when the exchange fails for another client, redirect, or verifier. Access tokens live fifteen minutes; refresh tokens live thirty days and rotate on every use. Reusing a rotated refresh token revokes the whole grant.
- `POST /api/v1/oauth/ios-session` — public and rate-limited. The Tilecast for iOS bootstrap. `authorization_code` exchanges an iOS code with its verifier, sets a normal Studio cookie, and returns the grant's native credential in an optional `credential` object. `refresh_token` rotates a `tilecast-ios` refresh token, and sets a new Studio cookie only with `studio_session: true`. When the session cannot start during a refresh, the rotated credential is still returned with `authenticated: false` and no cookie. A Studio session passes every scope check, so the grant must hold the `read`, `write`, and `admin` scopes. A narrower code is refused with `invalid_scope` and its grant is revoked. A narrower refresh returns the rotated credential with `authenticated: false`. A refresh token of another client is refused before it is consumed. The Studio session belongs to the grant: revoking the grant ends the session, and signing the session out revokes the grant. The `tilecast-ios` client cannot use the general token endpoint for codes or refresh tokens.
- `POST /api/v1/oauth/revoke` — public and rate-limited. Revokes the grant behind the presented credential.
- `POST /api/v1/oauth/watch-delegations` — rate-limited. It requires the bearer credential of a live `tilecast-ios` grant and `read` scope. A Studio session and every other client are refused with `403 ios_credential_required`. The body carries the PKCE S256 `codeChallenge` that the Apple Watch made. The Server creates a `tilecast-watchos` grant as a child of the presenting grant, with at most `read` and `write` scope, and returns a single-use code that expires after five minutes. The Watch redeems the code at `POST /api/v1/oauth/token` with `client_id` `tilecast-watchos`, `redirect_uri` `urn:tilecast:watch-delegation`, and its verifier, and then rotates its own refresh token at the same endpoint. A new delegation revokes the earlier Watch grants of the same parent. A database trigger revokes every child grant when its parent is revoked, on every revocation path: sign-out, account security, refresh token reuse, a password change, and deactivation.

Scopes are `read`, `write`, and `admin`. Grants always intersect the user's current role and screen access at use time, so disabling an account or narrowing its access takes effect immediately.

Personal access tokens ride the same grant model with their own `tcp_` prefix, so a secret always reveals its kind. They are created directly in Studio (creation form, then a confirmation screen showing the secret once) rather than through a client approval flow. Every token expires — the lifespan picker offers 7, 30, 90, or 365 days and permanence is not an option. An expired token is inert for authentication but stays listed with its name, scopes, and expiry until explicitly revoked; there is no renewal, so a token that must live longer is replaced by creating a new one. Scripts and CI present a token with `TILECAST_URL` plus `TILECAST_TOKEN` environment variables.

### Management authentication

Management routes share one boundary, `requireUser`, and each route then names the capability it needs with `requireCapability`. The principal carries the effective capabilities of the live role, so a bearer credential and a session reach the same decision. See [Access control](access-control.md). `requireUser` accepts either an enrolled dashboard session cookie or `Authorization: Bearer` with an OAuth access token (`tca_`) or personal access token (`tcp_`). Both produce the same principal: the live user row, so disabling an account or changing its role or screen scope takes effect on the next request, with the grant contributing only its identity and scope ceiling. The credential source is explicit: a request carrying an `Authorization` header is authenticated as that Bearer [REDACTED] not at all, and never falls back to an ambient browser cookie. Device credentials (`tc_device_`), integration tokens (`tci_`), and refresh secrets are never accepted here, exactly as sessions are never accepted as player credentials.

Grant scopes are hierarchical — `admin` implies `write` implies `read` — and every management route names the scope it needs: reads take `read`, mutations take `write`, and user, token, grant, backup, and security administration take `admin` on top of the capability check. A user who owes the organization a second factor is gated with `mfa_enrollment_required` on either credential.

CSRF depends on the credential type. Cookie-backed browser requests require `X-CSRF-Token` on unsafe methods, exactly as before. Bearer requests never send it and are never asked for it. Browser security ceremonies stay session-only: MFA enrollment and removal, passkeys, recovery codes, logout, and OAuth approval/denial refuse bearer credentials outright.

Audit rows follow the grant, never the ambient cookie. OAuth calls from the CLI carry the `cli` surface. MCP calls carry `mcp`, including when the MCP process uses a stored CLI OAuth grant and sends its fixed `tilecast-mcp` agent. This caller label is audit metadata only; the grant still controls authorization. Personal access tokens, usable by any API client, carry the `api` surface with the token name.

### Native operational status

Native clients read the fleet through `GET /api/v1/operations/fleet`, `GET /api/v1/operations/screens`, `GET /api/v1/operations/screens/{id}`, `GET /api/v1/operations/content`, `GET /api/v1/operations/activity`, `GET /api/v1/operations/groups/{id}`, `POST /api/v1/operations/groups/{id}/commands`, and `GET /api/v1/operations/deployments/{id}`. The Apple Watch app, its widgets, and Player update Live Activities use them with a bearer credential. The responses use open schemas and come from the same authorities as Studio. See [Operational status for native clients](operations-status.md).

### Administrative reset

- `POST /api/v1/users/{id}/security/reset` — Owner/Administrator only, with the same role and access rules as editing that user. Clears the authenticator, every passkey, and all recovery codes, revokes the account's sessions, and writes an `auth.mfa.reset` audit entry. The caller's own account returns `403 cannot_reset_own_security`, because removing your own factors requires your password.
- `DELETE /api/v1/users/{id}` deactivates an account and revokes its sessions. `DELETE /api/v1/users/{id}/permanent` permanently removes an already-inactive account, its account-owned preferences and credentials, and clears its attribution from retained records. Both operations use the normal user-management role hierarchy, require CSRF, forbid deleting the current account, and write audit entries.

Passkeys require a secure browser context and a registrable domain. On a plain-HTTP LAN installation the ceremonies are refused with `409 passkeys_unavailable` and the reason is reported through `passkeysUnavailableReason` so Studio can hide the affordance. Authenticator apps and recovery codes work on every installation. See [multi-factor-authentication.md](multi-factor-authentication.md).

## Player bootstrap and authentication

- `POST /api/v1/player/pairing-sessions` — public, rate-limited pairing request.
- `GET /api/v1/player/pairing-sessions/{id}` — requires `Authorization: Pairing <poll-secret>`.
- `POST /api/v1/player/enroll` — exchanges a one-time enrollment token.
- `POST /api/v1/player/heartbeat` — requires a device Bearer credential.
- `POST /api/v1/player/liveness` — requires a device Bearer credential and updates only the authenticated contact timestamp; it accepts an empty JSON object and never replaces playback status.
- `GET /api/v1/player/socket` — authenticated WebSocket protocol version 1.

Device authentication errors use distinct codes: `device_credential_required`, `device_credential_invalid`, `device_credential_revoked`, and `screen_disabled`. Device credentials cannot authenticate dashboard endpoints.

## Screen administration

All screen routes require a dashboard session. Mutations also require `X-CSRF-Token`. Approval, rejection, updates, disable, enable, and revocation require Owner or Administrator.

Locations are reusable building or campus records. `GET /api/v1/locations` returns structured addresses, optional decimal coordinates, timestamps, and an assigned-screen count. Owner and Administrator may `POST /api/v1/locations`, `PATCH /api/v1/locations/{id}`, and `DELETE /api/v1/locations/{id}`. Names are unique case-insensitively within the installation. A location with assigned screens cannot be deleted and returns `409`; screens must first be reassigned or unassigned.

Screens reference an optional `locationId` and carry independent optional `roomName` and `roomNumber` values. Screen responses include the resolved location name for compact compatibility plus `locationDetails` for structured address display. Pairing approval and screen updates accept `locationId`, `roomName`, and `roomNumber`; they no longer store a duplicated free-text building name. Migration 51 trims existing names, merges case-insensitive duplicates, creates one reusable record per normalized name, and preserves every screen relationship.

- `GET /api/v1/screens`
- `GET /api/v1/screens/{id}`
- `GET /api/v1/screens/pairing/pending`
- `POST /api/v1/screens/pairing/resolve`
- `POST /api/v1/screens/pairing/{id}/approve` — accepts `replaceExistingCredential` (default `false`) for credential repair, or `replaceHardware` plus `replacementScreenId` for hardware replacement. Hardware replacement preserves the selected logical screen and retires the previous credential only after enrollment succeeds. An existing active credential otherwise returns `pairing_recovery_required`.
- `POST /api/v1/screens/pairing/{id}/reject`
- `GET /api/v1/screens/{id}/player-history` — returns current and retired physical player records for the logical screen.
- `PATCH /api/v1/screens/{id}`
- `POST /api/v1/screens/{id}/disable`
- `POST /api/v1/screens/{id}/enable`
- `POST /api/v1/screens/{id}/revoke`
- `GET /api/v1/locations`
- `POST /api/v1/locations`
- `PATCH /api/v1/locations/{id}`
- `DELETE /api/v1/locations/{id}`

The machine-readable subset is in [`openapi.yaml`](openapi.yaml). `pluginctl` generates that file from [`openapi/core.yaml`](openapi/core.yaml) and the `api/openapi.yaml` fragment of each plugin. Edit the source files, then run `npm run plugins:generate`. Refer to [`plugin-api.md`](plugin-api.md#openapi).

Three gates protect the contract. `npm run plugins:check` enforces per-operation conformance (stable operation identifiers, useful descriptions, typed parameters and responses, and authentication evidence). `npm run openapi:lint` requires zero Redocly structural errors on the composed file; warnings remain visible and the policy for each warning class is recorded in `redocly.yaml`. `npm run openapi:compat` fails on breaking changes against the pull request base revision, so a pull request cannot silently remove or narrow a shipped field. The Go route-contract test (`TestRouteContractParity` in `apps/server/internal/httpapi`) walks the real Chi router and fails when a served route lacks a contract entry. The request-contract test (`TestRequestContractParity`, same package) reads each handler and fails when the handler decodes a JSON body, or reads a literal query key, that the contract does not describe. `npm run plugins:check` also rejects an object schema that has no properties and no `additionalProperties`: the generated TypeScript type for such a schema accepts no key. Use `additionalProperties: true` for a map that is open on purpose. The generated TypeScript contract (`@tilecast/api-schema`) and the generated Go client (`packages/api-client`) are both rebuilt by `make generate` and pinned by `make generated-check`.

## Media uploads and library

All routes below require a dashboard session. Each route needs a `media.*` capability, and content access decides which assets the account reaches. The built-in Owner, Administrator, Editor, and Contributor roles may upload and edit media; Viewer is read-only. See [Access control](access-control.md). Every mutation requires `X-CSRF-Token`.

- `POST /api/v1/uploads` creates a 24-hour resumable session. The body may name a destination `folderId`. An account with the whole library may omit it, and the asset is then created at the library root. An account with restricted content access must name one of its folders: a missing `folderId` answers `422 upload_folder_required`, and a folder outside the account's access answers `404`. The Server authorizes the folder when the session is created and again, inside the transaction that creates the asset, when the upload completes. The client does not repeat the folder at completion.
- `HEAD /api/v1/uploads/{id}` returns `Upload-Offset`, `Upload-Length`, `Upload-Status`, and `Upload-Expires`.
- `PATCH /api/v1/uploads/{id}` accepts `application/offset+octet-stream` and requires the exact `Upload-Offset`. A mismatch returns `409 upload_offset_mismatch` without moving the accepted offset.
- `POST /api/v1/uploads/{id}/complete` validates size, synchronizes the file, hashes it, detects its actual type, atomically promotes it, creates the asset and original variant, and queues inspection. Repeating completion after success returns the same asset.
- `DELETE /api/v1/uploads/{id}` cancels an unfinished upload and removes temporary bytes. The account that started the upload may cancel it after its access is revoked.
- `GET /api/v1/assets` is paginated and supports `search`, `type`, `status`, `folderId`, `collectionId`, `tagId`, `sort`, `page`, and `pageSize` (maximum 100). Active content is returned by default; `archived=true` returns manually archived content plus content whose `expiresAt` has elapsed. This time-based transition is computed against the database clock, so it needs no cleanup job or browser session.
- `POST /api/v1/assets/archive` moves 1–100 unused assets out of the active library without deleting their files or folder, collection, and tag organization. The transaction is rejected if any selected asset is missing or still used by a playlist, Layout, Widget, or shared setting.
- `POST /api/v1/assets/restore` returns 1–100 archived or expired assets to the active library while preserving organization. Restoring expired content clears its elapsed `expiresAt`; restoring manually archived content preserves a future expiration.
- `GET` and `PATCH /api/v1/assets/{id}` read or edit an active asset. `DELETE /api/v1/assets/{id}` permanently soft-deletes an active or archived asset and queues file cleanup; Studio presents this operation only from Archive.
- `POST /api/v1/assets/{id}/retry` retries a failed processing pipeline.
- `GET /api/v1/assets/{id}/thumbnail` streams the authenticated thumbnail or poster.
- `GET` and `HEAD /api/v1/assets/{id}/preview` stream the authenticated, player-compatible image or video variant for Studio previews, including byte-range requests.

Uploaded filenames are display metadata only. API responses never include a storage key or filesystem path. Safe media errors include `unsupported_media_type`, `upload_too_large`, `upload_offset_mismatch`, `upload_expired`, `upload_incomplete`, `insufficient_storage`, `media_inspection_failed`, `media_processing_failed`, and `media_variant_unavailable`.

### Content organization

Folders, collections, and tags are installation-scoped metadata. Authenticated users can list them through `GET /api/v1/content-folders`, `/content-collections`, and `/content-tags`. Owner, Administrator, and Editor mutations require CSRF. Creation and deletion use the matching collection route; folders also support `PATCH /content-folders/{id}` for hierarchy and details.

`POST /api/v1/assets/bulk-organize` accepts 1–250 unique `assetIds`, an optional folder assignment, and tag or collection additions/removals. It validates every asset and referenced organization record before applying an all-or-nothing transaction. Deleting a folder moves its direct content to Unfiled and moves child folders to the root. Deleting a tag or collection removes only its relationships and never deletes content; deleting a tag referenced by a tag-driven playlist is refused until the playlist rule is changed. Tag changes invalidate affected tag-driven playlist manifests; folders and collections remain Studio-only metadata.

## Player media delivery

`GET` and `HEAD /api/v1/player/assets/{assetId}/variants/{variantId}` require an active device Bearer credential. Only ready, non-deleted, player-compatible variants are served. Disabled screens and revoked credentials are rejected before file access.

Responses include a hash-derived ETag, correct MIME type and length, and `Accept-Ranges: bytes`. Standard full, initial, middle, suffix, unsatisfiable, `If-Range`, and `If-None-Match` behavior is provided without loading the complete file into memory. Range reads are not audit events.

`GET` and `HEAD /api/v1/player/packages/{packageId}/widgets/{widgetId}` use the same device authentication and serve the installed, verified execution bundle for an external Widget contribution. Unknown packages, unknown Widgets, missing bundles, and malformed IDs return 404 `package_widget_unavailable`. See [Extension packages](packages.md) for the delivery rules.

`GET` and `HEAD /api/v1/player/packages/{packageId}/widgets/{widgetId}/frame` use the same device authentication and serve the deterministic sandbox frame assembled over that verified bundle: the exact bytes, SHA-256, and size the v19 manifest claim names. The response carries the Player frame `sandbox` Content-Security-Policy. Unknown packages, unknown Widgets, missing bundles, and malformed IDs share the same 404 `package_widget_unavailable`.

`GET /api/v1/packages/{packageId}/widgets/{widgetId}/preview` serves the gallery image of the contribution as `image/webp` for the Widget Explorer. It needs the same capabilities as the frame. The response is immutable: the catalog URL carries the image hash. Unknown packages, unknown Widgets, missing images, and malformed IDs share the same 404 `package_widget_unavailable`.

`GET /api/v1/packages/{packageId}/widgets/{widgetId}/frame` serves the same contribution as a sandboxed frame document for Studio previews: the generated bootstrap with the verified bundle interpolated. It needs `widgets.read`, `playlists.read`, or `layouts.read`. The response carries a `sandbox` Content-Security-Policy without `allow-same-origin`, so the document runs at an opaque origin even when opened top-level, and `X-Frame-Options: SAMEORIGIN` permits the Studio iframe. The policy allows only `data:` and `blob:` image, media, and font sources. Studio reads each granted preview media URL itself and sends the bytes to the frame, so the frame makes no request. Unknown packages, unknown Widgets, missing bundles, and malformed IDs share the same 404 `package_widget_unavailable`. See [Widget sandbox spike](records/widget-sandbox-spike.md) for the isolation design and measurements.

`GET /api/v1/packages/{packageId}/studio/frame` serves the Studio interface entry page of an installed version 2 package with the same opaque-origin sandbox policy. `POST /api/v1/packages/{packageId}/studio/bridge` relays one Studio interface call into the package guest with the dashboard session and CSRF token the frame cannot hold; Owner or Administrator only. The request carries base64 input, and a successful invocation answers 200 with the guest status code and base64 output. `GET /api/v1/packages/{packageId}/jobs` reports the declared background jobs with the scheduler cursor. See [Extension packages](packages.md) for the runtime contract.

## Playlists, assignments, and manifests

Owner, Administrator, and Editor may create, edit, duplicate, reorder, or delete unassigned playlists; Viewer is read-only. `POST /api/v1/playlists` requires a `sourceType` of `static` or `tag`, so Studio can create a standard manual timeline or an initially empty tag-driven playlist in one operation. Items accept only ready image/video assets with a player-compatible variant. Images require a positive duration, video offsets must remain within trusted duration, and reordering must contain every item exactly once. An image item that omits `durationMs` without opting into Player defaults receives the `player.playback.default_image_duration_seconds` organization setting (10 seconds when unset); an explicit zero or negative duration is still rejected.

Media assets may define optional `availableFrom` and `expiresAt` RFC 3339 timestamps through `PATCH /api/v1/assets/{id}` with `availabilitySet: true`. The start is inclusive and expiration is exclusive. The manifest carries both values on every playlist item, and the Player filters and reevaluates them against its server-corrected clock, including from a cached manifest while offline. Layout placements, layout backgrounds, Widget/fallback images, branding assets, and plugin assets use the same exact-variant and availability rules.

Playlist item inputs may set `usePlayerDefaults: true`. The effective Player configuration then supplies volume, fit, image duration, transition, audio, and resume behavior on both Android and Linux, including items inside layout playlist zones. The flag is explicit so authored item values remain deterministic when it is false.

`PUT /api/v1/playlists/{id}/tag-rule` switches a playlist between a manual timeline and an automatically populated media timeline. An enabled rule contains 1–20 tag IDs, `match: "any" | "all"`, and an image duration from one second through 24 hours. Tag playlists include only ready library images and videos with a playable variant, sort deterministically by name and ID, use full-length video, and retain their manual items so switching back to manual restores the previous timeline. Direct item mutations are rejected while the tag rule is active.

Assignment validation uses the published tag rule and its matching media. Retained manual items do not count as tag playlist content. A tag playlist with no matching ready media is rejected. Future-dated matching media can be assigned, but immediate presentation requires at least one item within its availability window.

Tilecast Studio can open a playlist preview in a separate authenticated browser window. The preview follows the saved item order, durations, fit, transitions, video trim points, audio settings, and looping behavior without assigning the playlist to a screen. An image, Widget, or Layout starts its duration when Studio reports it ready. A video advances at its end or at its configured trim point. Images and videos use their playable variants; Widget and Layout items use their generated Studio preview image when available. Migrated Widget items render their real Web Component through the shared Studio preview surface, with Widget ready/empty/error lifecycle driving item readiness; a Widget whose required Data Source fails to load reports an item error instead of going ready. This browser preview is an authoring aid and does not replace validation on an Android TV or Fire TV device.

Direct assignment routes remain `/api/v1/screens/{id}/playlist-assignment` for compatibility; only Owner and Administrator may mutate them. A `PUT` body contains exactly one of `playlistId` or `layoutId`, and a Layout must have a published revision. For a sync-group member the route updates the group-owned presentation and revises every member manifest. Sync groups use the same exclusive body on `/api/v1/screen-groups/{id}/playlist-assignment`. Existing playlist assignments remain intact after migration.

`GET /api/v1/player/manifest` requires an active device credential, supports stable ETags and 304, and returns manifest v11 with a root playlist or Layout presentation. Layout projection contains the immutable published document plus only its required Widgets, playlist zones, Data Sources (bounded cached datasets), and verified media variants. Span screens receive schema 15 with a logical `canvas` and per-screen `viewport`; video variants are server-prepared panel outputs and are not exposed until ready. Reads never advance the manifest version. Any transitive mutation of a referenced playlist, nested playlist, Layout, asset variant, Widget, Website fallback, Data Source, schedule, takeover, Presentation Override, plugin, branding asset, or effective player policy advances the screen manifest version, so a conditional request cannot retain a stale response.

## Display Groups and schedules

The API retains `/screen-groups` paths and legacy `syncGroupId` fields for compatibility, while Studio calls these resources Display Groups. Group responses include `displayMode`, which is `mirror` for existing installations. A database unique constraint permits each screen in at most one Display Group. Adding an already-grouped screen returns `409`; removing a screen preserves the group fallback as that screen's independent assignment. Span geometry is read at `GET /api/v1/screen-groups/{id}/span` and updated at the same path with one non-overlapping panel per member; panel preparation status is included. Authenticated read routes are `GET /api/v1/screen-groups`, `GET /api/v1/screen-groups/{id}`, `GET /api/v1/schedules`, and `GET /api/v1/schedules/{id}`. Owner and Administrator mutations use the documented CSRF header on group create/update/delete and membership routes, schedule create/update/delete, and enable/disable routes.

Owner and Administrator can preview group Display Control coverage at `GET /api/v1/screen-groups/{id}/display-control/preview?commandType=display_power_on` (also `display_power_off`, `display_mute`, or `display_unmute`). The response distinguishes selected, capability-supported, eligible, and unsupported members and includes a capability fingerprint. `POST /api/v1/screen-groups/{id}/display-control` accepts `commandType` and the preview `fingerprint`, then queues the typed command only for eligible members through the persistent Player command system. A changed fingerprint returns `409` so Studio can refresh the preview.

`GET /api/v1/schedules` accepts optional `search`, `enabled` (`true` or `false`), `type` (`weekly` or `one_time`), `presentationType` (`playlist`, `layout`, or `display_control`), `sort` (`updated`, `name`, or `priority`), `page`, and `pageSize`. A value outside its set returns `400 invalid_request`. The count and the page use one predicate, so `total` is the size of the filtered result. Each sort ends with the schedule id, so paging is stable. `updated` is the default and orders by `updated_at` descending. `name` ignores case. `priority` orders highest first, then by `updated_at` descending. Scoped accounts see the same filters applied before scope filtering, and `total` counts only what they can see.

Schedule targets for a grouped screen are normalized to its sync group, so every member receives the same schedule set. Schedule create, update, and preview inputs contain exactly one of `playlistId`, `layoutId`, or `displayAction`. Display actions are the typed `display_power_on`, `display_power_off`, `display_set_input`, `display_set_volume`, `display_mute`, `display_unmute`, or `display_set_brightness` operations; probe is intentionally not a scheduled action. Existing content schedules remain intact. Android screens reject display-control-only schedules with `422 display_control_unsupported` until a matching capability exists. Hardware replacement approval and enrollment return `409 state_conflict` when a non-Linux Player would replace a screen that a display-control schedule targets directly or through a Display Group. Linux reports its provider and applies the action. `POST /api/v1/schedules/preview` returns precedence-ordered applicable schedules, conflicts, fallback content, winner, and next transition using the production resolver. Players resolve content and Display Control policy windows locally, including while offline.

`POST /api/v1/schedules/preflight` checks a proposed schedule without saving it. Every role can call it, and each target must be inside the screen scope of the caller. The body contains `proposedSchedule`, which uses the same fields as a schedule create, and `scheduleId` when the draft edits a saved schedule. The server leaves the saved copy of `scheduleId` out of the comparison, so a schedule never competes with its own earlier version. The `name` and `description` do not change what plays, so a draft with no name can be checked. The server expands every target screen and Display Group, counts each screen one time, and finds the next occurrence of the draft in the timezone of the draft. A running occurrence is checked at the current time. The server then ranks the draft and the other enabled schedules on each screen at that instant with the same resolver that Players use, including target specificity. A draft that is disabled is checked as if it were enabled; `draftEnabled` reports its real state. The response contains exact counts for the full target set: `targetScreenCount`, `winningScreenCount`, `losingScreenCount`, and `unsupportedScreenCount`. Its `competitors` and `screens` lists are bounded, and `competitorsTruncated` and `screensTruncated` say when a list is cut. Each competitor and each screen that does not show the draft carries a stable reason code from the selection reasons of the playback plan, never a sentence. `issues` lists structured problems. `display_control_unsupported` is blocking: a targeted screen cannot run display control, and a save of the same schedule fails with `422 display_control_unsupported`. `no_upcoming_run` is a warning: the draft does not run again, so `checkedAt` is absent. A draft that is not saved has no stable ID, so a full tie with another schedule is not reported as a win. An account with a screen scope sees the name and ID of a competing schedule only when all targets of that schedule are inside the scope. Other competing schedules keep their counts and reasons, but their name is empty and their ID is a placeholder. The result describes the next occurrence only. It does not describe later occurrences. `POST /api/v1/schedules/preview` remains the inspection of one exact screen at one exact time.

Weekly weekdays are integers `0` (Sunday) through `6` (Saturday). Times are `HH:MM`, dates are `YYYY-MM-DD`, timezones are IANA identifiers, and an end time less than or equal to its start denotes an overnight window.

## Quick Present

`GET /api/v1/presentation-overrides` lists active temporary **Show now** sessions. `POST /api/v1/presentation-overrides` accepts a `targetType` of `screen` or `group`, a ready `contentType` of `playlist`, `layout`, or `asset`, the corresponding IDs, a `durationMinutes` of `5`, `15`, `30`, `60`, or `0` for until stopped, `afterAction: "resume"`, and an explicit `wakeDisplay` boolean. `POST /api/v1/presentation-overrides/{id}/stop` ends a session. Owner and Administrator mutations require CSRF and use the same screen/Display Group authorization as assignment changes.

Quick Present is below Emergency Takeovers and external presentation, including the existing AirPlay runtime, and above normal schedules. An active AirPlay destination returns `409 presentation_conflict`; it is never silently interrupted. Quick Present uses the same nested readiness validator as assignment, schedules, takeovers, and manifest generation, and cannot succeed when the Player cannot produce a valid manifest. It also checks each destination screen's Player capabilities with the assignment check. Expiration advances the affected manifests and causes Players to reevaluate current state rather than restore a saved playback snapshot. See [Quick Present](quick-present.md).

## Display Control

`POST /api/v1/screens/{id}/commands` accepts the capability-gated Display
Control command names documented in [Display Control](display-control.md).
Linux Players report provider and capability snapshots in their authenticated
heartbeat; Android and older Players may omit them. Reliability responses keep
Player status, display power state, policy state, command acknowledgement, and
state confirmation separate. Unsupported controls fail safely and never stop
playback.

## Website assets

`POST /api/v1/assets/websites` creates a ready configuration-only website asset. `PATCH /api/v1/assets/{id}/website` updates its normalized configuration and revises only affected screen manifests. `GET /api/v1/assets/{id}/website/diagnostics` returns safe load timestamps, categorized failure state, reporting screens, allowed hosts, and fallback configuration. Website pages are never fetched as part of save.

Website playlist items require `durationMs` and always use `deliveryPolicy: "stream"`. Manifest schema v3 carries relevant website settings and optional fallback image/variant references. It never includes dashboard users, audit data, credentials, filesystem paths, full player logs, or unrelated websites.

A Website configuration can set `urlTemplatesEnabled` and an optional `dataSourceId`. When `urlTemplatesEnabled` is true, Players expand `{screen.id}`, `{date}`, `{time}`, `{datetime}`, and `{data.*}` in query parameter values, and the Website requires `web.remote` 3 (see [Website URL variables](player-protocol.md#website-url-variables-webremote-3)). Saving a URL that contains one of these placeholders without `urlTemplatesEnabled` fails with a validation error. Setting `dataSourceId` requires `datasource.read` on every create and update that submits it, including URL-only edits, because a changed URL could otherwise send the source's records to another host. The Server does not check that the Data Source exists when it saves; a Player refuses a URL that needs a source it does not have.

Website data clearing is the typed `clear_website_data` persistent player command. It is Owner/Administrator-only and CSRF protected.

## Widgets and Data Sources

Tilecast separates renderable **Widgets** from non-visual **Data Sources**. See [widgets-and-layouts.md](widgets-and-layouts.md) for the full model.

`POST /api/v1/widgets` creates a reusable Widget from the release-owned definition catalog or a retained trusted legacy provider. The optional `folderId` sets the destination. A restricted account must specify a writable folder (`422 widget_folder_required` if omitted, `404 content_folder_not_found` if inaccessible). The Server checks the destination in the creation transaction. Data-driven Widgets reference compatible Data Sources by ID; the server validates source existence, output kind, required fields and types, bounds, enums, colors, URLs, and media references.

Catalog entries with `kind: app` may provision one hidden managed Data Source together with the Widget. Responses expose `authorConfiguration` and `managedDataSourceId`; the normal `configuration` is the compiled server-side form used for dependency and manifest projection. App creation, editing, and duplication manage the source transactionally. Deleting an App deletes an unshared managed source or promotes a source with another consumer to an ordinary shared Data Source. Managed sources are omitted from the normal Data Source gallery but retain refresh diagnostics, usage tracking, manifest dependencies, and database backup behavior.

Widget requests and responses may include nullable authoring-only `presetId` metadata for Leaderboard, Status Board, Queue Board, Schedule / Departures, Opening Hours, and Directory. Presets compile through their underlying generic provider and `presetId` is omitted from Player presentation logic.

Studio renders a hidden canonical 16:9 surface when a native Widget is saved, so the stored thumbnail never depends on the preview size the author had selected. `PUT /api/v1/widgets/{id}/preview-image` accepts only a CSRF-protected 960×540 JPEG of at most 500 KB, validates the image bytes and dimensions server-side, and replaces the prior snapshot. A client that rendered the Widget from an earlier read, such as background snapshot backfill, passes that read's asset `updatedAt` in the optional `renderedUpdatedAt` query parameter. If the Widget changed since, the server refuses the image with `409 widget_preview_stale` and stores nothing. The capture preserves generated `::before`/`::after` content and records capture generation 3 in asset metadata. `GET /api/v1/assets/{id}/thumbnail` serves that private snapshot through the normal asset thumbnail contract. Updating Widget configuration clears the old snapshot before the new render is stored, so the Widgets page never presents stale or hand-built approximations; Widgets without a captured render show an explicit unavailable state. A connected Data Source that fails to load blocks the save instead of storing an empty Widget.

Layout cards follow the same frozen-render contract instead of rebuilding a simplified live SVG. After a draft save, Studio waits for embedded V2 Widgets to reach a settled lifecycle state (ready, intentional empty, or an explicitly handled failure) and then captures the real Layout editor canvas as an aspect-preserving JPEG with a maximum side of 960 pixels; a Widget failure or timeout skips the capture instead of storing a half-rendered thumbnail. Studio uploads the image through CSRF-protected `PUT /api/v1/layouts/{id}/preview-image?draftRevision={revision}`; the revision precondition prevents an older asynchronous capture from replacing a newer draft's image. The upload persists capture generation 1 atomically with the image. Authenticated `GET` on the same path serves the image with private revalidation. Saving a changed draft clears the prior image before the replacement is stored, and the Layouts page shows an explicit unavailable state when no valid snapshot exists. A change to referenced Media, Widget, Playlist, or Data Source content also clears the image in the same transaction as manifest invalidation; the next editor visit captures a replacement without changing either Layout revision. Layout list and detail responses include `hasUnpublishedChanges`, which compares the current draft document with the currently published document; clients must use it instead of comparing the independent draft and published revision counters. They also include `previewCaptureVersion`, so Studio regenerates thumbnails stored by an older pipeline when the editor opens the Layout. Upgrading clears thumbnails stored before the settled-capture pipeline, so the first editor visit after the upgrade stores a fresh one. Layout names and descriptions remain independently editable through `PATCH /api/v1/layouts/{id}` and do not invalidate an otherwise-current render.

`GET /api/v1/content-definitions` returns the Server-owned catalog used by Studio to build galleries, categories, defaults, forms, compatibility filters, field selectors, and validation guidance. Definitions are embedded in Tilecast releases; this endpoint does not accept uploads or third-party code. A Widget definition may include `authoring.preview.time`, a Studio authoring capability that never changes validation or playback. A configuration field may use the `string_list` control, an array of strings bounded by `maximumItems`. A Widget definition from an installed package may include `galleryPreview` (`url`, `width`, `height`), which the Server sets from the image in the package. [Widget authoring](widget-authoring.md) defines the first two, and [Packages](packages.md#widget-gallery-images) defines the third. `GET /api/v1/provider-catalog` remains as a compatibility endpoint.

`GET /api/v1/data-sources` includes the established providers plus the release-defined School Status manual object Source. School Status emits Data Document v1 object fields `status`, `message`, `severity`, `effectiveAt`, `expiresAt`, and `updatedAt`. Player manifests never contain fetch URLs, uploaded CSV bytes, coordinates, contacts, source credentials, or upstream request details.

`POST /api/v1/data-sources/{provider}/preview` performs a bounded real fetch and returns sanitized prepared data plus diagnostics before save. Structured previews include `fieldSchema`, the typed fields exposed by the Source, so Studio can produce the same typed Data Document that playback receives. JSON mappings use only RFC 6901 JSON Pointer; CSV uses exact header names. An optional `previewDate` evaluates date selection and other time-dependent projections without changing saved data. Saved-source previews accept the same date. An optional `dataSourceId` names the saved feed, JSON, or CSV Source that the configuration edits. The Server then reads an uploaded CSV from its stored copy, because detail responses do not contain the file. `GET /api/v1/data-sources/{id}/diagnostics` returns bounded refresh and cache diagnostics without raw payloads.

`POST /api/v1/data-sources/{provider}/inspect` (`rss`, `atom`, `json`, `csv`) reads the connected data under the same fetch policy and reports what it contains: the detected fields (CSV header names or JSON Pointer paths) with up to three short sample values each, the detected CSV delimiter, a suggested mapping derived from field names, and which record fields the Source can actually fill. The endpoint does not require a valid mapping. Studio offers detected fields and hides display toggles for fields the connection cannot supply. Samples pass through the same sanitizer as records, and no raw payload is returned. `GET /api/v1/data-sources/{id}/inspect` does the same for a saved Source using its stored configuration, because an uploaded CSV's bytes stay on the server and are stripped from detail responses.

Manifest v11 and v12 remain accepted for staged upgrades. Compatible Players receive manifest v13, where provider-neutral typed documents may contain multiple named datasets and Widget presentations dispatch by kind and required capabilities rather than provider name. Date-only records remain calendar dates and timestamps remain RFC 3339.

Manifest v14 adds the optional `crossfade` playlist-item transition. Player version code 33 and later render the incoming item beneath the outgoing item, wait for its first visible frame, and then visually crossfade images, videos, websites, Widgets, or Layouts. Existing `none` and `fade` behavior is unchanged. For older Players the Server projects a stored `crossfade` as `fade`, so mixed-version installations remain valid; audio still changes at the item boundary rather than being mixed.

Manifest v15 adds optional video-wall canvas/viewport geometry and a bounded periodic `reload` object on constrained web presentations. Definitions requiring reload declare web runtime capability 2. The Server keeps emitting older schemas for compatible content and rejects assignment when a target Player cannot satisfy the exact presentation requirements.

The School Status Banner and School Status Source demonstrate the release-definition path. Studio generates their forms and gallery entries from the catalog, the Server validates and compiles the Banner to existing `surface`, `column`, `badge`, `text`, and `conditional` nodes, the Source runs through the generic `manual_object` adapter, and Android receives no provider-specific configuration or template. A new release-defined Widget (using existing Player capabilities) or `manual_object` Data Source (emitting Data Document v1) is added as a catalog definition alone: no Android update, no TypeScript provider-union edit, no Studio gallery code, and no database provider-constraint migration. The `provider` columns are constrained only by identifier shape; the catalog decides which providers are supported and rejects unknown IDs before insertion.

## Form Data Sources

A **Form** is a Data Source provider (`provider=form`, adapter `form_records`), not a separate content type. The `data_sources` row is the parent resource; form definitions, submissions, workflow, saved views, per-form grants, history, and attachments live in dedicated tables. Submission values are stored as validated JSONB referencing the immutable published revision used when the record was created. Editing a live form publishes a new revision and never mutates older submissions. Approved records are projected internally (one named typed dataset per saved view, which exposes at most 16 output fields because a Player dataset cannot carry more) into the cached payload Widgets and Players consume; only output-eligible records reach a manifest, so unapproved records and their image attachments never appear in Player content. Form Data Sources are created and edited through the routes below, not the generic `POST/PATCH /data-sources` path.

Discovery: `GET /api/v1/forms` returns every form the caller can access (a global Owner sees all; everyone else sees forms they created, hold a grant on, or that are published and open to every account), each with its name, description, published revision number, the caller's effective capabilities, and the caller's own submission counts (drafts, submitted, changes requested). It backs the lightweight Forms portal and the operator navigation without loading full form detail.

Definition and workflow (per-form `manage`): `POST /api/v1/forms` creates a form (global `editor`+; the creator becomes its manager) as an unpublished draft. A draft accepts no submissions, and its schema may have no fields. With `preset: "poll"`, the form starts without review, without saved views, and with one response for each person. `PUT …/form/audience` sets `everyoneCanSubmit`, `oneResponsePerPerson`, or both. While `oneResponsePerPerson` is true, an account with a draft or a response gets `409 already_responded` when it starts another one. A deleted response does not count. `GET /api/v1/data-sources/{id}/form` returns the form detail with the caller's effective capabilities; non-managers receive the published schema as the visible draft schema so unpublished edits are never exposed. `PATCH /api/v1/data-sources/{id}/form` updates only the parent Data Source name and description (never provider or configuration). `DELETE /api/v1/data-sources/{id}/form` soft-deletes the form; a form that a Widget or Layout uses returns `409 resource_in_use` with their names. `POST …/form/duplicate` copies the description, draft schema, workflow, and saved views into a new unpublished form, and also requires global `editor`+. The one-response setting is also copied. Submissions, revisions, grants, and open access are not copied. Publishing runs compatibility checks: a field cannot be removed while a Widget, a Layout, or a saved view uses it, and a field key cannot take another output type than an earlier revision gave it (label, description, required status, default, options, bounds, order, and presentation-only `section`/`help_text` fields may change freely). `PATCH …/form/draft` edits the unpublished draft schema; `POST …/form/publish` snapshots it into a new immutable revision; `PUT …/form/workflow` **reconciles** a bounded, script-free set of states and transitions in place rather than dropping and recreating them (default states: `draft`, `submitted`, `changes_requested`, `approved`, `rejected`, `expired`). A state key referenced by any record or saved view's `includedStates` is immutable: it may have its label, order, terminal flag, and output eligibility changed, but it cannot be removed or renamed, and the initial state cannot move while records still occupy it. Transitions must reference declared states, exactly one state is initial, and at least one state is output-eligible. Eligibility changes re-derive record eligibility and rebuild projections immediately. A composite foreign key (`form_records.(data_source_id, state_key)` → `form_workflow_states`) is the database backstop guaranteeing a record's state always exists.

Records: `GET/POST /api/v1/data-sources/{id}/records` lists (scoped to the caller's own submissions without `view_all`) and creates drafts. The list also returns `stateCounts`: the number of records in each state for that caller and search, without the `states` filter. `GET/PATCH/DELETE …/records/{recordId}` reads, edits (optimistic concurrency via `version`; conflicts return `409 conflict`), and removes a record. The record detail (`GET …/records/{recordId}`) is decorated server-side for the caller so the UI never re-implements authorization: it includes the immutable **revision** (number and schema) the record was created against, the `canEdit`/`canComment`/`canDelete` flags, and `availableTransitions` — each with its destination state and label, required capability, and whether a note is required (the default `changes_requested` transition requires one, derived from the workflow rather than hardcoded keys). Record-level authorization is enforced in the server, not just the handler: a submitter may edit, submit, resubmit, and attach only to their **own** record and only while it is in a submitter-editable state (a state with an outgoing `submit` transition, i.e. `draft` or `changes_requested`); reviewers/approvers act per the transition's capability and can read all of a form's records (the `review`/`approve` capabilities imply `view_all` — you cannot review what you cannot see); a manager may edit any record. A record addressed under the wrong form, or one an unauthorized submitter may not see, returns `404 not_found` so existence is never revealed. `POST …/records/{recordId}/transitions` runs a workflow transition — authorized on the server for the transition's required capability, validated against current state and record version, requiring complete required fields before **any submit/resubmit transition and** when entering an output-eligible state — then records history, invalidates affected manifests, and rebuilds the affected views. A failed submit leaves the draft intact rather than advancing it. A transition that requires a note (the default changes_requested path, derived from the workflow) is rejected with `422` when the note is empty — the same rule the UI renders, enforced by one shared helper. `POST …/records/{recordId}/comments` adds a comment (the comment and its history event commit atomically). Image field values are never accepted from the client on create or update: they are owned by the attachment endpoints, preserved server-side across value edits, and a forged image value is rejected; a required image is satisfied only by a live attachment bound to the same record and field. PATCH bodies use tri-state semantics for `displayAt`/`expiresAt`: omitting a field preserves the stored value, explicit `null` clears it, and a value replaces it. `displayTitle` is derived when the client supplies none: the first non-empty short text answer in form order, else the first long text, else the label of the first single choice, up to 120 characters. A derived title follows later edits. A title that a person wrote stays until a client sends `null` or an empty value.

Attachments: `POST …/records/{recordId}/attachments` uploads an image (base64 `data` plus `fieldKey`, `fileName`, `contentType`) and creates a **dedicated** asset with `origin=form_attachment` from the start, bound to the record and a validated image field of the record's revision. It never reclassifies an existing library asset, rejects assets already used by playlists, layouts, Widgets, or other records, and never lets a form attachment appear in the public Media library. A Player gets the attachment, in its manifest and from the Player asset endpoint, only while the current projection references it: the record is output-eligible, its dates include the current time, and a saved view includes the field. Form attachments are excluded from every generic Media surface — asset detail, thumbnail, playback preview, update, retry, and delete all treat an `origin=form_attachment` asset as absent — so they are reachable only through the record-scoped endpoint below and authorized Player delivery. Upload and removal use **optimistic concurrency**: the caller sends the record's current `version` (a body field on upload, a `version` query parameter on removal); the server locks the record, compares the stored version, and returns `409 conflict` on a mismatch before mutating anything. On success it applies the change, increments the record version, and returns the updated record detail — so the client threads each returned version into the next attachment action. Because image fields are single-valued (a database `UNIQUE(record_id, field_key)` backs this), uploading to a field that already has an attachment **replaces** it: the prior attachment is unbound and its asset soft-deleted, and a freshly ingested asset is cleaned up if binding fails. When an attachment is replaced or removed on an output-eligible record, required fields are re-validated and the projection is rebuilt before the old asset is deleted, so cached signage output never references a deleted asset. `GET …/records/{recordId}/attachments/{attachmentId}/content` streams the image through this form-record-authorized endpoint (the only way to view a form attachment; they are never served from the Media library) applying the same visibility rules as reading the record. `DELETE …/records/{recordId}/attachments/{attachmentId}` removes an attachment and clears the field it backed. Upload, replace, and remove all return the updated record detail (with its new `version`); authorization matches record editing.

Saved views (per-form `manage` to edit): `GET /api/v1/data-sources/{id}/views` lists views; `PUT …/views` upserts one by key (included states, field filters, relative time filters such as start-before-now and end-after-now, sorting, record limit, and selected output fields). A new view always goes after the existing views, because a Widget that names no dataset reads the first one; the response carries the position the Server stored. A view with no selected output fields is automatic: it carries the form's fields in form order, then the record fields, up to 16, and each publish adds the new fields. The default **Approved** view is automatic. Every view leaves out a record before its `displayAt` and from its `expiresAt`, whatever its filters are. Only a record in the `expired` state shows after its `expiresAt`, and only in a view that includes that state. A default view from an earlier release that still has its original field list becomes automatic at the next publish. `DELETE …/views/{viewId}` removes one, but deletion is **blocked with `resource_in_use` (409)** when the view's dataset key is still referenced by a Widget (a chart Widget naming `dataSourceId`+`dataset`), so removing a view cannot silently break signage. `POST …/views/preview` projects an unsaved, proposed view and returns the resulting typed dataset **without saving or altering the cached projection** (manager-only); like every projection it contains only output-eligible records. View keys are immutable once saved. Time-based views are filtered server-side and the refresh state is rescheduled to the next window boundary so signage updates without a Player round trip.

Outputs: `GET /api/v1/data-sources/{id}/outputs` (available to `view_all` or `manage`) returns, per saved view, the generated dataset key, output fields and types, current record count, a bounded set of preview records (from the cached payload — only output-eligible records, never attachment binaries), and downstream Widget usage, plus form-level projection status: last successful projection, next scheduled refresh / time-window boundary, using-cached/stale flag, and any projection error. `results` has one entry for each single choice, multiple choice, and yes/no question. `POST …/outputs/rebuild` (manager-only, CSRF) manually re-runs the projection, invalidates affected manifests, and returns the refreshed status.

Results: the projection adds a `results.<field key>` records dataset for each choice question, after the datasets of the saved views. It has one record for each choice, in the order of the form, with the fields `result-choice` (text, role `label`), `result-responses` (number, role `value`), and `result-percent` (percent). The Server counts output-eligible responses that are inside their display dates. The filters and the record limit of a view do not change the count. The percentage is the share of the responses that answered the question, so the choices of a multiple choice question can total more than 100%. A choice that nobody picked has 0. A form publishes at most 16 datasets, and saved views come first. A form without saved views publishes only results, so no individual response enters a manifest. The Data Source detail lists the stored datasets under `datasets`, with their labels and field keys.

Workflow metadata: the workflow returned by `GET …/form` decorates each state with `recordCount` and a `removable` flag (false once any record or saved view references the state), so the Workflow editor can lock the key and deletion for referenced states — consistent with `PUT …/form/workflow` reconciliation.

Per-form grants (`manage`): `GET /api/v1/data-sources/{id}/grants`, `PUT …/grants`, and `DELETE …/grants/{grantId}` manage the capabilities `manage`, `submit`, `view_own`, `view_all`, `review`, and `approve`. Global roles are unchanged; a grant additionally authorizes one user on one Form Data Source (for example, a global Viewer allowed to submit to a single form). Owners and the form creator always have `manage`. `PUT …/form/audience` with `{"everyoneCanSubmit": true}` gives `submit` to every account while the form is published; each account sees only its own submissions. `false` closes the form again and keeps the grants of individual users. Access management (`manage`): `GET /api/v1/data-sources/{id}/access` returns one entry per user with effective access — the creator and all active global Owners as implicit, uneditable managers, then each granted user with their collapsed (non-redundant) capability set; `PUT …/access/{userId}` **atomically replaces** one user's grants (in a single transaction with an audit entry, all-or-nothing), collapsing implied capabilities to a minimal generating set, refusing to edit the creator or a global Owner, and refusing to let a manager remove their own only management path. `GET …/user-directory?search=` is a bounded, manager-safe directory returning only `id`, `name`, `username`, and global `role` for active users — authorized per-form to the form's managers, never the Owner/Admin-only `/users` API. `GET /api/v1/approvals` returns the central inbox of records awaiting a review decision across every form the caller may review, approve, or manage; it is paginated (`page`, `pageSize`, with a `total`) rather than silently capped, and each item carries the form name, submission title, submitter, state (with its label), submission time, and display window.

## Layouts

`GET/POST /api/v1/layouts` lists or creates Layouts. A create request can send the `id` of the new Layout. When the same user repeats the request with that `id`, the Server returns the Layout that the first request created. `GET/PATCH /api/v1/layouts/{id}` reads or edits metadata, and `PUT /api/v1/layouts/{id}/draft` autosaves a validated renderer-neutral document with `expectedDraftRevision` optimistic concurrency. Successful draft reads and writes include an ETag. `POST /api/v1/layouts/{id}/publish` enters the common Draft → Review → Publish workflow: it publishes directly when policy permits, or returns a review submission when approval is required. Players never receive a draft.

`GET /api/v1/layouts/{id}/revisions` returns the native immutable history. Unified publication history is exposed below `/api/v1/content-history/layout/{id}/publications`, with semantic comparison, Restore as draft, and rollback actions. `POST /api/v1/layouts/{id}/revisions/{revisionId}/restore` remains a compatibility route and copies an old document into a new draft without changing live state. Duplicate and delete operations are `POST /api/v1/layouts/{id}/duplicate` and `DELETE /api/v1/layouts/{id}`. A duplicate request can have a body with a `name` and a `template` value. `template: true` makes a template, and `template: false` makes a usual Layout. Without the value, the copy is of the same type as the source. `GET /api/v1/layouts` lists usual Layouts, and `GET /api/v1/layouts?templates=true` lists templates. Publication of a template fails with `409` and `layout_is_template`. Validation errors use `layout_validation_failed`; stale draft writes use `layout_revision_conflict`. A playlist zone whose Playlist contains a Widget, Website, or nested Layout fails publication with `layout_playlist_zone_unsupported`. The message names the Playlist and the offending items. Assignment readiness reports the same message inside `presentation_not_ready`.

Content responses include `layoutUsage` with stable Layout IDs, names, and published state. Content deletion returns `asset_in_use` when a draft or published revision depends on the item. Layout Widget placements refer to the shared Widget. Legacy placement override values remain accepted in saved documents for compatibility, but Studio and Player ignore them.

A placement can have an `interaction` member with a `label` and one `activate` action: `open_layout`, `open_playlist`, `back`, or `home`. The Layout document can set the session limits `idleSeconds`, `warningSeconds`, and `maxSessionSeconds`, and the corner `wayBack` of the Back and Home buttons that the Player draws. A new link to a Layout or Playlist that does not exist fails with `404` and `layout_link_target_not_found`. A link does not block the deletion of its target. The `usage.linkedFrom` list of a Layout or Playlist names the Layouts that open it. A start page can reach at most 64 linked Layouts and 32 linked Playlists. The Layouts that a linked Playlist shows count as linked Layouts. Publication of a Layout or Playlist fails with `layout_link_limit` when a start page would exceed this limit, and the message names that start page. `PUT /api/v1/playlists/{id}/interaction` with a `startLayoutId` sets the Layout that the first touch on a Playlist draft opens. A null value removes it. The `usage.startPageOf` list of a Layout names those Playlists. `GET /api/v1/layouts/{id}/pages` lists each page that visitors can reach from a Layout, the Layout first. It follows the drafts. Each page has a `state` (`published`, `changed`, `unpublished`, or `deleted`) and an `openedFrom` list with the Layouts and labels that open it. List rows of Layouts and Playlists have `interactive: true` when visitors can open a page from the published content. When the content assigned to a screen is interactive, `GET /api/v1/screens/{id}/playlist-assignment` includes `interaction`, with the time of the last visit and a `limitation` (`display_group`, `turned_off`, or `player_unsupported`) when the screen ignores touch. No released Player runs these actions yet.

A Widget placement can have a `widgetInput` member instead of `interaction`. It has a `label` and an `on` map from the events that the Widget declares to actions. An event that selects a record can use `open_record` with the `layoutId` of a details page. Publication fails with `layout_validation_failed` when the Widget does not take input or does not declare the event. A Layout is a details page when its document has `interaction.record.dataSourceId`. A text binding or a Widget placement of a details page can then have `record: "selected"`. A details page opens only from a selected record. An assignment, a schedule, a Playlist item, or a start page that names one fails with `layout_is_details_page` or `presentation_not_ready`. Its publication fails with `409` and `layout_details_page_in_use` while other content, a screen, or Quick Present shows the Layout by itself. List rows and page map entries of a draft that is a details page have `recordDataSourceId`. A list row has `publishedDetailsPage: true` when its published revision is one. See [ADR: Interactive presentations](adr/interactive-presentations.md).

Manifest v10 adds root and scheduled Layout presentations. A Layout entry includes its published revision, document SHA-256, validated document, and materialized dependencies. Layout deletion is blocked while assigned or scheduled; dependency deletion is blocked while referenced by a draft or published revision.

## Font library

`GET /api/v1/fonts` lists the organization font library for every signed-in dashboard user. `GET /api/v1/fonts/{id}/faces/{faceId}/file` serves one stored face to Studio. A person with `settings.manage` searches the Google Fonts catalog with `GET /api/v1/fonts/catalog`, reads one family with `GET /api/v1/fonts/catalog/{sourceId}`, and adds it with `POST /api/v1/fonts/google`. `POST /api/v1/fonts/uploads` accepts one TTF or OTF face as multipart form data with `rightsConfirmed=true`. `DELETE /api/v1/fonts/{id}` removes a family that no current Layout draft or published revision uses; otherwise it returns `font_in_use`. A Layout text primitive refers to a family with `fontId`, and each manifest Layout entry lists the faces it needs in `fonts`. See [Organization font library](fonts.md).

## Takeover, NWS alerts, and commands

Dashboard routes include `GET/POST /takeovers`, `GET /takeovers/{id}`, `POST /takeovers/{id}/cancel`. A Takeover has a `class` (`life_safety`, `emergency`, `operator`, or `automation`); Studio starts `operator` or `emergency`, an activation never cancels another Takeover, and each screen shows the strongest active class (see `docs/takeover-and-operations.md`). Other operations routes include `GET/POST /screens/{id}/commands`, and command cancellation. Device-authenticated players use `GET /player/commands`, `POST /player/commands/{id}/acknowledge`, and `POST /player/commands/{id}/result`. Commands are typed, bounded, expiring, and scoped to the authenticated screen. The former one-off website clearing route is replaced by `clear_website_data`.

`GET /alerts/nws` returns the NWS monitor, the alert rules, poll health, and active matches. `GET /alerts/nws/zones?area=OH` returns the official county and forecast-zone choices for a state or territory. `POST /alerts/nws/poll` requests an immediate poll. Emergency Alerts uses Plugin Manifest API 3, so the host generates the other routes ([plugin-api-v3.md](plugin-api-v3.md)). `GET/PUT /alerts/nws/settings/organization` reads and writes the monitor (`enabled`, `connection`, `areas`, `zones`, `pollIntervalSeconds`) with `expectedRevision`. Monitoring reaches `api.weather.gov` through an `nws` connection at `/plugins/emergency_alerts/connections`. Rules are instances beneath `/alerts/nws/rules`: `GET` and `POST` on the collection, `GET`, `PUT` with `expectedRevision`, and `DELETE` on `/alerts/nws/rules/{id}`. A rule document is flat: `name`, `enabled`, `targetScope` (`screens` or `groups`), `targetIds`, closed severity and urgency thresholds, a bounded duration, a `responseMode` of `takeover` or `ticker`, and a `presentationMode` of `builtin` or `playlist`. Built-in mode creates a hidden Tilecast-managed fullscreen alert presentation and updates it with the matching NWS event, headline, severity, affected area, instructions, sender, and expiry. Playlist mode requires a ready custom playlist. A matching alert raises one idempotent Takeover per rule; when it disappears from the active feed, Tilecast ends that Takeover and restores current playback.

Ticker mode answers instead with a bar along the bottom of the targeted screens, delivered as Player plugin state rather than as a Takeover, shaped by `tickerDisplayMode` (`overlay` or `push`), `tickerHeightPx` (40–320), and `tickerSpeed` (`slow`, `medium`, `fast`). It always shows the live alert: a ticker rule that also names a playlist is rejected with `invalid_plugin_configuration`. Bar geometry is stored for every rule so switching a rule between responses does not lose it.

## Settings and configuration

Organization settings use `GET/PATCH /settings` with optimistic revision checking. Preferences use `GET/PATCH /me/preferences`. Group and screen policies have typed GET/PUT/DELETE routes; `/screens/{id}/effective-policy` returns values and administrative sources. Players receive source-free effective values from `/player/config` with ETag support. System status and fixed maintenance actions expose health without secrets. Owner import/export requires preview before apply. Preview includes the receiver organization revision and a sorted list of existing overrides that will reset because they are absent from the file. Studio sends the quoted revision in the apply request’s `If-Match` header; a stale revision is rejected with 409.

Preview and apply validate the policy targets on the receiving installation. Apply writes the organization settings, scheduling timezone, and policies in one transaction. A failed import does not change these settings or their revisions.

Stable settings errors include `unknown_setting`, `invalid_setting_value`, `setting_not_allowed_at_scope`, `setting_exceeds_hard_limit`, `settings_revision_conflict`, `settings_import_invalid`, `settings_import_version_unsupported`, and `branding_asset_invalid`.

## Snapshot history

`GET /screens/{id}/snapshots?limit=` returns snapshot metadata newest-first, plus whether history is enabled and the current caps, so Studio can distinguish "not kept" from "nothing happened". `GET /screens/{id}/snapshots/{snapshotId}/image` returns the stored frame; the screen id is part of the lookup, so the screen-scope middleware on the route also governs the image. `GET /system/snapshots/usage` reports total bytes and count for Owners and Administrators.

Snapshot history is off by default. Capture uses the ordinary live-preview
lease. Only screens that are currently reporting are asked. The per-screen cap
is applied on write and during the retention sweep. See [Snapshot history](snapshots.md).

## Drafts, submissions, and publication history

Playlist authoring writes a separate working draft. The published normalized Playlist rows remain the runtime source for manifests, schedules, and assignments. Editing an assigned Playlist therefore changes zero screens until publication. Layouts retain their existing draft/published split. A submission freezes the complete Playlist, Layout, or Campaign snapshot and its digest; later draft edits do not change what reviewers or scheduled publication will use.

`GET /api/v1/content-submissions?state=` lists explicit submissions (`in_review`, `changes_requested`, `approved`, `scheduled`, `published`, `publication_failed`, or `superseded`), and `GET /api/v1/content-submissions/{id}` reads one frozen snapshot. `POST /api/v1/content-submissions/{type}/{id}` snapshots the current draft; `expectedRevision` is optional optimistic concurrency. `POST /api/v1/content-submissions/{id}/approve` approves the immutable snapshot, while `POST /api/v1/content-submissions/{id}/request-changes` requires a note. `POST /api/v1/content-submissions/{id}/publish` publishes the approved snapshot (or a directly publishable one). `POST /api/v1/content-submissions/{id}/schedule` stores publication intent in PostgreSQL. `POST /api/v1/content-submissions/{id}/cancel-schedule` clears that intent and returns the submission to `approved`.

`GET /api/v1/content-history/{type}/{id}/publications` lists what was actually published, including the content revision, publisher, time, method, submission/release source, superseded publication, digest, and affected-screen count. `GET /api/v1/content-history/{type}/{id}/compare?fromPublicationId=…&toPublicationId=…` returns semantic changes. `POST .../publications/{publicationId}/restore-draft` copies a historical publication into the working draft without touching live state. `POST .../publications/{publicationId}/rollback` publishes that exact historical snapshot as a new publication, or creates a new in-review submission when policy requires approval. Rollback never deletes or rewrites later history.

The review policy is `content.review_policy=off|contributors|everyone`, with `content.allow_self_approval` and `content.auto_publish_on_approval` controls. The old `content.approval_required` setting migrates to `everyone` when true and `off` when false. Assignment still retains the server-side transactional gate: it checks the currently published revision's authorization while holding the revision-bearing row, so single, Display Group, and bulk assignment paths remain protected against edit/assignment races. See [Content review](content-review.md) and [Playlist history](playlist-history.md).

## Campaigns

The Server clears timing fields for the inactive block schedule type when it saves a Campaign draft or prepares a submission. Weekly blocks use `dailyStart`, `dailyEnd`, and `daysOfWeek`. One-time blocks use `oneTimeStart` and `oneTimeEnd`. Publication also clears inactive timing fields when it creates schedules from an older submission.

Campaigns are scheduling containers, not a Player playback type. `GET/POST /api/v1/campaigns` lists or creates them; `GET /api/v1/campaigns/{id}` reads the draft; `PATCH /api/v1/campaigns/{id}/draft` updates it with `expectedDraftRevision`; `GET /api/v1/campaigns/{id}/preflight` runs readiness, target, root-revision, and schedule validation; and `DELETE /api/v1/campaigns/{id}` archives it. A Campaign draft contains a global time envelope, screen/Display Group destinations, and one or more Playlist/Layout schedule blocks.

`POST /api/v1/campaigns/{id}/publish` freezes and publishes a Campaign release when the caller may publish directly, or creates an immutable Campaign submission when review is required. The generic `/content-submissions` and `/content-history/campaign/{id}` endpoints provide Campaign review, scheduled publication, semantic comparison, Restore as draft, and rollback. `GET /api/v1/campaigns/{id}/releases` lists immutable releases, and `POST /api/v1/campaigns/{id}/releases/{releaseId}/restore` copies one into the draft.

Publication verifies that every referenced Playlist/Layout is still the root revision reviewed by the release, reruns preflight, then creates or retires only Campaign-owned ordinary scheduler rows in one database transaction. Every generated schedule carries `campaignId`, `campaignReleaseId`, and a block ID; manually-created schedules are never taken over. The transaction invalidates the union of old and new affected screens once and notifies Players after commit. Campaigns therefore reuse the existing scheduler, resolver, readiness, and manifest model; Players need no Campaign concept. A later normal publication of a referenced Playlist/Layout may affect a live Campaign through the ordinary published-content dependency path, while the release history retains the root revisions originally reviewed.

## Screen access

`GET /users/{id}/screen-scopes` and `PUT /users/{id}/screen-scopes` manage the screen access policy of an account. The policy has an explicit `mode`: `all`, or `restricted` to the granted locations and Display Groups in `scopes`. `PUT` requires `mode`. `GET` answers `404 user_not_found` for an unknown account and `403 forbidden` for an account the caller cannot manage, apart from the caller's own. A restricted policy without grants, and an account without a policy, reach no screen. An Owner cannot be restricted, and nobody can change their own screen access. `POST /users` takes `screenAccess` and writes it in the same transaction as the account; when it is omitted, the account is restricted with no grants. Screen routes enforce it: an out-of-scope screen answers `404 screen_not_found` rather than `403`, so a scoped operator cannot enumerate the rest of the fleet, and an operation naming a mix answers `403 out_of_scope`. `GET /screens` is filtered by the same predicate that authorizes each operation. An update deployment is not a screen, so the update-deployment routes are scoped by the set of screens the deployment reaches: the reads narrow to the caller's screens and every count is a count of those, cancelling answers `403 out_of_scope` unless the caller reaches the whole deployment, a retry follows the single-screen rule, and a deployment reaching nothing in scope answers `404`. Activity reports read only reachable screens, and an incident whose primary screen is out of scope answers `404 incident_not_found`. The audit log is not scoped. Locations and Presentation Network definitions need `screen.locations.manage` or `screen.networks.manage` and access to every screen. See [Screen access](screen-scopes.md).

### Roles and content access

- `GET /api/v1/roles` lists the built-in and custom roles. Each role includes its `capabilities`, the `inactiveCapabilities` that it holds for a plugin that is not installed, its active `userCount`, whether the caller may `edit` it, and whether the caller may `assign` it.
- `GET /api/v1/roles/capabilities` returns the closed capability vocabulary with the group, requirements, and delegation flags of each entry. Plugin capabilities follow in the group `plugin`, with `plugin`, `pluginName`, `title`, `description`, and `active`. An inactive plugin capability is never `grantable`.
- `POST /api/v1/roles`, `PATCH /api/v1/roles/{key}`, and `DELETE /api/v1/roles/{key}` manage custom roles. They need `roles.manage`. A custom role key starts with `custom.`. The Server answers `403 role_delegation` when the caller would grant a capability it does not hold or a capability that administers access, `403 role_protected` for a built-in role, `409 role_in_use` when an account holds the role, and `409 role_name_taken` for a duplicate name.
- `GET /api/v1/users/{id}/content-access` and `PUT /api/v1/users/{id}/content-access` read and replace an account's content access (`libraryMode`, `tagMode`, `folderIds`, `tagIds`). They need `users.manage`. The Owner cannot be restricted, and nobody can change their own content access. A grant outside the caller's own reach answers `403 content_access_delegation`.
- `GET /api/v1/me/access` returns the signed-in account's role, effective capabilities, content modes, and writable folder IDs.
- The `role` field of the user routes is a role key. The five built-in keys remain valid.
- A restricted account that attempts an action that needs the whole library receives `403 content_scope_restricted`. A tag it may not apply answers `403 tag_not_assignable`.

## Integration tokens

Integration tokens are a third authentication boundary, separate from the dashboard cookie and the device credential. They authenticate with `Authorization: Bearer tci_<public-id>.<secret>`: the public part selects the record and the random secret is checked against its SHA-256 hash with a constant-time comparison. The secret is returned once by `POST /integration-tokens` and is never stored or readable afterwards. Every authentication failure answers `401 invalid_token`, so a revoked token is indistinguishable from an unknown one, and a missing scope answers `403 insufficient_scope`.

Scopes are a closed set: `data_source:write` and `activity:read`. Token routes take no session and no CSRF token, and each names the scope it needs:

- `PUT /integration/data-sources/{id}/rows` — replaces the rows of a Manual Table Data Source, at most 500 per write. Column keys must already exist on the source; a write cannot create or delete a source or change its columns. Routed through the ordinary update so the cached player payload, audit entry, and bound Widgets stay consistent. A write that races a Studio edit to the same source returns `409 data_source_changed` and writes nothing; retry it.
- `GET /integration/activity/fleet` and `GET /integration/metrics` — bounded fleet counts as JSON and as Prometheus text. There is no `online` count: presence lives in the process-local socket hub, which these reads cannot see, so the field reported is `recent` (contacted within two minutes).

A token is attributed to the account that created it, and stops working if that account is removed. Owner-only management lives at `GET/POST /integration-tokens` and `DELETE /integration-tokens/{id}`; a token can never mint or revoke another. See [Integration tokens](integrations.md).

## Bulk screen operations

`POST /screens/bulk/preview` returns what a change would do without doing it: per-screen current and next state, whether each screen changes, why a screen is blocked, and which screens a sync group added to the selection. `POST /screens/bulk/apply` carries `expectedChangeCount` from the confirmed preview and returns `409 bulk_operation_stale` when the fleet no longer matches. `GET /screens/bulk/operations` lists recent operations; `POST /screens/bulk/operations/{id}/undo` reverses a reversible one inside a 15-minute window.

Actions are `assign_playlist`, `assign_layout`, `clear_assignment`, `set_enabled`, and `send_command`. Each routes through the same service call as the single-screen route, so the manifest bump, sync-group fan-out, player-version check, and audit entries do not diverge. Sending a command is never reversible. Owner or Administrator only; at most 500 screens per operation. See [Bulk changes](fleet-operations.md).

## Content health

`GET /content-health` returns Data Sources that have not refreshed within the configured window, media expiring inside the warning horizon, assigned playlists with nothing available to play, and enabled screens with no playlist. The first and third also open `data_source` and `content` incidents, so they reach notifications; the other two never open one, because neither is a fault.

## Notifications

`GET /notifications/status` reports whether the server can send email at all, why not when it cannot, and the pending and recent-failure counts. Any signed-in account may read it and may call `POST /notifications/test`, which sends only to that account's own notification address so an authenticated session cannot be used as a relay.

Owners and Administrators read the delivery log with `GET /notifications/deliveries?limit=` and manage receivers with `GET/POST /notifications/webhooks`, `PUT/DELETE /notifications/webhooks/{id}`, and `POST /notifications/webhooks/{id}/test`. `POST` returns the HMAC signing secret exactly once; no route reads it back. Requests carry `X-Tilecast-Signature: sha256=<hex>` over `timestamp + "." + body` and `X-Tilecast-Timestamp`. Stable errors include `email_not_configured`, `no_address`, `invalid_address`, `invalid_webhook`, `send_failed`, and `webhook_failed`.

Notification volume is derived from incidents, not from events: each incident notifies at most twice, once when it opens and once when it recovers. See [Notifications](notifications.md).

## Declarative presentation runtime

`GET /api/v1/provider-catalog` returns the legacy compatibility catalog. `GET /api/v1/content-definitions` returns the authoritative release definitions. `POST /api/v1/widgets/compile-preview` compiles an authorized draft into the same resolved declarative presentation document used by v13 manifests.

Player heartbeats may include `presentationSchemaVersions`, `nativePresentationCapabilities`, `webRuntimeVersion`, and `webBundleLimitBytes`. The server uses these bounded fields for v13 negotiation; they never authorize arbitrary executable features. The [Player protocol](player-protocol.md#presentation-capability-reports) tells how the server stores a full report, an empty report, and a heartbeat without a report.

## Installation management

These routes are Studio-session only and require `system.manage`. They are
not integration, plugin, MCP, or Player APIs.

- `GET /api/v1/system/installation` reports Container or Managed, health,
  local checks, release verification, and supported host operations. A
  disconnected or incompatible Supervisor is still Managed.
- `GET /api/v1/system/storage`, `/api/v1/system/resources`, and
  `/api/v1/system/configuration` report measured storage and resources,
  and deployment setting ownership. They never return secrets.
- `GET /api/v1/system/managed/diagnostics`, `/api/v1/system/managed/jobs`,
  and `/api/v1/system/managed/jobs/{id}` report Supervisor checks and
  durable job history.
- `GET /api/v1/system/managed/email` returns the mail relay configuration
  and revision, with only a password-present flag.
- `GET /api/v1/system/managed/tuning` returns the twelve bounded Server tuning
  values and deployment revision. `PUT` on the same route requires an Owner
  and CSRF, accepts the same document, and returns a restart job. A stale
  revision or invalid setting is refused.
- `GET /api/v1/system/managed/logs` requires an Owner. The log output is
  bounded and redacted.
- `POST /api/v1/system/managed/repair` and
  `POST /api/v1/system/managed/restart` require an Owner, CSRF, and explicit
  confirmation. Restart accepts only Server, PostgreSQL, or both.
- `PUT /api/v1/system/managed/email` requires an Owner and CSRF. It accepts
  a revision and password action, and returns a job. The password is never
  returned or recorded in audit rows.
- `GET /api/v1/system/managed/network` returns the network settings, the
  Studio origin, the Player origins, discovery, the measured certificate,
  and a pending change. It never returns a tunnel token.
- `GET /api/v1/system/managed/network/interfaces` requires an Owner. It
  returns the host interfaces and the recommended local address.
- `POST /api/v1/system/managed/network/plan` requires an Owner and CSRF. It
  validates a proposal and runs the host checks without a change. It also
  returns the passkey consequences of the new Studio origin.
- `POST /api/v1/system/managed/network/changes` requires an Owner, CSRF,
  and `confirm`. It returns a job. It refuses `owner_recovery_required` when
  the new origin disables the only second factor of the acting Owner, and
  `passkeys_acknowledgement_required` until passkey users are acknowledged.
  A tunnel token is accepted only with `tokenAction: "replace"`.
- `POST /api/v1/system/managed/network/transaction/confirm` requires an
  Owner and CSRF. The browser `Origin` of the request must be the new Studio
  origin.
- `POST /api/v1/system/managed/network/transaction/cancel` requires an
  Owner and CSRF. It restores the previous network settings.

`GET /install-edge.sh?network=local` writes `TILECAST_LOCAL_PLAYER_URL` into the
Edge bootstrap instead of `TILECAST_PUBLIC_URL`. It returns
`404 local_player_url_unavailable` when the variable is not set. The request
Host never selects the address. The Legacy recovery endpoint `GET /install.sh` and
`GET /install-airplay.sh` accept the same parameter.

Mutation responses use HTTP 202. Host operations on Container return
`409 not_managed`; a disconnected or incompatible Supervisor returns
HTTP 503. A busy job or stale revision returns HTTP 409. Rate limits return
HTTP 429. Use the job status endpoint to recover progress after reload or
Server restart. The exact payloads are in the [OpenAPI contract](openapi.yaml).
