# Tilecast Plugin Manifest API 3

Status: accepted for phase 1 of [ADR: Plugin Model V3](adr/plugin-model-v3.md),
with the host connections of phase 2. Every bundled plugin uses Plugin
Manifest API 3. Plugin API v1 is retired. Later phases of the ADR add more
members to this contract. This document does not describe a member that no phase has
implemented.

## Supported generations

| Generation                        | `apiVersion` | Used by                                                                           |
| --------------------------------- | ------------ | --------------------------------------------------------------------------------- |
| Plugin API v1                     | 1            | Retired. A v1 manifest is refused.                                                |
| [Plugin API v2](plugin-api-v2.md) | 2            | No bundled plugin                                                                 |
| Plugin Manifest API 3             | 3            | Countdown Bar, Emergency Alerts, Forms, Room Sign, Square Menu Board, new plugins |

Both supported generations load from `plugins/<name>/` and use the same Server
contribution interfaces, Studio host, migrations, and generated files.
Version 2 is supported without change. Version 3 is additive. A version 3
manifest keeps every shared member of version 2, including the `player`
contribution.

## What changes for a plugin author

A plugin that stores ordinary instances no longer writes its own storage,
routes, OpenAPI, automation mapping, or Studio pages. The plugin declares
settings and instance kinds in its manifest. The host does the rest. The
plugin implements at most two hooks.

The host owns these items for each instance:

- storage in `plugin_instances` and `plugin_instance_targets`
- a revision, and the atomic comparison of `expectedRevision`
- enabled state, priority, and the schedule
- authorization of the stored target and of the new target
- audit events, and manifest invalidation for the affected screens only
- font usage for `font` fields and media usage for `media_asset` fields
- encrypted storage of `secret` fields
- status counts and removal blockers
- the dashboard routes, the OpenAPI operations, and the automation mapping
- the list, create, edit, and settings pages in Studio

## Trust model

A bundled plugin is first-party Go code in the Server process. The rules in
this document prevent mistakes. They do not contain a plugin that is
compromised. A bundled plugin keeps direct SQL on its own tables.

A bundled plugin does not receive new `Host` fields for version 3 features.
The `Host` struct stays for versions 1 and 2. A version 3 plugin reaches the
Server through the typed service client (see [Service client](#service-client)).

`npm run plugins:check` refuses a Plugin Manifest API 3 plugin that opens its
own network connection. It refuses `http.Client`, `http.Get`, `net.Dial`, and
the related calls in non-test Go files. A plugin sends requests through host
connections and `http.fetch@1` instead. This check finds mistakes. It is not a
security control.

## Manifest members

A version 3 manifest adds these members to the shared ones.

| Member              | Meaning                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `services`          | Server services (`name@version`) that the typed client may call.                                 |
| `settings`          | Host-owned settings: `organization` and `screen` field lists.                                    |
| `instances`         | Instance kinds, at most sixteen. A plugin may declare none.                                      |
| `connections`       | Host-owned outbound connections, at most eight. See [Plugin connections](plugin-connections.md). |
| `studio.entrypoint` | Optional. Omit it when the generated pages are enough.                                           |

A version 3 manifest does not accept `capabilities.playerManifest`,
`capabilities.network`, or `runtime`. It requires `api.basePaths` and a
`studio` route when it declares instances. A plugin that declares organization
settings and a Studio route also needs `api.basePaths`. The host mounts the
generated routes below the first base path and the generated pages at the Studio
route.

### Settings

`settings.organization` has one value for each field. `settings.screen` has one
value for each field and screen. The instance scope is the field list of an
instance kind. Fields use the [configuration schema](config-schema.md) with the
plugin profile.

### Instance kinds

| Member       | Meaning                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------- |
| `kind`       | Identifier stored with each instance. It never changes.                                       |
| `noun`       | Singular and plural names for Studio.                                                         |
| `path`       | URL segment below the API base path and the Studio route.                                     |
| `operations` | PascalCase names for the generated operations, for example `CountdownBarInstance`.            |
| `targeting`  | `screens` or `none`.                                                                          |
| `schedule`   | `none`, `window`, or `weekly`. A schedule needs `targeting: screens`.                         |
| `priority`   | Optional `minimum`, `maximum`, and `default`. The host projects the strongest instance first. |
| `fields`     | Configuration fields.                                                                         |

The names `id`, `kind`, `plugin`, `name`, `enabled`, `priority`, `targetScope`,
`targetIds`, `schedule`, `revision`, `expectedRevision`, `secrets`,
`clearSecrets`, `createdAt`, `updatedAt`, and `createdBy` belong to the host. A
field key must not use them.

The reserved paths `settings`, `secrets`, `status`, `install`, `kinds`, and
`connections` are not valid kind paths.

#### Limit of sixteen kinds

A plugin declares at most sixteen instance kinds. The limit bounds the
generated contract surface. Each kind creates generated routes, five CRUD
OpenAPI operations, five automation commands, Studio resources, and
validation work. Sixteen kinds permit a complex plugin and keep that surface
bounded and reviewable. The limit is `MaxInstanceKinds` in the Go SDK and
`MAX_INSTANCE_KINDS` in the TypeScript schema. A test keeps them equal, and
tests check that 16 kinds validate, 17 kinds fail, and the generated routes,
operations, and automation commands at the limit are distinct.

Studio navigation does not set the limit:

| Kinds   | Navigation                                       |
| ------- | ------------------------------------------------ |
| 1       | No kind navigator                                |
| 2 to 4  | Tabs                                             |
| 5 to 16 | A labelled selector that fits a phone-width page |

Both forms go to the canonical route of the kind. The URL is the only
selected state, so browser back and forward move between kinds. The list,
create, and edit routes of each kind do not change.

#### Plugins without instances

A plugin may declare `"instances": []`. Such a plugin can consist of
settings, services, connections, feeds, events, webhooks, providers, and its
own Studio pages, in any combination. The host does not require an
artificial instance.

The Studio route of a plugin without instances lands on the first generated
page it has, in this order: organization settings, connections, feeds,
webhooks, and status. A plugin that declares its own Studio index page keeps
it, and the host adds no landing page. The organization settings page is
also at `settings` whenever the plugin declares organization settings.

### Schedule modes

The schedule controls when the host projects an instance. The host owns these
semantics. A domain calendar, such as A and B days or a bell schedule, stays
plugin data.

- `window`: `startsAt` and `endsAt`, at most 366 days apart.
- `weekly`: `timezone`, `days` (0 is Sunday), `startTime`, and `endTime` as
  `HH:MM`. The end must be after the start on the same day.

The host stores the next start or end in `next_schedule_change_at`. A host
worker revises the manifests of the affected screens at that instant. The Player
state of a scheduled instance expires at the end of the current period, so an
offline Player stops showing it on time.

A plugin that needs its own timing keeps the schedule mode `none`. Countdown Bar
does this: its countdown schedule is configuration that the Player evaluates.

## API

For each kind, the host mounts these routes below the first base path. The API
uses one flat JSON object: the host members and the kind fields side by side.

| Route                                        | Access                    |
| -------------------------------------------- | ------------------------- |
| `GET    <base>/<path>`                       | Viewer                    |
| `POST   <base>/<path>`                       | `plugins.manage`          |
| `GET    <base>/<path>/{id}`                  | Viewer                    |
| `PUT    <base>/<path>/{id}`                  | `plugins.manage`          |
| `DELETE <base>/<path>/{id}`                  | `plugins.manage`          |
| `GET/PUT <base>/settings/organization`       | Viewer / `plugins.manage` |
| `GET/PUT <base>/settings/screens/{screenId}` | Viewer / `plugins.manage` |

`pluginctl` writes the OpenAPI operations and the automation mapping from the
manifest. The operation names are `list<Plural>`, `get<Singular>`,
`create<Singular>`, `update<Singular>`, and `delete<Singular>`. The generated CLI
path is `tilecast plugin <plugin-dir> <kind> <list|get|create|update|delete>`.

### Revisions

Every instance and every settings document has a revision.

- A create returns revision 1. Each successful update adds 1.
- An update must send `expectedRevision`. A request without it answers `428`
  with `expected_revision_required`.
- The host compares the revision and changes the data in one transaction that
  holds the row lock. A stale revision answers `409` with
  `plugin_instance_revision_conflict`. The answer carries
  `details.currentRevision`. A stale update changes nothing: not the
  configuration, the targets, the schedule, the secrets, or the references.
- Settings that were never saved have revision 0. The host supplies the same
  defaults to Studio and to instance projections.

### Authorization

The host applies the capability and the screen rule of every other Studio
route.

- A write needs `plugins.manage`. Studio does not use the role name.
- An operator must be able to target the screens that an instance reaches now
  and the screens that it will reach. A scoped operator cannot move an instance
  out of its scope. The answer is `403 out_of_scope`.
- A screen setting uses the screen rule. A screen outside the operator's access
  answers `404`.
- A secret write needs the same capability as the owning write.

### Errors

The error shape is the Tilecast shape: `{ "error": { "code", "message" } }`.
Codes: `invalid_plugin_configuration` (`400`), `out_of_scope` (`403`),
`plugin_instance_not_found` (`404`), `plugin_not_installed` (`409`),
`plugin_instance_revision_conflict` (`409`), `plugin_settings_revision_conflict`
(`409`), `expected_revision_required` (`428`), and `secrets_unavailable`
(`503`).

## Plugin hooks

```go
type InstanceValidator interface {
    ValidateInstance(ctx context.Context, instance plugin.HostedInstance) error
}

type SettingsValidator interface {
    ValidateSettings(ctx context.Context, scope string, screenID uuid.UUID,
        values map[string]any) error
}

type InstanceProjector interface {
    ProjectInstance(ctx context.Context, instance plugin.HostedInstance,
        target plugin.ProjectionTarget) (plugin.InstanceProjection, error)
}
```

`ValidateInstance` runs after the host checks every field against the schema.
It returns an error that wraps `plugin.ErrInvalid` to refuse an instance. It
judges the domain meaning, for example a rule between two fields.

`ValidateSettings` does the same for a settings write. It runs after the host
normalizes the values and before the host stores them. A plugin that
implements it must declare settings. The hook may also note the change, for
example to bring a timer forward. It must not write the settings.

`ProjectInstance` maps one eligible instance to Player state. The host chooses
the eligible instances: enabled, targeted at the screen, inside the schedule,
strongest priority first. The host does not ask the plugin about authorization,
targeting, or arbitration. The host sets the state ID to the instance ID, adds
the library fonts that the font fields choose, and limits `validUntil` to the end
of the schedule period.

`InstanceProjection.Legacy` is the optional Plugin API 1 entry for a Player
without the Plugin API 2 host. A plugin returns it only when it declares
`player.v1ManifestTypes`. The Player protocol does not change.

A plugin that implements `InstanceDemoSeeder` adds Demo Mode instances. The host
creates them through its own instance service.

The host counts the instances for the catalog and for the removal blockers with
its own queries. The plugin does not implement `StatusReporter` or
`RemovalGuard` for its instances. Every instance, enabled or not, blocks
removal.

## Service client

The package service registry in `apps/server/internal/extensions/services` is
the one Server service vocabulary. An installed package calls it through
`tilecast.call_v1`. A bundled version 3 plugin calls it through a generated,
typed Go client, in the Server process. See
[External package service capabilities](package-services.md).

A capability has callers: `package`, `bundled`, or both. A capability without a
caller list is for packages only, as before. Phase 1 gives bundled plugins:
`organization.read@1`, `instance.read@1`, `screens.read@1`, `targets.resolve@1`,
`targets.resolve@2`, `users.read-basic@1`, and the new `settings.read@1` and
`secrets.read@1`. Phase 2 adds `http.fetch@1`, `storage.kv@1`,
`timers.schedule@1`, `timers.cancel@1`, `feeds.publish@1`, and
`instances.read@1`. The new services are for bundled plugins only. The
platform validation stage adds `content.read@2` and `activity.read@1` for
packages and bundled plugins. They read the content library and measured
Activity in all three contexts. A plugin declares each by its exact version;
installation alone grants nothing. `content.read@1` stays a package-only
grant. See [Plugin read services](plugin-read-services.md).
`instances.read@1` reads the plugin's own instances (`get` one, or `list` in
pages of 500 in ID order, never a secret). `get` also answers the target of a
kind with screen targeting, so durable work can act on the instance's
screens. The SDK `ListInstances` reads all
pages. A timer callback uses this service, because a timer carries only its
key and payload.

The call uses the same dispatcher, so it gets the same operation, context,
validation, authorization decision, and audit as a package call. A test holds
the two to the same decisions.

The host binds the call:

- The plugin identity is the plugin that the host invokes. The client takes no
  plugin or package argument.
- The context comes from what the host is doing. A route handler is `studio`
  with the signed-in operator. A worker, a seed, and a validation without an
  operator are `background`. A projection is `system`. A `background` or
  `system` call never carries an operator. It reads the installation-wide
  view of the operation under the declared service, never as the person who
  configured the plugin. See
  [Plugin read services](plugin-read-services.md#one-rule-for-unattended-calls).
- A call outside a host invocation, under another plugin's invocation, or after
  the invocation ended is refused.
- A plugin can call only the services that its manifest declares in `services`.

After a change to the registry, regenerate the client with one command from
`apps/server`:

```sh
go run ./internal/extensions/services/gen
```

The command writes `packages/plugin-sdk/go/plugin/services_registry_gen.go` and
`packages/plugin-sdk/server-services.json`. A test fails while they differ from
the registry. `plugintest.Services` builds the client over a handler for a
plugin's own tests.

## Secrets

A `secret` field is write-only for Studio. The Server stores it with envelope
encryption. A read through the API returns `set`, `not_set`, or `needs_value`
for each secret, never the value. A plugin reads a value with `secrets.read@1`
in a `studio`, `background`, or `system` context. See
[Plugin secrets](plugin-secrets.md).

A secret never enters a Player manifest, Player state, a log, an audit event, a
URL, or an error message. The audit event of a write names the secret keys that
changed.

## Connections

A plugin declares its outbound connections in `connections`. An Owner or
Administrator creates connection records on the generated Connections page and
gives the network consents there. A `connection` field holds a record ID. The
plugin calls `http.fetch@1` with that ID. See
[Plugin connections](plugin-connections.md) for the declaration, the address
and redirect rules, the consents, secret headers, and the failure codes.

An `oauth2` connection adds an OAuth 2.0 provider. The operator registers an
OAuth client, enters its ID and secret on the connection page, and selects
Connect. The host runs the authorization code flow with PKCE, stores the
tokens as connection secrets, refreshes them, and adds the bearer header to
`http.fetch@1`. Plugin code never receives a token. See
[OAuth 2.0 connections](plugin-connections.md#oauth-20-connections).

Studio adds a **Connections** page below the plugin's route when the manifest
declares connections. The install review on the plugin's catalog page shows
each declaration: its origins, whether an operator enters the origin, private
network, plain HTTP, plaintext secrets, a response or time limit above the
default, and the OAuth endpoints and scopes.

## Storage and timers

A plugin keeps small values with `storage.kv@1`: 128-byte keys, 64 KiB values,
1 MiB in all, and an atomic `compareAndSet`. A plugin that declares
`timers.schedule@1` implements `HandleTimer(ctx, plugin.Timer) error`; the host
calls it at least once for each due timer, in the `system` context. See
[Plugin storage and timers](plugin-storage.md).

## Feeds

A plugin declares the datasets it publishes in `feeds` and publishes them
with `feeds.publish@1`. Each dataset is an ordinary Data Source with the
provider `<plugin id>.<feed id>`. The host stores the records, applies
operator overrides by policy, imports remote images as private plugin
assets, and reports late feeds in Content Health. See
[Plugin feeds](plugin-feeds.md).

## Events

A plugin declares the events it publishes and the events it receives in
`events`. It publishes with `events.publish@1`, and the host queues one
delivery for each installed subscriber. A subscriber implements
`HandleEvent(ctx, plugin.Event) error`; the host calls it at least once, in
order for each subject. Core events come from a closed vocabulary. A plugin
event has the full name `plugin.<plugin id>.<name>@<version>`, and its payload
contract never changes under a version. See [Plugin events](plugin-events.md).

## Webhooks

A plugin declares inbound endpoints in `webhooks`. The host owns
`POST /api/v1/hooks/{pluginId}/{webhookId}`. It authenticates each request
with a `tch_` webhook token, a signature that it verifies with an
organization secret setting, or a fetch-back event ID. It answers a declared
handshake itself, drops a repeated delivery ID, and answers the declared
`200` or `202` only after the request is queued. A plugin implements
`HandleWebhook(ctx, plugin.Webhook) error`, and `VerifyWebhook` for a
`verify` signature. See [Plugin webhooks](plugin-webhooks.md).

## Provider slots

A plugin fills core provider slots in `providers`. A notification channel
(`providers.notifications.channels`) implements `DeliverNotification` and
delivers notifications that notify already decided to send. A Content Health
check (`providers.contentHealth.checks`) implements `CheckContent` and
receives one changed, read-only content model of a declared kind at a time.
Core owns recipients, policy, incidents, and recovery. See
[Plugin provider slots](plugin-providers.md).

## Personal data

A field of the plugin profile can carry `personal: { retentionDays }`, from 1 to
3650 days. Phase 1 enforces this:

- The manifest validator refuses a personal field that is `required`, because
  the host removes the value when the retention ends.
- A personal field is top level. A repeating group does not hold one.
- The host records when each personal field was last written. A host task runs every six hours. It removes a value, and a secret, that is
  older than its retention.
- When the task removes a value, it increases the document revision and
  releases references to fonts and media that the document no longer uses.
- `PersonalFields()` gives later features the declarations.

Backups keep personal data until the backup expires. Countdown Bar declares
no personal field.

A personal field of a [feed](plugin-feeds.md#personal-data) or a
[moderation queue](plugin-moderation.md#retention) has the same marker and
retention.

### Personal data declaration

A plugin declares `personalData` for the rights of one person:

```json
{
  "personalData": {
    "subject": { "label": "Email address", "key": "email" },
    "retentionDays": 365
  }
}
```

- `subject.key` is the key of a personal field of a moderation queue or a
  feed. The host finds a person's data by an exact match of that value.
- `retentionDays` is from 1 to 3650. It bounds the personal data in the
  plugin's own tables. A plugin that declares it implements
  `PersonalDataHandler`, and a plugin that implements it declares it.
- A declaration has a subject, a retention, or both. Without a retention,
  the subject key must be a personal field.

The host calls `PurgeExpired(ctx, before)` once a day with the time before
which the plugin's records end. Each call has 30 seconds. The audit event
`plugin.personal_data.expired` records the count or the failure, and it is
also the record of the last run.

### Export and erasure

An Owner exports or erases the data of one subject on the plugin's
**Status** page. The capability `plugins.privacy.manage` is reserved to
Owners. The subject is in the request body, never in the URL:

| Route                                                  | Result                                 |
| ------------------------------------------------------ | -------------------------------------- |
| `POST /api/v1/plugins/{pluginId}/personal-data/export` | The subject's items, records, and data |
| `POST /api/v1/plugins/{pluginId}/personal-data/erase`  | The counts of what was erased          |

- Export returns the moderation items that still have content, the feed
  records, and the result of `ExportSubject`.
- Erasure removes the content of each matching moderation item and
  withdraws a pending one. It removes each personal value of a matching feed
  record, and the override of that field, with the retention fingerprint, so
  the same publication does not bring it back. Then the host calls
  `EraseSubject` and projects the changed datasets again.
- When `ExportSubject` or `EraseSubject` fails, the request fails with
  `personal_data_hook_failed`, and the host changes nothing.
- The audit events `plugin.personal_data.exported` and
  `plugin.personal_data.erased` record counts, never the subject.

### Sensitive Player state

A Player state declaration with `"sensitive": true` can hold personal data.
The Server sends it only to a Player that reports `plugin.state.sensitive`
at version 1. No Player reports it yet, so sensitive state never leaves the
Server. A plugin must show the display without it.

## Resource ownership

- A `font` field records a font usage for the instance. The font library
  refuses to remove a family that an instance, enabled or not, uses.
- A `media_asset` field records a reference in `plugin_media_references`. The
  media library refuses to archive or delete an asset that a settings document or
  an instance references.
- Deleting an instance, or an update that removes a value, releases the
  references and the secrets of the instance.

## Compatibility

- Version 1 and version 2 manifests parse and run as before. The fixtures of both
  versions run in the Go and the TypeScript tests.
- The shared fixtures in `packages/plugin-sdk/testdata/manifests` keep the Go
  parser and the Zod schema in agreement. `api-version-4.json` replaces the
  former unsupported-version fixture.
- The Player protocol does not change. A Player that hosts Plugin API 2 receives
  `plugin_state`. A Player without it receives the Plugin API 1 entry.
- `npm run plugins:new -- <id> --plugin-api 3` scaffolds a version 3 plugin.
  `--no-instances` scaffolds one without instance kinds: it declares one
  organization setting, so Studio has a landing page, and no instance hooks.
  Add `--no-studio` to it for a Server-only plugin: the scaffold then
  declares no Studio route and no setting. `--no-studio` without
  `--no-instances` is an error, because instances need their Studio pages.
  A scaffold declares no Server service. An analysis-style plugin adds only
  the read services it needs, `content.read@2` or `activity.read@1`. See
  [Plugin read services](plugin-read-services.md).

## Countdown Bar on Plugin Manifest API 3

Countdown Bar keeps its five operations, its URLs, its fields, and its Player
output. These facts changed:

- The host stores the instances. Migration `00139` copies each existing bar into
  `plugin_instances` with the same ID, so Player state IDs, font usage, and audit
  history point at the same bar. The legacy `countdown_bar_instances` and
  `countdown_bar_targets` tables stay, unread, for one release. A later
  migration drops them.
- An update must send `expectedRevision`. Existing clients that update without
  it receive `428`. This is the deliberate change of this phase.
- The audit actions are `plugin.instance.created`, `plugin.instance.updated`,
  and `plugin.instance.deleted`. The removal blocker kind is
  `countdown_bar_instance`.
- Studio generates the pages. `studio/index.tsx` only supplies the icon. Studio
  does not link the urgency stages to the lead time any more. The stage values
  keep their schema defaults.
- The `GET` response has no `null` members. An unset optional field is absent.

An upgrade test (`plugins/countdown-bar/server/upgrade_integration_test.go`)
builds a database at schema 138 with weekly, one-time, location, screen, group,
and all-screen bars, a font, and a disabled bar. It checks that the migrated
installation projects the same Plugin API 1 entries and the same Plugin API 2
state to the same screens.

### Line counts

`scripts/plugins/countdown-bar-lines.sh [revision]` counts physical lines of the
plugin's own files with `wc -l`. It does not count the Store artwork, the
generated `automation.gen.json`, the locale files, or the generated OpenAPI. The
before revision is `a94e81b1b`, the last commit before the move.

| Category                                                                 | Before | After |
| ------------------------------------------------------------------------ | -----: | ----: |
| Server CRUD, storage, targets, routes (`server/{store,http,plugin}.go`)  |    489 |    88 |
| Migrations                                                               |    117 |   172 |
| Studio CRUD and editor (`studio/*.ts`, `studio/*.tsx`)                   |  1,167 |     6 |
| API and automation (`api/`, `automation.yaml`)                           |    243 |     0 |
| Domain validation, projection, demo (`model.go`, `demo.go`, `plugin.go`) |    250 |   145 |
| Player runtime (`runtime/`)                                              |    725 |   725 |
| Manifest (`tilecast.plugin.json`)                                        |     76 |   437 |
| Tests                                                                    |  1,375 | 1,111 |

The `server/plugin.go` file moved from storage code to the two hooks. The manifest
grew because the field schema now lives there. The after migration count
includes the copy migration. Generic code is new for the whole Server: the
instance, settings, schedule, secret, and Studio code is shared by every plugin of
this kind and is not in the table.

## Emergency Alerts on Plugin Manifest API 3

Emergency Alerts keeps its matching, its Takeovers, its ticker bar, its
activation records, and its audit history. These facts changed:

- The monitor is the organization settings. Its values are `enabled`,
  `connection`, `areas`, `zones`, and `pollIntervalSeconds`. The `PUT
/alerts/nws/monitor` route is removed. Studio and clients write
  `/alerts/nws/settings/organization` with `expectedRevision`.
- The rules are instances of the kind `rule`. Migration `00157` copies each
  rule into `plugin_instances` with the same ID, so live activations, managed
  Data Sources, Widgets, and playlists, and audit history point at the same
  rule. A host instance targets screens or groups. A legacy rule with both
  becomes two instances: the screens keep the original ID, and the groups move
  to a new instance named "(groups)". A screen that is in both target sets can
  show the same alert twice. Both Takeovers end together.
- The managed Data Source, Widget, and playlist of a built-in rule move to
  `alert_rule_presentations`, which the instance owns.
- The legacy `alert_rules` and `alert_rule_targets` tables stay, unread, for
  one release. A later migration drops them. `alert_monitor` keeps the poll
  health.
- The plugin reaches `api.weather.gov` through an `nws` connection and
  `http.fetch@1`. The migration creates the connection for an installation
  that has a monitor or rules. A new installation adds it once in Studio.
- A durable `poll` timer replaces the background worker. The migration
  schedules it when monitoring is on. A change to the settings or a rule brings
  the next poll forward. `BackgroundJobsAllowed` still stops polls.
- When monitoring is off, live alerts stay until they expire, as before. Each
  poll clears expired activations even then, so the removal blocker for live
  alerts clears.
- The Player contribution uses `definePlayerPlugin` with `player.clock@1` and
  `player.surface@1`. `player.v1ManifestTypes` keeps the `alert_ticker` entry
  for Players without the Plugin API 2 host. When two rules show a bar on one
  screen, the stronger NWS severity wins after priority.
- Update sends `expectedRevision`, delete answers `204`, and a rule that sets
  `priority` is refused. The OpenAPI compatibility exemptions list each change.

The upgrade test (`plugins/emergency-alerts/server/upgrade_test.go`) builds a
database at schema 154 with a monitor, a mixed screen and group rule, a ticker
rule, a disabled rule, and a live ticker activation. It checks the IDs, the
split, the settings and connection, the live bar, the pending poll timer, and a
poll that raises a Takeover for both halves of the split rule. The other tests
in that directory cover outages, overlapping alerts, restarts through the
durable timer, removal, sync groups, and operator Takeovers during an alert.

## Forms on Plugin Manifest API 3

Forms declares `apiVersion` 3 and no settings, instances, or connections.
Its domain data stays in its own tables: forms are Data Sources, and
submissions, attachments, workflow states, approvals, views, grants, and
history are `form_*` rows. The host stores none of them, because a form is not
an ordinary instance. Its routes, OpenAPI fragment, Studio pages, portal,
inbox, and Data Source provider are unchanged. No migration runs, so form IDs,
submission IDs, and audit history stay the same.

Forms keeps its projection worker (`WorkerProvider`). The worker is not a
Plugin API 1 member. It wakes forms at their next time boundary and retries
every 15 seconds. A durable timer would park after its last attempt and stop
the projection until an Owner retries it, so the move keeps the worker.

Plugin Manifest API 3 adds one rule to Forms: its Go code must not open its
own network connections. `pluginctl check` applies this rule, and Forms opens
none.

## Plugin capabilities

A plugin declares plugin capabilities in `access.capabilities`. Each one has a
`name`, a `title`, a `description`, and optional `requires`. See
[Access control](access-control.md#plugin-capabilities) for the role rules.

```json
{
  "access": {
    "capabilities": [
      {
        "name": "call",
        "title": "Call the next number",
        "description": "Advance the queue from the counter."
      },
      {
        "name": "reset",
        "title": "Reset the queue",
        "description": "Start the queue again from one.",
        "requires": ["call"]
      }
    ]
  }
}
```

- A name matches `^[a-z][a-z0-9_]{0,31}$`. A plugin declares at most 32
  capabilities. The key `plugin.<plugin id>.<name>` has at most 128
  characters.
- `requires` holds short names of capabilities of the same plugin, or full
  core keys such as `screen.read`. A key of another plugin is refused. A
  cycle is refused.
- A route declares `plugin.AccessCapability("call")` or
  `plugin.AccessCapability("screen.read")`. `CheckDeclarations` refuses a
  name that the manifest does not declare.
- The install review lists the capabilities, and the custom roles that still
  hold a capability of the plugin from an earlier installation.
- The test harness serves a capability route as Owner or Administrator with
  every plugin capability, and `ServeWithCapabilities` serves it as a custom
  role.

## Kiosks

A kiosk is a shared device, such as a counter tablet, that shows one plugin
page and no other part of Studio. No person signs in on a kiosk. The plugin
declares kiosk pages in `access.kiosks`. See
[ADR: Plugin capabilities and plugin sessions](adr/plugin-access-and-sessions.md#kiosk).

```json
{
  "studio": {
    "route": "/plugins/sample-counter",
    "entrypoint": "./studio/index.tsx",
    "additionalRoutes": ["/sample-counter/keypad"]
  },
  "access": {
    "capabilities": [
      {
        "name": "advance",
        "title": "Advance",
        "description": "Call the next number."
      },
      {
        "name": "reset",
        "title": "Reset",
        "description": "Start again.",
        "requires": ["advance"]
      }
    ],
    "kiosks": [
      {
        "id": "keypad",
        "title": "Counter keypad",
        "route": "/sample-counter/keypad",
        "capabilities": ["advance", "reset"]
      }
    ]
  }
}
```

- A plugin declares at most 8 kiosk pages. An `id` matches
  `^[a-z][a-z0-9_]{0,31}$`.
- `route` is a Studio path in `studio.additionalRoutes`, outside `/kiosk`. The
  plugin needs a Studio entrypoint. Its Studio module declares the route as a
  standalone route with `topLevel: true` and `kiosk: true`.
- `capabilities` holds plugin capabilities that the plugin declares. A kiosk
  page cannot offer a capability that requires a core capability.
- `instanceKind`, when present, names an instance kind of the plugin. The
  operator then chooses one instance for each kiosk, and the route handler
  reads it from `Principal.Kiosk.InstanceID`.
- A route that a kiosk can use declares `plugin.AccessKiosk("advance")`.
  `CheckDeclarations` refuses the route when no kiosk page offers that
  capability. A person with the capability uses the route at its usual
  path. A kiosk uses it at `/api/v1/kiosk` followed by the usual path.
- For a kiosk request, `Principal.Kiosk` holds the kiosk ID, name, page, and
  instance. `Principal.UserID` is the account that created the kiosk, and
  `Principal.Role` is empty.

An Owner, or a role with `plugins.manage`, creates a kiosk in Studio at
**Plugins > Kiosks**. The operator chooses the page, the capabilities, and a
lifetime of at most 365 days. The Server returns an enrollment code once:

- The code has 8 characters from `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`. Studio
  shows it as `ABCD-EFGH`. It is single use and expires after 10 minutes.
- The device opens `/kiosk/enroll` and sends the code to
  `POST /api/v1/kiosk/enroll`. That route has the rate limit of pairing code
  resolution.
- The Server stores the SHA-256 hash of the code and of the kiosk
  credential, never the values. It compares hashes in constant time.
- The credential is in the `tilecast_kiosk` cookie: `HttpOnly`,
  `SameSite=Strict`, and `Secure` when cookies are secure. The kiosk has its
  own CSRF token for unsafe requests.
- The kiosk cookie reaches only `GET /api/v1/kiosk/session`,
  `POST /api/v1/kiosk/sign-out`, and the `AccessKiosk` routes of its plugin
  with its capabilities. The Server never accepts a dashboard session there,
  and never reads the kiosk cookie on another route.
- A new code signs out the device that has the current credential.
  Revocation and expiry take effect on the next request. When the plugin is
  removed, its kiosks stop working.
- Audit events of a kiosk have the calling surface `kiosk`, the client ID
  `kiosk:<id>`, the kiosk name, and the account that created the kiosk.

The kiosk shell in Studio shows the page at `/kiosk`. It gives the page a
session with `kiosk` set and the kiosk's capabilities, and it sends the
page's requests below `/plugins/` to the kiosk routes. It asks for the kiosk
session each minute, and goes back to enrollment when the kiosk is no longer
enrolled.

## Public links

A plugin declares public link kinds in `links`, and declares the
`links.create@1` service. A QR code on a screen holds the address of a link.
The host counts each scan and sends the phone to the stored target.

```json
{
  "services": ["links.create@1", "links.stats@1"],
  "links": [
    {
      "id": "signup",
      "title": "Sign-up page",
      "origins": ["https://forms.example.org"],
      "counting": "total",
      "maxLifetimeDays": 30
    },
    {
      "id": "partner",
      "title": "Partner page",
      "operator": true,
      "counting": "screen",
      "maxLifetimeDays": 400
    }
  ]
}
```

- A kind declares fixed canonical `https` origins, or `"operator": true`. An
  operator kind can make links only to the origins that an Owner or
  Administrator approves on the generated Links page. Removing an approval
  deletes the current links to that origin.
- `counting` is `total` or `screen`. A `screen` link names one screen, and
  each screen has its own code.
- `maxLifetimeDays` is from 1 to 400. A link expires at the time that
  `links.create@1` receives, and at most this many days later.
- A plugin declares at most 8 kinds.

`links.create@1/create` takes a kind, an `https` target on an allowed
origin, an optional instance of the plugin, a screen for a `screen` kind,
and an optional expiry. It returns a 10-character Base62 code and the
address `<TILECAST_PUBLIC_URL>/api/v1/links/{code}`. The address is empty
when the installation has no public URL. The same kind, target, instance,
and screen return the same code while the link is current.
`links.create@1/delete` deletes a code. `links.stats@1/get` returns the
hourly scans of the plugin's links in a period of at most 400 days, as a bounded page.
Pass `nextCursor` back as `cursor` with the same filters until it is absent.
A link can span pages: its `total` is the sum of that page’s hours, not the
entire period. Studio also pages the links of each kind.

`GET /api/v1/links/{code}` takes no credential and runs no plugin code. The
host answers `303` to the stored target, with `Referrer-Policy: no-referrer`
and `Cache-Control: no-store`, and sets no cookie. An unknown, expired, or
deleted code, and a code of a removed plugin, receives a `404` page that
names only the installation. The host applies a limit of 60 requests a minute
for each client address and 600 for each code.

The host adds one scan for each client address, code, and 10 minutes. It
keeps the address in memory only, and it stores no address, user agent, or
referrer. A scan is not a view, and Studio does not show scans as viewers.
The maintenance pass deletes counters after 400 days, and deletes a link 400
days after it ended. Removal keeps the counters. Tilecast has no explicit
purge of one plugin's data yet.

## Not in this phase

Phase 1 does not add OAuth, feeds, `storage.kv@1`, timers, webhooks, events,
a delivery engine, notification
channels, content health providers, plugin capabilities, staff pages, kiosks,
participant sessions, moderation, public links, Player reports, audio cues,
serial or GPIO or printer services, stream connections, TCP, installed-package
parity for `plugin-runtime.state@1`, content write and media services for
plugins, or editor action slots. The shared content read service,
`content.read@2`, is part of the platform validation stage. A `data_source` field is not valid in a plugin manifest. Phase 2
adds host connections, `http.fetch@1`, OAuth 2.0 connections, `storage.kv@1`,
durable timers, feeds, and `instances.read@1`. Phase 2 does not add webhooks,
events, the delivery queue, `blob.fetch@1`, `storage.blob@1`, stream or socket
connections, the Player purge list, moderation, or installed-plugin parity
for these services; later phases add them. Phase 4 adds plugin capabilities,
staff pages, kiosks, public links, moderation, the purge list, `public`
webhooks, and personal data rights. Phase 5 adds `player.report@1`, `player.audio.cue@1`, and
`player.serial@1` on Edge. See
[Player reports, audio cues, and serial devices](plugin-player-reports.md).
Phase 5 adds no fast path for plugin values: the measurement in that
document shows that plugin-only revisions reach the screens in time.
