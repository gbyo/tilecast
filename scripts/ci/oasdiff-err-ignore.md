# oasdiff error exemptions

Read by `scripts/ci/openapi-compat.sh` through `oasdiff breaking
--err-ignore`. oasdiff matches each exemption line on its `METHOD /path`
plus the change description text. Every entry below is a spec correction,
not a runtime break. A body entry names a handler that rejects a missing body
through the strict JSON decoder (`decodeJSON` answers 400 `invalid_request` on
an empty body), so no client that works against the running server can break.
A request enum entry names a request property that the contract now describes as
an open string: every earlier value stays accepted. A response enum entry names a
response property that the contract used to describe as a bare string and now
describes with the closed vocabulary the Server already returned.
A required-property entry names a property the handler already rejected when
missing or outside the new enum, so documenting it cannot break a working
client. A schema-restatement entry names a schema rewritten without `not`
for the Swift generator that accepts and rejects exactly the same requests.
Negotiated manifest-version entries name versions that the Server sends only
after the Player reports the required presentation schema and capability.
Older Player profiles retain their previous versions. PostgreSQL coverage in
`TestClockComponentChosenForEachPlayer` and
`TestEmptyComponentPolicyPreservesOlderPlayerAutoSkip` verifies that boundary.
A channel entry names the build channel that the Server reports. Only a Beta
release build reports `beta`, and Studio ships in the same image as the Server
that reports it, so the one consumer of the value moves with it.
Visitor-session entries name reasons that end a play on a touchscreen. A Player
reports them only for content with tap actions, which no release can author.
Studio is the one client that reads the property, and it ships in the same image.
Binding-format entries name the Layout text format that writes a number with
its own decimals. A response carries it only for a Layout that was saved with
it.
Unreleased-stack entries name endpoints that are new in the same unmerged PR
stack as the change: no release has ever served the base contract, so no
released client can break, and the only consumer (Studio) moves in the same
change. Withdrawn native-app entries name contract changes made after v1.6.0
for the native-first iOS app and reverted when that app moved to the
`ios/native-studio` branch: no release served them, and the Server, Studio
and iOS app revert together, so the contract returns to what v1.6.0 served.
Other new findings describe behavior changes and must be fixed.

GET /api/v1/system/status added the new `beta` enum value to the `data/channel` response property for the response status `200`: only a Beta release build reports it; Studio ships in the same image.
GET /api/v1/activity/proof-of-play added the new `idle_timeout` enum value to the `data/items/items/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/activity/proof-of-play added the new `session_limit` enum value to the `data/items/items/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/activity/proof-of-play added the new `visitor_navigation` enum value to the `data/items/items/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/activity/screens/{id} added the new `idle_timeout` enum value to the `data/currentPresentation/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/activity/screens/{id} added the new `idle_timeout` enum value to the `data/recentProofOfPlay/items/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/activity/screens/{id} added the new `session_limit` enum value to the `data/currentPresentation/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/activity/screens/{id} added the new `session_limit` enum value to the `data/recentProofOfPlay/items/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/activity/screens/{id} added the new `visitor_navigation` enum value to the `data/currentPresentation/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/activity/screens/{id} added the new `visitor_navigation` enum value to the `data/recentProofOfPlay/items/terminalReason` response property for the response status `200`: only a visitor session reports it; Studio ships in the same image.
GET /api/v1/player/manifest added the new `16.00` enum value to the `data/schemaVersion` response property for the response status `200`: correct the released component version; only Players with presentation schema 2 and the required Widget capability receive it.
GET /api/v1/player/manifest added the new `17.00` enum value to the `data/schemaVersion` response property for the response status `200`: schema 3 is explicitly negotiated; older Players keep schema 2 or the compatibility presentation.
GET /api/v1/player/manifest added the new `18.00` enum value to the `data/schemaVersion` response property for the response status `200`: external Widget components; only Players reporting widget.external-runtime can select them, so older Players keep their earlier version.
GET /api/v1/player/manifest added the new `19.00` enum value to the `data/schemaVersion` response property for the response status `200`: executable external Widget frames; only Players reporting widget.external-runtime@2 receive it.
GET /api/v1/player/manifest added the new `20.00` enum value to the `data/schemaVersion` response property for the response status `200`: external plugin entries; only Players reporting plugin.external-runtime receive it, and every other Player keeps its earlier version.
GET /api/v1/player/manifest added the new `21.00` enum value to the `data/schemaVersion` response property for the response status `200`: plugin state entries; only Players reporting plugin.host at version 2 receive it, and every other Player keeps its earlier version.
GET /api/v1/player/manifest added `#/components/schemas/ManifestPluginState` to the `data/plugins/items/` response property `oneOf` list for the response status `200`: the plugin_state entry travels only in schema 21, which only Players reporting plugin.host at version 2 receive; every other Player keeps its earlier plugin entries.

POST /api/v1/layouts added required request body: createLayout always decoded a details body.
PATCH /api/v1/layouts/{id} added required request body: updateLayout always decoded a details body.
PUT /api/v1/layouts/{id}/draft added required request body: saveLayoutDraft always decoded expectedDraftRevision plus document.
POST /api/v1/layouts/{id}/publish added required request body: publishLayout always decoded expectedDraftRevision.
POST /api/v1/layouts/{id}/revisions/{revisionId}/restore added required request body: restoreLayoutRevision always decoded expectedDraftRevision.
POST /api/v1/takeovers added required request body: activateTakeover always decoded a takeover body.
POST /api/v1/takeovers/{id}/cancel added required request body: cancelTakeover always decoded a reason body.
POST /api/v1/system/settings/import/preview added required request body: previewSettingsImport always decoded a settings export body.
POST /api/v1/system/settings/import/apply added required request body: applySettingsImport always decoded a settings export body.
POST /api/v1/presentation-overrides/{id}/stop added required request body: stopPresentationOverride always decoded a reason body.
PUT /api/v1/screens/{id}/power-assist added required request body: confirmPowerAssist always decoded a power confirmation body.
POST /api/v1/schedules/preview added required request body: previewSchedule always decoded a screen and timestamp body.
POST /api/v1/widgets/compile-preview added required request body: compileWidgetPreview always decoded a provider plus configuration body.
POST /api/v1/playlists/{id}/publish removed the success response with the status `200`: publishPlaylist answers 201 on publish and 202 on review submission, never 200.
POST /api/v1/locations added required request body: createLocation always decoded a location body.
PATCH /api/v1/locations/{id} added required request body: updateLocation always decoded a location body.
POST /api/v1/auth/login added required request body: login always decoded a username and password body.
POST /api/v1/content-folders added required request body: createContentFolder always decoded a folder body.
POST /api/v1/content-collections added required request body: createContentCollection always decoded a collection body.
POST /api/v1/content-tags added required request body: createContentTag always decoded a tag body.
PATCH /api/v1/playlists/{id} added required request body: updatePlaylist always decoded a details body.
PATCH /api/v1/playlists/{id}/items/{itemId} added required request body: updatePlaylistItem always decoded an item body.
PUT /api/v1/playlists/{id}/items/order added required request body: reorderPlaylistItems always decoded an itemIds body.
PATCH /api/v1/schedules/{id} added required request body: updateSchedule always decoded a schedule body.
POST /api/v1/screen-groups added required request body: createScreenGroup always decoded a group body.
PATCH /api/v1/screen-groups/{id} added required request body: updateScreenGroup always decoded a group body.
POST /api/v1/screen-groups/{id}/screens added required request body: addScreenGroupMember always decoded a screenId body.
PUT /api/v1/screen-groups/{id}/policy added required request body: putGroupPolicy always decoded a policy body.
PUT /api/v1/screens/{id}/policy added required request body: putScreenPolicy always decoded a policy body.
POST /api/v1/assets/websites added required request body: createWebsite always decoded a website body.
PATCH /api/v1/assets/{id}/website added required request body: updateWebsite always decoded a website body.
POST /api/v1/player-releases/github/device/poll added required request body: pollGitHubDeviceAuthorization always decoded a flowId body.
POST /api/v1/player/commands/{id}/result added required request body: resultPlayerCommand always decoded a command result body.
POST /api/v1/player/enroll added required request body: enrollPlayer always decoded an enrollment body.
POST /api/v1/player/pairing-sessions added required request body: createPairingSession always decoded a pairing body.
POST /api/v1/screens/{id}/commands added required request body: createPlayerCommand always decoded a command body.
POST /api/v1/update-deployments added required request body: createUpdateDeployment always decoded a deployment body.
POST /api/v1/data-sources removed the enum value `air_quality` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `atom` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `calendar` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `cap_alerts` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `csv` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `json` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `manual` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `rss` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `transit` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
POST /api/v1/data-sources removed the enum value `weather` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `air_quality` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `atom` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `calendar` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `cap_alerts` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `csv` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `json` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `manual` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `rss` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `transit` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
PATCH /api/v1/data-sources/{id} removed the enum value `weather` of the request property `provider`: the request property is now an open string, so the value is still accepted; the Server resolves provider against its live registry, which includes definition and plugin providers.
GET /api/v1/auth/status added the new `demo` enum value to the `authMethod` response property for the response status `200`: the value was already returned; the contract now names the vocabulary instead of a bare string.
GET /api/v1/auth/status added the new `oauth` enum value to the `authMethod` response property for the response status `200`: the value was already returned; the contract now names the vocabulary instead of a bare string.
GET /api/v1/auth/status added the new `passkey` enum value to the `authMethod` response property for the response status `200`: the value was already returned; the contract now names the vocabulary instead of a bare string.
GET /api/v1/auth/status added the new `password` enum value to the `authMethod` response property for the response status `200`: the value was already returned; the contract now names the vocabulary instead of a bare string.
GET /api/v1/auth/status added the new `pat` enum value to the `authMethod` response property for the response status `200`: the value was already returned; the contract now names the vocabulary instead of a bare string.
GET /api/v1/auth/status added the new `recovery_code` enum value to the `authMethod` response property for the response status `200`: the value was already returned; the contract now names the vocabulary instead of a bare string.
GET /api/v1/auth/status added the new `totp` enum value to the `authMethod` response property for the response status `200`: the value was already returned; the contract now names the vocabulary instead of a bare string.
POST /api/v1/oauth/approve removed the enum value `S256` of the request property `method`: the property is an open string now, so the Server, not the type, rejects an unsupported method with the same error as before.
POST /api/v1/oauth/deny removed the enum value `S256` of the request property `method`: the property is an open string now, so the Server, not the type, rejects an unsupported method with the same error as before.
GET /api/v1/oauth/authorize removed the enum value `S256` from the `query` request parameter `code_challenge_method`: the parameter is an open string now, so the Server, not the type, rejects an unsupported method with the same error as before.
POST /api/v1/data-sources/{provider}/preview removed the enum value `air_quality` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `atom` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `calendar` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `cap_alerts` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `csv` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `json` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `manual` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `rss` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `transit` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/data-sources/{provider}/preview removed the enum value `weather` from the `path` request parameter `provider`: the parameter is an open string now, because definition-backed providers are previewable too; every earlier value stays accepted.
POST /api/v1/oauth/ios-session request property `client_id` was restricted to a list of enum values: oauthIOSSession already rejected any client_id other than tilecast-ios, so the contract now names the only value the server ever accepted.
POST /api/v1/oauth/ios-session the request property `client_id` became required: oauthIOSSession already rejected a missing client_id, so documenting it cannot break a working client.
POST /api/v1/playlists/{id}/items the request body dependentRequired was added: when `layoutId` is present, `durationMs` are required: PlaylistItemInput restates the same rule without `not` for the Swift generator; layout items still need a duration and asset items are unchanged.
POST /api/v1/playlists/{id}/items removed `subschema #1, subschema #2` from the request body `oneOf` list: PlaylistItemInput restates the same oneOf branches without `not`; asset-only and layout-with-duration still validate, and neither, both, or layout-without-duration still fail.
PUT /api/v1/playlists/{id}/items/bulk removed `subschema #1, subschema #2` from the request body `oneOf` list: PlaylistBulkItemInput restates the same oneOf branches without `not`; transition-only and duration-only still validate, and both or neither still fail.
PATCH /api/v1/playlists/{id}/items/{itemId} the request body dependentRequired was added: when `layoutId` is present, `durationMs` are required: PlaylistItemInput restates the same rule without `not` for the Swift generator; layout items still need a duration and asset items are unchanged.
PATCH /api/v1/playlists/{id}/items/{itemId} removed `subschema #1, subschema #2` from the request body `oneOf` list: PlaylistItemInput restates the same oneOf branches without `not`; asset-only and layout-with-duration still validate, and neither, both, or layout-without-duration still fail.
GET /api/v1/plugin-store the response property `data/items/items/plugin` became optional for the status `200`: unreleased stack; the endpoint is new in PR #1339 and no release has served the base contract, so exactly-one-of plugin and marketplace can take its designed shape before merge.
GET /api/v1/plugin-store/{packageId} the response property `data/plugin` became optional for the status `200`: unreleased stack; the endpoint is new in PR #1339 and no release has served the base contract, so exactly-one-of plugin and marketplace can take its designed shape before merge.

POST /api/v1/users removed the enum value `administrator` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
POST /api/v1/users removed the enum value `contributor` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
POST /api/v1/users removed the enum value `editor` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
POST /api/v1/users removed the enum value `owner` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
POST /api/v1/users removed the enum value `viewer` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
POST /api/v1/users added the pattern `^[a-z][a-z0-9.-]{1,63}$` to the request property `role`: every earlier value (owner, administrator, editor, contributor, viewer) matches the pattern, which only describes the key shape the Server already enforces for built-in and custom role keys.
PATCH /api/v1/users/{id} removed the enum value `administrator` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
PATCH /api/v1/users/{id} removed the enum value `contributor` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
PATCH /api/v1/users/{id} removed the enum value `editor` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
PATCH /api/v1/users/{id} removed the enum value `owner` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
PATCH /api/v1/users/{id} removed the enum value `viewer` of the request property `role`: the request property is now an open key string, so the value is still accepted; custom roles add keys beyond the five built-in roles, and the Server resolves the key against its live role table.
PATCH /api/v1/users/{id} added the pattern `^[a-z][a-z0-9.-]{1,63}$` to the request property `role`: every earlier value (owner, administrator, editor, contributor, viewer) matches the pattern, which only describes the key shape the Server already enforces for built-in and custom role keys.

PUT /api/v1/users/{id}/screen-scopes added the new required request property `mode`: deliberate security change. The old contract read an empty grant list as the whole fleet, so the Server can no longer infer the mode from the grants; a caller that omits it receives 422 screen_access_mode_required instead of a silent widening. Studio sends the mode.

PUT /api/v1/plugins/countdown-bar/instances/{id} added the new required request property `expectedRevision`: deliberate compatibility change of Plugin Model V3 phase 1. The host now owns Countdown Bar instances and refuses an update that does not name the revision it read (428 `expected_revision_required`) so a stale edit can never overwrite a newer one. A client must send the `revision` from its last read. See docs/plugin-api-v3.md.

PUT /api/v1/alerts/nws/monitor api path removed without deprecation: deliberate compatibility change of the Plugin Model V3 legacy migration. Emergency Alerts moved to Plugin Manifest API 3, and the host now owns the monitor settings at `PUT /api/v1/alerts/nws/settings/organization` with an `expectedRevision`. The upgrade migration copies the monitor there. See docs/plugin-api-v3.md and docs/plugins.md.

POST /api/v1/alerts/nws/rules added required request body: spec correction. The route always required a rule document; the host-generated operation now describes it.

PUT /api/v1/alerts/nws/rules/{id} added required request body: spec correction. The route always required a rule document; the host-generated operation now describes it, with the `expectedRevision` the host requires since Emergency Alerts moved to Plugin Manifest API 3.

PUT /api/v1/alerts/nws/rules/{id} added the new path request parameter `id`: spec correction. The path always had the `id` parameter; the host-generated operation declares it on the operation instead of the path item.

DELETE /api/v1/alerts/nws/rules/{id} added the new path request parameter `id`: spec correction. The path always had the `id` parameter; the host-generated operation declares it on the operation instead of the path item.

DELETE /api/v1/alerts/nws/rules/{id} removed the success response with the status `200`: deliberate compatibility change of the Plugin Model V3 legacy migration. The host deletes an instance with `204 No Content`, as for every Plugin Manifest API 3 plugin.

POST /api/v1/me/security/totp/confirm added the new required request property `password`: deliberate security change. Confirming an authenticator app adds a sign-in factor, so the Server now asks for the account password first, as it already does before removing a factor; a stolen session alone can no longer plant a factor. A caller without it receives 403. Studio, the only caller, sends the password in the same change.

POST /api/v1/me/security/passkeys/options added required request body: deliberate security change. Starting a passkey registration adds a sign-in factor, so the Server now asks for the account password before it issues the challenge; a stolen session alone can no longer plant a passkey. Studio, the only caller, sends the password in the same change.

GET /api/v1/assets removed the enum value `media` from the `query` request parameter `type`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
GET /api/v1/assets/{id}/thumbnail removed the media type `image/jpeg` for the response with the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
GET /api/v1/layouts/{id}/preview-image removed the media type `image/jpeg` for the response with the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
GET /api/v1/navigation api path removed without deprecation: withdrawn with the native-first iOS app; the path was added after v1.6.0 and no release served it, and the native app that called it moves to the ios/native-studio branch.
GET /api/v1/operations/commands api path removed without deprecation: withdrawn with the native-first iOS app; the path was added after v1.6.0 and no release served it, and the native app that called it moves to the ios/native-studio branch.
GET /api/v1/operations/groups/{id}/settings api path removed without deprecation: withdrawn with the native-first iOS app; the path was added after v1.6.0 and no release served it, and the native app that called it moves to the ios/native-studio branch.
GET /api/v1/operations/overview api path removed without deprecation: withdrawn with the native-first iOS app; the path was added after v1.6.0 and no release served it, and the native app that called it moves to the ios/native-studio branch.
GET /api/v1/operations/screens/{id}/settings api path removed without deprecation: withdrawn with the native-first iOS app; the path was added after v1.6.0 and no release served it, and the native app that called it moves to the ios/native-studio branch.
GET /api/v1/playlists the response property `data/items/items/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
POST /api/v1/playlists the response property `data/usage` became nullable for the status `201`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
GET /api/v1/playlists/{id} the response property `data/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
PATCH /api/v1/playlists/{id} the response property `data/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
POST /api/v1/playlists/{id}/duplicate the response property `data/usage` became nullable for the status `201`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
POST /api/v1/playlists/{id}/items the response property `data/usage` became nullable for the status `201`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
PUT /api/v1/playlists/{id}/items/bulk the response property `data/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
PUT /api/v1/playlists/{id}/items/order the response property `data/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
DELETE /api/v1/playlists/{id}/items/{itemId} the response property `data/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
PATCH /api/v1/playlists/{id}/items/{itemId} the response property `data/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
POST /api/v1/playlists/{id}/revisions/{revision}/restore the response property `data/playlist/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
PUT /api/v1/playlists/{id}/tag-rule the response property `data/usage` became nullable for the status `200`: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
POST /api/v1/screens/{id}/commands request property `type` was restricted to a list of enum values: restores the v1.6.0 contract; the change being undone was made after v1.6.0 for the native-first iOS app, no release served it, and the Server and Studio revert in the same change.
GET /api/v1/layouts/{id} added the new `auto` enum value to the `data/draft/placements/items/primitive/binding/format` response property for the response status `200`: only a text saved with this format returns it; Studio ships in the same image.
GET /api/v1/layouts/{id}/revisions added the new `auto` enum value to the `data/items/items/document/placements/items/primitive/binding/format` response property for the response status `200`: only a text saved with this format returns it; Studio ships in the same image.
PATCH /api/v1/layouts/{id} added the new `auto` enum value to the `data/draft/placements/items/primitive/binding/format` response property for the response status `200`: only a text saved with this format returns it; Studio ships in the same image.
POST /api/v1/layouts added the new `auto` enum value to the `data/draft/placements/items/primitive/binding/format` response property for the response status `201`: only a text saved with this format returns it; Studio ships in the same image.
POST /api/v1/layouts/{id}/duplicate added the new `auto` enum value to the `data/draft/placements/items/primitive/binding/format` response property for the response status `201`: only a text saved with this format returns it; Studio ships in the same image.
POST /api/v1/layouts/{id}/publish added the new `auto` enum value to the `data/oneOf[#/components/schemas/LayoutRevision]/document/placements/items/primitive/binding/format` response property for the response status `201`: only a text saved with this format returns it; Studio ships in the same image.
POST /api/v1/layouts/{id}/revisions/{revisionId}/restore added the new `auto` enum value to the `data/draft/placements/items/primitive/binding/format` response property for the response status `200`: only a text saved with this format returns it; Studio ships in the same image.
PUT /api/v1/layouts/{id}/draft added the new `auto` enum value to the `data/draft/placements/items/primitive/binding/format` response property for the response status `200`: only a text saved with this format returns it; Studio ships in the same image.
