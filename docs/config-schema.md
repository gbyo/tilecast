# Configuration schema

`packages/config-schema` is the one field vocabulary for Widget definitions and
for Plugin Manifest API 3 plugins. It has a TypeScript half (`src/`) and a Go
half (`go/configschema`). The Go half is authoritative on the Server. The
TypeScript half applies the same shape rules in Studio, `pluginctl`, and
`widgetctl`.

`packages/settings-schema` is a different contract. It is the Player
configuration schema. It does not use this package.

## Profiles

One vocabulary has four profiles. A schema is valid for one profile.

| Profile   | Used by                                          | Controls and members                                                                        |
| --------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `widget`  | A Widget definition `configurationSchema`        | The shared controls                                                                         |
| `plugin`  | Plugin Manifest API 3 settings and instances     | The shared controls, `secret`, `connection`, and `playlist`, and the `personal` marker      |
| `event`   | The payload schema of a plugin event             | The scalar controls only                                                                    |
| `package` | The organization settings of a version 5 package | The scalar controls, `secret`, and `connection`. No content reference, group, or `personal` |

The scalar controls are `text`, `multiline_text`, `number`, `integer`,
`boolean`, `select`, `color`, `date`, `datetime`, `local_datetime`, `time`,
`timezone`, `currency_code`, `url`, `string_list`, and `weekdays`. The
`package` profile refuses content references because an installed guest
has no content authorization of its own. See
[Extension packages](packages.md#settings-and-connections).

The validator enforces the difference. A Widget schema that uses `secret`,
`connection`, `playlist`, or `personal` is invalid. The Widget editor does not need to
avoid sending them.

A plugin manifest does not accept `data_source` fields yet.

## Field

A field has a `key`, a `label`, and a `control`. These members are optional:
`labelKey`, `description`, `descriptionKey`, `required`, `default`, `minimum`,
`maximum`, `minLength`, `maxLength`, `options`, `mediaTypes`, `maximumItems`,
`itemFields`, `ui`, `personal`, and `connections`. The data source members
(`acceptedDataSourceKinds`, `requiredFields`, `dataSourceFieldTypes`,
`dataSourceKey`) belong to Widgets.

`preserveWhitespace` also belongs to Widgets, and only to a `text` control. The
normalizer then keeps the spaces around the value and counts them in the length.
Use it for a value that must stay exact, such as a network name or a password.

### Controls

`text`, `multiline_text`, `number`, `integer`, `boolean`, `select`, `color`,
`date`, `datetime`, `local_datetime`, `time`, `timezone`, `currency_code`, `url`,
`data_source`, `data_source_field`, `media_asset`, `repeating_group`,
`string_list`, `font`, and `weekdays`. The plugin profile adds `secret`,
`connection`, and `playlist`.

- `time` is `HH:MM` in 24-hour form.
- `weekdays` is a list of unique whole numbers from 0 (Sunday) through 6. The
  normalizer sorts it.
- `datetime` is stored as an RFC 3339 instant in UTC.
- `font` and `media_asset` hold an ID that the Server checks against the library.
- A schema has at most four `font` fields, and a repeating group holds none.
- A `secret` is top level, has no default, and holds at most 4096 bytes. The
  configuration document never holds its value. The secret store does.
- A `connection` is top level, has no default, and is never `personal`.
  `connections` lists 1 to 8
  connection declarations that the field accepts. The value is the ID of a
  connection record. The Server checks that the record belongs to the plugin
  and has an accepted declaration. A non-nil Go `References` that does not
  implement `ConnectionReferences` refuses every connection value. See
  [Plugin connections](plugin-connections.md#references).
- A `playlist` is top level and has no default. The value is the ID of a
  library playlist that is not deleted and not managed by the system. The
  Server checks it when the configuration is saved. A non-nil Go `References`
  that does not implement `PlaylistReferences` refuses every playlist value.
  The value is not a reference: the playlist library can still delete the
  playlist, and the plugin must handle a playlist that no longer exists.

### Authoring hints

The `ui` object steers Studio. These hints are shared by Widgets and plugins:
`section` (`data`, `content`, `appearance`, or `behavior`), `order`,
`visibleWhen`, `hidden`, `styleCard`, `slider`, `advanced`, `semanticRole`,
`legacyKeys`, `typeFallback`, (on a `data_source` control) `needs`, and (on a
`text` control) `datasetOf`. `inputUnit: "minutes"` shows an integer that is
stored in seconds as whole minutes. The stored value and the bounds stay in
seconds.

`authoringUiOf`, `visibleAuthoringFields`, and `groupAuthoringFields` moved here
from `@tilecast/widget-sdk`. The Widget SDK re-exports them under their former
names, so Widget code does not change.

### Personal data

`personal: { retentionDays }` marks a field that holds personal data. The
retention is from 1 to 3650 days. See
[Plugin Manifest API 3](plugin-api-v3.md#personal-data) for what the host
enforces.

## Value normalization

`Normalize` (Go) and `normalizeConfigValues` (TypeScript) check a configuration
document against a field list. They apply defaults, trim text (unless the field
sets `preserveWhitespace`), lowercase IDs,
write datetimes in UTC, sort weekdays, and refuse unknown keys. They refuse a
value for a `secret` field. A `connection` value must be a record ID.

The Go version takes a `References` value. The Server implements it to check
that a Data Source, a media asset, or a font exists. The TypeScript version
checks only what a browser can know.

## Shared fixtures

`packages/config-schema/testdata/schemas.json` and `values.json` run in both
halves. Add a case to a file to change a rule in both. A change to a rule in one
half without the other fails a test.

## Compatibility

Widget manifests do not change. `contentdefs.FieldDefinition` is an alias of
`configschema.Field`, so Widget code that names it keeps working. The Widget
value normalizer in `apps/server/internal/media` calls `configschema.Normalize`
and adds its own Data Source and media checks.
