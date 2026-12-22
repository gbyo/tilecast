# Native screen management

This document specifies the Server contracts that native clients use to
manage screens and Display Groups: the Player command catalog, the Player
settings projection, and the scope guard of default-content assignment. It
also tells a contributor how to add a command or a setting without native
code, and it records the parity of the iOS and iPadOS app with Studio.

The Server owns every decision in these contracts. A native client renders
the metadata as data. It does not decide authorization, validation, or
scheduling.

## Feature token

The Server reports the `screenManagement` token in the `nativeFeatures` list
of `GET /api/v1/navigation`. The token means that the Server serves:

- `commandActions` on `GET /api/v1/operations/screens/{id}`.
- `GET /api/v1/operations/commands`.
- `GET /api/v1/operations/screens/{id}/settings` and
  `GET /api/v1/operations/groups/{id}/settings`.
- The `expectedScope` query parameter on the screen playlist-assignment
  routes.

A client must not remove a token that it reads. A Server without the token
gets the earlier quick `actions` list, and the client offers its own short
command list.

## Player command catalog

`apps/server/internal/playercommands/catalog.json` is the one list of Player
commands. `POST /api/v1/screens/{id}/commands` accepts only a type in the
catalog, and `playercommands.ValidatePayload` validates the payload against
the parameters of the entry. Display commands also go through
`displaycontrol.ValidateCommandPayload`. A test makes sure that the two
validators agree at every bound.

Each entry has these fields:

| Field        | Meaning                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`       | The command type that the Player receives.                                                                                                                                                                                |
| `group`      | One of the groups at the top of the file. Clients group menus by it.                                                                                                                                                      |
| `icon`       | A semantic icon token. The Go loader refuses a token that is not in `knownIcons`.                                                                                                                                         |
| `role`       | `normal`, `disruptive` (interrupts what the screen shows), or `destructive`.                                                                                                                                              |
| `confirm`    | `true` when a client must ask before it sends the command. The loader refuses a destructive command without `confirm`.                                                                                                    |
| `native`     | `true` when native clients may offer the command.                                                                                                                                                                         |
| `selection`  | `any` for one or more screens, `single` for one screen only.                                                                                                                                                              |
| `requires`   | Screen-state conditions, for example `display.volume` or `playback.enabled`.                                                                                                                                              |
| `parameters` | The payload fields: `name`, `type` (`integer`, `string`, `boolean`, or `enum`), bounds, `default`, `unit`, `pattern`, `maxLength`, `options`, `control`, and `optional`. `maxFrom` takes the maximum from a Server limit. |

Labels are not in the catalog file. Studio's locale files hold them below
`commandCatalog` in `apps/dashboard/src/locales/*/screens.json`.
`npm run player-commands:generate` writes
`apps/server/internal/playercommands/labels.gen.json`, which the Server
reads. Do not edit the generated file.

### Screen command actions

`commandActions` on a screen lists the catalog commands that the Player
platform supports and that are `native`. Each action has:

- `id`, `kind` (`command`), `commandType`, `group`, `groupTitle`, `title`,
  `description`, `icon`, `role`, and `selection`.
- `available` and, when it is not available, a `reason`. The reasons are the
  quick-action reasons and `not_in_safe_mode` and `synchronized_playback`.
- `confirmation`, with a localized `title` and `message`, when the client
  must ask first.
- `parameters`, with localized labels and option labels. A Server limit
  replaces a `maxFrom` maximum.
- `studioPath`, the Studio page that offers the same command.

The Server localizes text for the account's language preference, else for
`Accept-Language`. The responses send `Vary: Accept-Language`.

`GET /api/v1/operations/commands` lists every `native` catalog command
without screen state. A client uses it for commands on a selection of
screens. The bulk preview and apply routes still decide which screens accept
each command.

### Client rules

- A client renders an action only when it knows the `kind` and every
  parameter `type`. Otherwise the action opens `studioPath`.
- A client maps the icon token to its own symbol and uses a generic symbol
  for a token that it does not know.
- A client sends a command with parameters only after the person submits a
  form that the parameter bounds validate. The Server validates the payload
  again.
- A client sends each command once with a new idempotency key. A client must
  not retry a command that the Server may have accepted.
- A client must not send a request to a method or a destination that comes
  from the metadata. The metadata selects a command type and a payload only.

## Player settings projection

`GET /api/v1/operations/screens/{id}/settings` and
`GET /api/v1/operations/groups/{id}/settings` return the Player policy of one
target as sections of settings. The routes need `screens.read` and read
scope. An unknown or inaccessible group answers `404`.

The projection comes from the settings registry in
`apps/server/internal/settings/registry.go` and from Studio's
`policyGroups` in `apps/dashboard/src/settings/policyGroups.ts`. Each
setting has:

- `key`, `type`, `control`, `title`, `description`, bounds, `unit`, and
  `options`.
- `default`, `effective`, and `inherited`. A value has a `source`:
  `default`, `organization`, `group` with `sourceId` and `sourceName`, or
  `screen`.
- `overridden`: `true` when this target sets the value.
- `timing`: when a change applies, for example `restart` or `next_sync`.
- `applies`: `false` when the Player platform of the screen does not read
  the setting. `platforms` lists the platform families of a definition that
  is limited to some Players.

The response also has `revision`, `overrides`, and `dedicatedKeys`. A
dedicated key has its own Studio control, and the projection leaves it out.

The controls are `toggle`, `number`, `decimal`, `bytes`, `percent`,
`choice`, and `text`. A client opens Studio for a control that it does not
know.

To save, a client sends `PUT /api/v1/screens/{id}/policy` or
`PUT /api/v1/screen-groups/{id}/policy` with the `revision` that it read and
the whole `values` document, dedicated keys included. The Server answers
`409` when the revision is stale. The client then reads again. It does not
save again by itself.

`npm run player-settings:generate` writes
`apps/server/internal/settings/native_labels.gen.json` from Studio's locale
files. Do not edit the generated file.

## Default-content scope guard

A screen in a Display Group that owns its presentation does not have its own
default content. An assignment to that screen changes the group default on
every member. `GET /api/v1/screens/{id}/playlist-assignment` returns `scope`:

- `kind`: `screen` or `group`.
- `groupId`, `groupName`, and `memberCount` for a group scope.
- `fingerprint`: a value that changes when the reached screens change.

`PUT` and `DELETE` on the same route accept the query parameter
`expectedScope`, at most 64 characters. When it does not match the current
fingerprint, the Server changes nothing and answers `409` with the code
`assignment_scope_changed`. A longer value answers `400`. A client that
omits the parameter keeps the earlier behavior.

A native client reads the scope first. For a group scope it names the group
and the member count in a confirmation. After a `409` it reads the scope
again and asks again.

## Add a command

1. Add the entry to `catalog.json`. Use an existing group and icon token, or
   add a token to `knownIcons`.
2. Add the labels below `commandCatalog` in every Studio locale file.
3. Run `npm run player-commands:generate`.
4. Implement the command in Player Core and the platforms that support it.
   Add it to `devices.PlatformSupportsCommand`.
5. Run `go test ./internal/playercommands/ ./internal/displaycontrol/`.

Native clients show the command with no client change. A parameter type that
a client does not know makes the client open Studio for that command.

## Add a setting

1. Add the definition to the settings registry. Set `Platforms` when only
   some Players read it.
2. Add it to a group in `policyGroups.ts`, and add its labels to every
   Studio locale file.
3. Run `npm run player-settings:generate`.

Native clients show the setting with no client change.

## Plugin destinations

A plugin destination comes from the navigation catalog. The iOS app opens a
plugin destination in embedded Studio, because the app maps only the
destinations in `NativeDestinations.swift`. A plugin gets no native
credential and no API access through the native bridge.

## Fixtures

These tests show that metadata alone drives a native client:

| Fixture                                                                 | Test                                                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| A Boolean setting renders as a toggle.                                  | `ScreenManagementTests` and `TestOperationsPlayerSettingsProjection` |
| A bounded number keeps its bounds and unit.                             | `ScreenManagementTests` and `TestOperationsPlayerSettingsProjection` |
| A new command with a parameter is clamped, validated, and sent by type. | `ScreenManagementTests` (`display_set_color_temperature`)            |
| A plugin destination opens in Studio.                                   | `ServerNavigationTests` (`plugin:rooms:book`)                        |
| An unknown action kind or parameter type falls back.                    | `ScreenManagementTests`                                              |

## iOS and iPadOS parity

This table records the native state of each Studio screen-management area.
"Studio" means that the app opens the Studio page in its own stack.

| Area                                                                      | Native state                                                                                    |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Screen commands, including display controls with parameters               | Native, from the command catalog                                                                |
| Commands for a selection of screens                                       | Native for commands without parameters, from the catalog; with parameters, one screen at a time |
| Player settings of a screen or a Display Group                            | Native for the controls listed above; other controls open Studio                                |
| Default content, with the group scope confirmation                        | Native                                                                                          |
| Show Now and Watch Live                                                   | Studio presentations                                                                            |
| Overrides and Takeovers                                                   | Native end of Show Now and operator Takeovers                                                   |
| Incidents                                                                 | Native acknowledge                                                                              |
| Edit screen name, location, and map position                              | Studio                                                                                          |
| Upcoming schedule changes of a screen                                     | Read-only native list; schedules are edited in Studio                                           |
| Fleet list, grid, iPad table, status filters, search, sort, and selection | Native                                                                                          |
| Pair a screen                                                             | Studio presentation                                                                             |
| Fleet map and archive                                                     | Studio                                                                                          |
| Activity history and proof of play                                        | Studio                                                                                          |
| Player updates and AirPlay session commands                               | Studio (`native` is `false`)                                                                    |
