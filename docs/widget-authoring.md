# Widget authoring

**Status:** current contract.

This document defines how Tilecast Studio authors Widgets. Studio has one
Widget editor. Every Widget type opens in it: new and saved Widgets, component
Widgets and web integrations, core and plugin-owned types. A Widget definition
describes what an author can configure and how the Widget renders. The
definition does not describe how Studio edits, saves, or navigates.

Related contracts:

- [Widgets V2](widgets-v2.md) defines the component runtime.
- [Widgets V2 catalog](widgets-v2-catalog.md) defines saved provider mappings.
- [Widgets and Layouts](widgets-and-layouts.md) defines content definitions and
  Data Source dependencies.
- [Plugin API](plugin-api.md) defines how plugins contribute Widget modules.

## Authoring flow

```text
Widget definition
  -> one Widget editor workspace (WidgetEditorWorkspace)
  -> declarative inspector (WidgetInspector)
  -> real component preview, or web integration preview
  -> explicit Save
  -> canonical thumbnail, captured after the save
```

The route `/widgets/new` shows the Widget Explorer. The routes
`/widgets/new/:provider` and `/widgets/:id` open the editor workspace. The route
component loads the saved Widget and the catalog, resolves the definition and
its authoring contract, checks permission, and renders the workspace. The route
component does not select an editor by provider.

## Authoring contract

A Widget definition is authorable when it satisfies one of these rules:

| Runtime  | Rule                                                                                                                                                                                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native` | The definition declares a `component`. The configuration schema is the inspector. An empty schema is valid; the inspector then shows that the Widget has no settings.                              |
| `web`    | The configuration schema contains the address field. The address field is `webIntegration.urlField`. A definition without `webIntegration` must set `legacyEditor` and must declare a `url` field. |

A disabled definition (`availability.enabled: false`) is not authorable. Studio
shows its availability reason.

Enforcement:

- The Server test `TestEveryCatalogWidgetSatisfiesTheAuthoringContract` checks
  every core definition, Widget module, and bundled plugin Widget with
  `contentdefs.AuthoringProblem`.
- Studio applies the same rules in `widgetAuthoring.ts`. The gallery hides a
  definition that fails them. A saved Widget of such a type opens an
  unsupported state: "Widget type unavailable". Studio never opens another
  editor.
- A native definition whose component is not part of the Studio build also
  opens the unsupported state.
- `architecture.test.ts` fails when a retired editor name returns, when a file
  other than the editor session calls `createWidget` or `updateWidget`, or when
  the editor compares a provider identifier.

This is a breaking authoring change. A native definition without a
component, or a web definition without its address field, can no longer be
edited in Studio. Saved Widgets of these types keep playing; Studio shows them
as unavailable until the definition is updated.

`legacyEditor` keeps its Server meaning: the Server validates and projects the
configuration with built-in code (`websiteWidgetProvider`,
`youtubeWidgetProvider`, and the legacy compilers). It has no Studio meaning.

## Configuration schema

The inspector renders each field from its `control`:

| `control`           | Inspector control                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `text`              | Input                                                                                    |
| `multiline_text`    | Textarea                                                                                 |
| `url`               | URL input                                                                                |
| `number`, `integer` | Number input. With `ui.slider`, a slider and a number input under one label.             |
| `boolean`           | Switch                                                                                   |
| `select`            | Select. With `ui.styleCard`, a radio group of visible choices.                           |
| `color`             | Color swatch and hexadecimal input. An optional color can be cleared to the theme color. |
| `date`              | Date picker                                                                              |
| `datetime`          | Date and time picker. The value is saved as an RFC 3339 instant.                         |
| `local_datetime`    | Date and time picker. The value is saved as a wall-clock time.                           |
| `timezone`          | Searchable list of IANA zones. An optional field offers the organization time zone.      |
| `currency_code`     | Three-letter input                                                                       |
| `data_source`       | Connected-source row, searchable source list, and **Connect new data**                   |
| `data_source_field` | Field mapping list with an **Auto** or **Custom** note                                   |
| `media_asset`       | Selected-asset row and the Media picker                                                  |
| `repeating_group`   | Accordion with one item for each row                                                     |
| `string_list`       | List of short text entries                                                               |
| `font`              | Organization font library choice with **Add fonts**, and the Widget's own face           |

The Server trims a `text` value. Set `preserveWhitespace: true` on a `text` field
to keep the spaces around the value. The Wi-Fi Widget uses it for the network
name and the password.

`string_list` stores an array of strings. It must declare `maximumItems` from 1
to 100. `maxLength` and `minLength` apply to each entry. The Server trims each
entry and removes empty entries. Website `allowedHosts` uses this control.

`font` stores a library family ID, or `""` for the Widget's own face. A schema
may declare at most four font fields, only at the top level, and each must
default to `""`. The Server records the families a Widget uses, so the font
library refuses to remove one that is still chosen. See `docs/fonts.md`.

### Authoring hints

A field may declare a `ui` object. The vocabulary is closed:

| Hint           | Effect                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `section`      | `data`, `content`, `appearance`, or `behavior`. A field without a section is `content`.                                                                        |
| `order`        | The order in the section. Fields without an order follow in manifest order.                                                                                    |
| `visibleWhen`  | One rule, or a list of rules that must all match, with `equals` or `notEquals`.                                                                                |
| `hidden`       | The Server keeps and validates the value. The inspector does not show the field.                                                                               |
| `styleCard`    | A `select` renders as a radio group of visible choices.                                                                                                        |
| `slider`       | A bounded `number` or `integer` renders a slider beside its input.                                                                                             |
| `advanced`     | The field shows in the section's **Advanced** group.                                                                                                           |
| `semanticRole` | The source field role that automatic mapping prefers.                                                                                                          |
| `datasetOf`    | On a `text` control that names a dataset: the key of the `data_source` control. See [Sources with several datasets](#sources-with-several-datasets).           |
| `legacyKeys`   | Source field keys that automatic mapping tries after the role. The role's own name is always tried last.                                                       |
| `typeFallback` | `false` stops automatic mapping from guessing the field by compatible type.                                                                                    |
| `needs`        | On a `data_source` control: the slots or field roles the source must provide. See [Choosing a Widget for a Data Source](#choosing-a-widget-for-a-data-source). |

The inspector shows the sections as **Data**, **Content**, **Style**, and
**Behavior**, in that order. The `appearance` section shows as **Style**. The
inspector shows only sections that contain a visible field. With one such
section, the inspector shows the fields under a heading. With two or more, the
inspector shows tabs.

A hidden field and a field with a failed `visibleWhen` rule keep their values in
the draft. Validation checks only the fields that the author can see.

### Localized authoring text

A field declares its words as English literals: `label`, `description`, and the
`label` of each select option. Each literal can have a translation key beside
it:

| Literal           | Key                  |
| ----------------- | -------------------- |
| `label`           | `labelKey`           |
| `description`     | `descriptionKey`     |
| `options[].label` | `options[].labelKey` |

A key names a string in the Studio `definitions` namespace, for example
`definitions:website.fields.url.label`. The key is optional. The literal is
always present and is the English source.

Studio resolves each string in one place, `definitionText`
(`apps/dashboard/src/content/definitionText.ts`). The rules are:

1. When the key is in the `definitions` namespace and has a non-empty
   translation in the active language, Studio shows the translation.
2. In all other cases Studio shows the literal. This includes a missing key, an
   unknown key, an empty translation, and a key in another namespace.

A missing translation never leaves a control without a label. The inspector,
the Data Source form, and every nested `repeating_group` item use the same
resolver. No Studio component compares a provider identifier to choose a label.

Tilecast definitions (Website, YouTube) declare keys for every string. English,
Spanish, and Russian files in `apps/dashboard/src/locales/<language>/definitions.json`
hold the translations. The English file repeats the literals. A test fails when
a key is missing from a language, or when the English text differs from the
literal in the catalog. The Server test
`TestWebIntegrationAuthoringTextIsKeyed` checks that these definitions declare a
key for each string.

A plugin or an external definition supplies literals only. A plugin does not
register keys in the Tilecast translation files and does not need to. A key from
a plugin that Studio cannot resolve falls back to the literal. A plugin that
wants a translated inspector ships a literal in its own language. Plugin Widget
text is not yet localized by Studio.

### Preview capabilities

A definition may declare `authoring.preview.time: true`. The rendered result of
such a Widget depends on the current instant. Studio then shows the preview-time
control. Studio also shows the control when a connected Data Source uses date
selection. `authoring` never changes validation, projection, or playback.

A definition may declare `authoring.preview.recommendedFrame` with an integer
`width` and `height` in pixels. Each side is from 32 to 3840. The frame is the
geometry that the Widget is designed for, for example `1920` by `200` for a
strip. It is an authoring hint. It never reaches the Player and never changes
validation, projection, or playback. The Server rejects a definition with an
invalid frame (`contentdefs.AuthoringProblem`), and the Widget manifest schema
rejects it as well.

Studio uses the recommended frame in three places:

- **Editor.** The preview opens at the frame. The frame selector lists it as
  **Recommended** unless it equals a named preset. The author can still choose
  any other frame. Choosing a frame never changes the draft.
- **Thumbnails.** The queue renders the Widget at the frame, then fits the
  render inside the canonical 960 × 540 thumbnail. The thumbnail keeps the
  aspect ratio of the frame and sits on a neutral stage. The saved image is
  always 960 × 540.
- **Layout placement.** A new placement of the Widget in a Layout starts with the
  aspect ratio of the frame. The placement keeps the area of the default
  placement (40% of the canvas in each direction). A shape that would be larger
  than 80% of the canvas on a side is reduced to 80% with the same aspect ratio.
  A `1920` by `160` strip on a `1920` by `1080` canvas starts at `1536` by
  `128`. Existing Layouts do not change. A Widget without a recommendation keeps
  the default placement. The editor does not resize a placement after it is
  created.

A Widget without a recommendation previews at 960 × 540 (Landscape). The Ticker
Widget declares a `1920` by `200` strip, which is the geometry its component is
designed for. Alert Banner declares a `1920` by `160` strip. Studio compares no
provider identifier to apply any of this.

The current definitions that declare `authoring.preview.time` are `clock`,
`countdown`, `agenda`, `status`, `date`, `world_clock`, `schedule-board`,
`now-and-next`, and `school-status-banner`.

## Data Sources

A `data_source` field lists only compatible Data Sources. A source is
compatible when its output kind is in `acceptedDataSourceKinds` and its output
fields satisfy `requiredFields`. **Connect new data** opens the Data Source
creation flow in a side panel. The draft stays open. Studio selects the new
source when the flow finishes.

### Choosing a Widget for a Data Source

The Widget Explorer lists the Widgets that can show a saved Data Source in its
**By Data Source** view. The view reads only the definitions. It names no
provider. A Widget fits a source when these conditions are true:

1. A `data_source` control of the Widget accepts the output kind of the source
   (`acceptedDataSourceKinds`, `requiredFields`).
2. Each slot named in the control's `ui.needs` can be filled from the fields of
   the source. A slot is a `data_source_field` control that reads the source. A
   name in `ui.needs` is a slot key. When no slot has that key, it is a field
   key or a semantic role of the source. The comparison of field keys ignores
   case, spaces, and punctuation. `|` separates names that serve equally well,
   for example `"headsign|destination"`. Without `ui.needs`, the first slot is
   the one needed.
3. Each required slot can be filled from the fields of the source, by role,
   `legacyKeys`, or compatible type.

`ui.needs` is a non-empty list of strings. It is valid only on a
`data_source` control. Use it when the Widget has no value without those
fields, for example `["titleField", "startField"]` for an agenda. A control
without `ui.needs` is a Widget for any source of an accepted kind.

The Explorer sorts the Widgets that fit by how many slots the source names by
role or key. It never reads the source to do this. It reads the saved
fields of the source only.

An author who chooses a Widget there opens `/widgets/new/:provider?dataSource=<id>`.
The editor connects the source and maps the fields as the inspector does when
the author connects the source. When a `visibleWhen` rule with `equals` hides
the `data_source` control, the editor also sets the field that the rule names to
that value. The draft is the saved baseline, so the editor
does not report unsaved changes. Nothing is created until the author saves.

The author can also turn on **Preview with this data**. The Explorer then
renders each fitting bundled Widget with the saved source in the editor
preview. The Explorer does not render a Widget from a package. It also keeps
the sample image for a Widget with a required slot that the source does not
fill.

### Sources with several datasets

A Data Source can store several named datasets. A form stores one for each
view and one for the results of each choice question. A Widget reads one
dataset. When its configuration names none, or names one that the source does
not have, the Player reads the first records dataset.

A Widget that lets the author choose has a `text` control for the dataset ID.
Set `ui.datasetOf` on that control to the key of the `data_source` control.
Studio then does these steps:

1. The control shows the datasets of the connected source by `label`. It stays
   a text input for a source that has no stored data.
2. The mapping controls offer the fields of the selected dataset. They do not
   offer a field that only another dataset has.
3. When the author connects a source that labels its datasets, the control
   takes the ID of the first records dataset.
4. When the author selects another dataset, the automatic mapping runs again.

`ui.datasetOf` is valid only on a `text` control at the root of the
configuration.

### Semantic field roles

A Data Source output field may declare a semantic `role`. Roles let a
domain-aware Widget map concepts without depending on provider IDs or source
column names. A role is a lowercase identifier of at most 40 characters. It
starts with a letter and contains only letters, digits, and underscores.

Shared vocabulary:

- Feed/news: `headline`, `summary`, `published_at`, `source_name`,
  `author`, `link`, `image`.
- Menu: `title`, `description`, `price`, `category`,
  `availability_start`, `availability_end`.
- Agenda: `title`, `start`, `end`, `location`, `description`,
  `category`.
- Status: `status`, `message`, `severity`, `updated_at`,
  `effective_at`, `expires_at`.
- Totals: `label` (the text that names a value), `value` (the number to plot).

Add a shared role only when a shipped domain Widget consumes the concept.
Generic List, Table, and Cards Widgets use ordinary type-compatible field
selection and do not require a semantic role for every column.

Automatic mapping runs when the author connects a different source during the
editing session. For each `data_source_field` that reads the source:

1. A current value that the new source still has stays.
2. An empty or stale value receives the suggestion. The suggestion comes from
   the declared role, then `legacyKeys`, then a field named after the role, then
   a compatible type. A field with
   `typeFallback: false` skips the compatible-type step and stays empty.
3. A stale value without a suggestion is cleared.
4. An empty `repeating_group` gets one item when a source field declares the
   role of a slot in the group. A compatible type alone adds no item.

Studio maps each slot independently, so two slots can select the same source
field. The author may override every automatic mapping.
Studio never switches on a provider ID to choose a field mapping.

Studio does not map fields when it opens a saved Widget. Opening a Widget never
changes it. The mapping control shows **Auto** when the current value is the
suggestion and **Custom** when the author chose another field.

## Editor session

`useWidgetEditorSession` is the only owner of these items:

- the saved baseline and the working draft (name, description, configuration);
- the changed state, derived from a stable comparison of draft and baseline;
- validation and the focus on the first problem;
- the save request, the create and update distinction, and query updates;
- Ctrl+S and Command+S;
- the unsaved-changes warning;
- the return route after close, create, and delete.

Preview frame, zoom, fullscreen, and preview time are preview state. They never
change the draft.

A saved Widget opens with its configuration upgraded to the current schema (see
the catalog contract). Studio keeps only the keys the schema declares for a
non-component definition. Studio fills each missing field from its declared
default, as the Server does.

### Save

Save is explicit. Studio does not save automatically. Save is available when the
draft changed, the author can manage content, and no save is running. A new
Widget can be saved before it is edited.

When validation finds a problem, Studio does not send the request. Studio shows
each problem next to its field, opens the section that contains the first
problem, and moves focus to that field. A name problem opens **Widget details**.

The preview state never blocks a save. A save succeeds when the Server accepts
the configuration.

After a successful save, the Server's normalized Widget becomes the baseline. A
change made while the request was running stays in the draft. A failed save
keeps the draft and shows the error with **Retry**.

### Name and description

The name and description are in **Widget details**. The header shows the draft
name in the last breadcrumb through `useEditorHeaderTitle`. **Apply** changes the
draft only. The Server receives the details with the next save.

### Return protocol

The editor accepts `returnTo` only when `inAppPath` accepts it.

- **Back** goes to `returnTo`, or to `/widgets`.
- After a Widget is created without `returnTo`, the route becomes
  `/widgets/<id>` with a replace navigation.
- After a Widget is created with `returnTo`, the route becomes
  `/widgets/<id>?returnTo=<path>&created=1`. **Back** then goes to
  `<path>?newWidget=<id>`.
- An edited Widget never reports `newWidget`.

The unsaved-changes warning covers **Back**, links, browser navigation, and
native host navigation. It does not show when nothing changed. Save, create,
and delete navigate without the warning.

## Preview

A component Widget renders through `WidgetPreviewHost` and `WidgetMount`. This
is the same element that Layout zones, thumbnails, and the Player Runtime
mount. Edits compile locally with the component `configTemplate`. A
configuration that does not compile keeps the last good render beside the
problem.

Studio and Storybook do not apply the Player Runtime CSP. On a Player the CSP
is `style-src 'self'`, so a `style` attribute in a Widget template has no
effect. Set dynamic values with `style=${cssProps({ ... })}` from
`@tilecast/widget-kit`. Do not use Lit's `styleMap`: its first render writes
the attribute. `widgetctl check` refuses other `style` bindings. The
`widget-catalog` conformance fixture shows each `default` fixture under the
CSP on every Player engine. See
[Styling, theming and CSP](widgets-v2.md#9-styling-theming-and-csp).

A web integration previews through the Server presentation compiler and a
sandboxed frame. The frame is the same one that Studio uses for Playlist
previews. A provider may supply a small preview adapter that answers what the
compiler needs for a draft. The YouTube adapter derives the video or playlist
identifier from the edited address. A viewer cannot compile previews; Studio
shows the saved thumbnail when one exists, or an explanation.

The preview is silent when it is healthy. It shows a short status with an icon
for loading, waiting for data, empty, error, or unavailable.

Diagnostics are a narrow capability. Website Widgets show the Player load
reports. App recipes show the health of their managed Data Source. Studio opens
diagnostics from the actions menu.

## Thumbnails

The editor does not capture a thumbnail before a save. The save comes first.
After the Server accepts a save of a component Widget, the editor queues the
saved Widget in `WidgetSnapshotQueue`. The queue is mounted once in the Studio
shell, so a route change does not cancel a capture. The queue renders the saved
Widget at its recommended frame, or at the canonical 960 × 540 frame when the
definition declares none. It waits for the organization regional settings,
captures the render, fits it inside 960 × 540, and uploads it.

The queue follows these rules:

- A job has one deadline of 30 seconds. The deadline covers rendering, capture,
  and upload. When it ends, the queue reports the failure and starts the next
  job.
- A newer save of the same Widget replaces an older job that waits in the queue.
  The replaced job is dropped. It is not a failure.
- When a newer save replaces a job that is running, the queue aborts the
  upload of the older job. A stale thumbnail cannot overwrite a newer one.
- A failure of the capture or the upload never changes the saved Widget.

When a capture or upload fails, Studio keeps the save and shows the warning
"Preview thumbnail could not be updated." The Widgets library backfill tries
again later. Web integrations show cross-origin frames, so Studio does not
capture them.

## Gallery previews

The Widget Explorer shows an image of each Widget. A static image is the only
thing shown for browsing: Studio mounts no Widget and reads no Data Source until
the author asks for a preview with their own data.

A bundled Widget module owns its images:

- `fixtures/gallery.json` is the fixture that is photographed. It uses the
  fixture format of the other Widget fixtures, expects `ready`, and uses
  fictional sample data. It must not set `context.theme`: every Player draws the
  Tilecast theme, so a theme in the fixture would photograph a look that no
  configuration reaches. An optional `frame` replaces the recommended frame for
  the photograph.
- `gallery/preview.webp` has a longer side of 960 pixels, and
  `gallery/preview-small.webp` has a longer side of 480 pixels. The shape is the
  frame of the fixture, which is `authoring.preview.recommendedFrame` unless the
  fixture sets one, or 960 × 540. Each file is at most 96 KiB.

Run `npm run widgets:gallery` to write the images. The command renders each
gallery fixture in the Linux Chromium container of `npm run widgets:visual`, so
the result does not depend on the machine of the author. `npm run widgets:visual`
compares the images with the fixtures in CI. `npm run widgets:check` fails for a
missing fixture, a missing image, an image with the wrong size, an image over
the limit, or a theme in the fixture. A deprecated Widget needs no images.
`npm run widgets:new` scaffolds the fixture.

Studio uses the manifest, the frame, and the images of the module. It does not
use a `thumbnail` name: Studio ignores the `thumbnail` key of a definition, and
the Server still accepts the key in a published package.

A Widget from an installed package supplies the same image at the fixed path
`gallery/preview.webp` in its contribution directory. The package manifest does
not name it. See [Packages](packages.md#widget-gallery-images).

## Website and YouTube

Website and YouTube describe their settings in their definitions like every
other Widget. The Server still validates them with `websiteWidgetProvider` and
`youtubeWidgetProvider`. Their saved configurations, manifest projection, and
Player behavior do not change.

| Provider  | Settings                                                                                                                                                                                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `website` | `url`, `backgroundColor`, `zoomPercent`, `scrollX`, `scrollY`, `reloadPolicy`, `refreshIntervalSeconds`, `failureBehavior`, `fallbackImageAssetId`, `loadTimeoutSeconds`, `allowedHosts`, `javascriptEnabled`, `domStorageEnabled`, `cookiePolicy`, `customUserAgent` |
| `youtube` | `url`, `startSeconds`, `endSeconds`, `captions`, `captionLanguage`, `muted`, `volume`, `loop`, `controls`, `playlistPlaybackMode`, `fixedDurationSeconds`, `failureBehavior`, `fallbackImageAssetId`                                                                  |

The definitions declare a translation key for every label, description, and
select option. The inspector shows them in English, Spanish, and Russian through
the same resolver as every other definition (see Localized authoring text).

Studio does not send Server-derived values (`displayUrl`, `kind`, `videoId`,
`playlistId`) back as author input. A cleared optional media field is omitted,
not sent as an empty string.

## Plugin Widgets

A plugin Widget is a Widget module below `plugins/<name>/widgets/`. Its manifest
must declare a component, so it satisfies the authoring contract. Studio
discovers its component from the bundled plugin directory. The gallery shows the
owning plugin, and disables the type when the plugin is not installed. A plugin
uses the same controls and hints as a core Widget. A plugin cannot add an
editor, a save action, or a navigation rule.

An installed package contributes Widgets to the same gallery. The gallery shows
the name of the package. The page of the package lists its Widgets with a
**Create Widget** action that opens the editor. No Widget, playlist, or Layout
exists until an operator creates it.

When the package publishes exactly one Data Source that the new Widget accepts,
the editor connects that source. A `dataSource` parameter in the URL replaces
this choice. With two or more sources, the author selects one. The editor shows
that the records are shared and that the other settings apply to one Widget.

### Direct use

Every Widget in the library has two actions:

- **Show now** starts a [Quick Present](quick-present.md) session with the Widget
  and creates no playlist.
- **Assign to screen** assigns a published playlist that contains the Widget to a
  screen or a Display Group. Without one, it creates a visible one-item playlist
  with a name that the operator can edit, publishes it or submits it for review,
  and then assigns it.

**Assign to screen** shows the content that it replaces. When a step fails,
Studio keeps the playlist and continues from that step. It does not create a
second playlist. A screen in a Display Group plays with its group, so Studio
lists the group and not the screen.
