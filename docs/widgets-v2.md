# Widgets V2

Date selection conformance fixtures are in
`packages/manifest-schema/date-selection-fixtures.json`. The Server preview
and Runtime component projection test the same expected record IDs.
`last_known_good` selects the latest cached date before the requested day.
It does not require a previous mount. The default empty policy does not
select past records.

**Status:** current binding contract. Changes to the versioned contracts in
§3–§8 require compatible schema or capability evolution, not a second host
implementation.

**Packages:** `@tilecast/widget-sdk` (`packages/widget-sdk`), `@tilecast/widget-kit` (`packages/widget-kit`), and one module for each Widget below `widgets/`.

A Widgets V2 Widget is a first-class presentation component. One Web
Component, normally a Lit 3 element, is the only renderer of that Widget. The
same element runs in Tilecast Studio preview and inside the shared Player
Runtime hosted by Electron/Chromium, Tilecast Edge (WPE WebKit), Android's
trusted local WebView, Windows WebView2, and other qualified Runtime hosts.

If Weather looks wrong, there is one Weather renderer to fix.

### Shared renderer terminology

**Shared Widget renderer** means the Widget runtime module (the real Web Component) plus `WidgetMount` from `@tilecast/widget-sdk`. Studio, Storybook/fixtures, and the Player Runtime all use that boundary.

**Shared Player Runtime** means the complete trusted playback document and engine in `@tilecast/player-runtime`: presentation lifecycle, occurrence staging, transitions, evidence, host capabilities and bridges, synchronized playback, remote-web surfaces, and playback failure policy. Electron, Edge/WPE, and Android host that runtime.

Studio does not instantiate the complete Player Runtime for ordinary Widget authoring previews. It supplies preview-specific `WidgetContext`, `WidgetResources`, locally edited configuration, and intrinsic preview geometry directly to `WidgetMount`.

The architectural invariant is: **one Widget component renders fullscreen, Layout zones, Studio, and Storybook.**

### Version terms

These numbers change independently. A Player or package that supports one
does not support another by implication.

| Term                          | Where it lives                                   | Current                                                                                    |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Widgets V2                    | The first-class component model in this document | One Web Component per Widget                                                               |
| Component presentation schema | `presentation.schemaVersion` of a component      | 2 (components) and 3 (declared `empty` policy), from `widgetctl`                           |
| Player manifest version       | `schemaVersion` of the Player manifest           | v16 adds components, v17 schema 3, v18 package bundles, v19 frames, v20 Plugin frames, v21 |
| Widget manifest API           | `apiVersion` of `tilecast.widget.json`           | 1                                                                                          |
| Plugin Manifest API           | `apiVersion` of `tilecast.plugin.json`           | 3 ([Plugin Manifest API 3](plugin-api-v3.md)); 2 is still read                             |
| External Widget execution ABI | `widget.external-runtime` capability             | 2 (sandboxed frames); each host has its own qualification gate                             |
| External Plugin execution ABI | `plugin.external-runtime` capability             | 1; see [external Player plugins](external-player-plugins.md)                               |

A Player that reports component schema 3 renders the empty policy of
built-in and bundled-plugin Widgets. Executing a third-party package
Widget needs `widget.external-runtime@2` as well; Android reports schema 3
without it (see [§12](#12-android)).

## 1. Compatibility baseline

- Component presentations use schema 2 or 3. Schema 3 carries the required
  empty policy.
- Manifest v16 introduced component presentations. Manifest v17 added the
  empty policy. Manifest v18 adds verified package metadata for external
  Widget bundles. Manifest v19 adds verified sandbox frame claims for
  external Widget execution.
- A Player receives a component only when its reported presentation schema and
  capability satisfy the requirement. The Server otherwise compiles the
  compatible native or web presentation where one exists.
- Core and bundled-plugin Widgets advertise one capability per component type.
  External package Widgets use the separate `widget.external-runtime`
  capability and never extend the release-owned component capability list.
- Studio mounts trusted Widgets through `WidgetMount`; package Widgets use the
  sandboxed preview boundary. Player Runtime owns playback lifecycle and
  evidence.
- Generated capability bindings keep Edge, Android, Windows, and other native
  hosts aligned with the same Widget manifests.

## 2. Ownership

### Calendar

`tilecast.calendar-grid` reads a records dataset with a title and a start.
End and location fields are optional. `view` is `month`, `weeks`, `week`, or
`day`. Without a Data Source, the component shows a calendar with no events.

The component measures its box and selects one of four layouts: day cells, a
compact month with a list, an hour axis, or one row of days. A date-only end
includes that day. An event from local midnight to local midnight is an all-day
event. The hour axis extends when an event is outside `firstHour` and
`lastHour`.

The Calendar Data Source keeps events from one day ago through 90 days ahead.
Thus, earlier days of a month have no events from an iCalendar feed.

### Celebrations

`tilecast.celebrations` reads a name and a date. The occasion and note fields
are optional. The component matches the occasion text to a birthday, a work
anniversary, or a new person. A row without an occasion is a birthday.

Birthdays and anniversaries repeat each year in the screen time zone. In a year
without February 29, the component uses February 28. A new person shows for
seven days from the start date. The component never shows an age. When nobody is
in range, it reports `nobody_in_range`, and a playlist can skip it.

The `celebrations` Data Source keeps the list in Studio. It holds a maximum of
100 rows.

### Daily Quote

`tilecast.daily-quote` shows one entry. The local date, or the local hour,
selects it, so all screens in a time zone show the same entry. The built-in
quotes and facts are in English and are part of the component. Quotes come from
works whose authors died more than 70 years ago. Check each new quote in its
source work.

### Wi-Fi

`tilecast.wifi` draws a `WIFI:` QR code and shows the network name. The code
contains the password when `showPassword` is off. The manifest that a Player
receives also contains it. Network names have a maximum of 32 characters and
passwords have a maximum of 63.

### Word Clock

`tilecast.word-clock` has English, Spanish, and French letter grids. The
sentence changes every five minutes. The tests light each minute of the day in
each grid. A wide strip shows the sentence without a grid.

### Departures

`tilecast.departures` reads the records dataset of a Transit Data Source, or a
timetable that has a destination and a departure time. The component calculates
the minutes from its own clock. Thus, a Player without a connection continues
to count down to the last departure that it has. A delay or a cancellation
always has words, not only a color. `minimumMinutes` removes departures that
leave too soon for a person to reach them. Route badges use the colors that the
GTFS feed supplies. When no departure remains, a playlist can skip the Widget.

### Opening Hours

`tilecast.opening-hours` reads rows with a day, an opening time, a closing time,
and an optional date. The day is text, such as `Monday`, `Weekdays`, or
`Mon-Fri`. A row with a date replaces the usual hours of that date. A day can
have more than one row. A closing time before the opening time is on the next
day. The component shows open or closed in the screen time zone. The
`opening-hours` Data Source keeps the rows in Studio. That Data Source uses the
date of a row only when its day is `date`.

### Directory

`tilecast.directory` lists names with a role, a room, and a contact. The group
field collects rows below a heading. The component uses the largest type that
the list permits. When a list does not fit, the pages change each
`pageSeconds`, calculated from the Widget clock. Thus, screens that show the
same Widget show the same page.

### Pictures in News and Celebrations

News reads a picture from `imageField` when `displayStyle` is `pictures`.
Celebrations reads a photo from `photoField`. Each field must have the `asset`
type. A manifest grants a maximum of 16 pictures to one component. When a
record has no picture, or the picture does not load, News shows the text only
and Celebrations shows the occasion icon.

A feed gets the `picture` field when its `downloadImages` option is on. See
[Structured Sources](structured-sources.md#feed-pictures).

### Hourly weather

Weather reads hours from a second dataset with the ID `hourly` and the kind
`time_series`. The Weather Data Source supplies 36 hours. The records dataset
does not change, so a List or a Table on the same source gets no more rows.
`hourlyCount` selects 0 through 12 hours. The default is 0. A manifest v12
Player gets only the records.

The records also have the chance of precipitation and the times of sunrise and
sunset. MET Norway supplies the chance of precipitation only for the Nordic
area. For other places, the component shows the expected amount. The Server
calculates the times of sunrise and sunset from the coordinates.

### Event Scroller

Event Scroller uses one component, `tilecast.event-scroller`, for fullscreen,
Layout zones, and Studio preview. Its normal view shows single-line rows with
date, title, and time columns. The optional heading stays fixed.
The generic inspector supplies all controls. Its recommended frame is
1920 × 1080. The preview is time-sensitive.

The Widget reads any prepared records dataset. It requires a nonblank text
title and a typed date or datetime start. Optional end, location, and category
fields use semantic roles or known keys. Automatic mapping does not guess
optional text fields by type. The Widget never fetches data.

The component keeps all usable records. At display time it removes ended
events, sorts starts in chronological order, then applies `maximumItems`.
Equal starts keep source order. This order lets later events fill the cap when
earlier events expire. Agenda retains its existing cap-before-filter behavior.

Datetime ends are exclusive instants. Without an end, the event stays through
its start day in the screen time zone. A date-only start names a calendar day;
it sorts at the first instant of that local day. A date-only end includes its
named local day. Calendar Data Sources already supply exclusive datetime ends.
Date-only starts show no clock time. Dates use the screen locale. Datetime
labels use the screen time zone and hour cycle. No format string is authorable.

`ClockController` uses the corrected Widget clock. It wakes at datetime ends
or at a minute boundary. Local-day changes remove open-ended events even with
cached offline records. No expiry causes a fetch. An empty component reports
`no_records`. Its `skip-eligible` policy follows the fullscreen and Layout rules
in §6. Its compatibility fallback is `none`.

`flow` accepts `auto`, `vertical`, or `horizontal`. Auto selects the horizontal
rail when the container aspect ratio exceeds 4 and its height is at most
360 pixels. Other containers use vertical rows. Forced flow stays on its
selected axis. Container queries remove location below 1100 pixels, category
below 700 pixels, and date below 300 pixels. Long titles truncate on one line.

Scrolling uses exactly two identical logical groups. CSS gives each group a
minimum size equal to the viewport on the movement axis. Grid rows distribute
spare vertical space for short lists. Flex distributes spare horizontal space.
This is the default `rowLayout: fill`. With `rowLayout: natural`, rows keep
their intrinsic height and start at the top or left of the group. The group
retains its viewport minimum. A short natural list can leave space after its
last row; this is an explicit author choice.
The track transforms by 50 percent of its own size with linear keyframes.
The second group is hidden from accessibility. No layout measurement or
JavaScript animation loop controls motion.

The Style controls apply integer percentages to container-relative values.
`textScale` accepts 50 through 300 for event text. `headingScale` accepts
50 through 200 for the heading. `rowSpacing`, `contentPadding`, and
`headingSpacing` accept 0 through 200. Each defaults to 100. Row spacing scales
vertical row padding and the density minimum in fill mode. Natural mode removes
that minimum and extra row stretch. Outer padding scales the board gutter.
Heading spacing scales its lower padding and margin. Zero removes that space.
The heading and event size controls are independent. Large text still uses
single-line truncation. Bounded CSSOM properties apply these values under CSP.
Configurations without these controls retain the default appearance.

`scrollSpeed` accepts 1 through 10. The duration in seconds is
`max(6, visibleEventCount) × (14 - scrollSpeed)`, bounded by the 100-event cap.
The default speed is 3. Each event gets the same reading pace above six events;
short lists get at least one calm viewport traversal. Separate vertical and
horizontal direction controls have defaults `up` and `left`.

With reduced motion or scrolling disabled, the component renders one static
list from the start. CSS also disables transforms and hides the second group
when `prefers-reduced-motion` applies. Static lists clip to the viewport.

A **Data Source** owns acquisition, parsing, sanitization, refresh, caching, typed Data Documents, attribution, date-selection policy and diagnostics.

Data Document v1 has a `schemaVersion` and a list of datasets. Each dataset has an ID, a kind and a required `cache` object. The cache object has `usingCachedData` and `unavailable` flags. It can also have `cachedAt`, `staleAt`, `lastModified` and `upstreamExpiry` values. A dataset can also carry attribution, a time zone, units and date-selection rules. The document has no cache object at its root. The SDK types follow the manifest v16 schema. `upstreamExpiry` is a hard limit: the Runtime removes the records of a dataset at that time, also when the Player has no connection. Only a feed of an installed package has it. See [Offline expiry](plugin-feeds.md#offline-expiry). When the cache of a typed Data Source expires, the Server removes the expired values but keeps the dataset IDs, kinds and fields. If the last refresh failed, it sets `unavailable` to true on each of these datasets, also when no refresh has succeeded yet.

Before the Player gives a Data Document to a component Widget, it applies each dataset's date-selection rules with the corrected Player clock, the policy time zone and the organization's first day of the week. Compatibility Widgets use the same selection function. A local date change updates the selected rows while the Player is offline.

A **Widget** owns visual meaning, field selection, semantic display choices, the visual variant, formatting, the empty presentation and time-aware presentation logic.

The **Player Runtime** owns mounting, lifecycle, playback evidence, Layout-zone evidence, transitions and the host contract.

A Widget must not:

- fetch data, open sockets, or address a URL that is not a verified media resource from its resources;
- read browser storage, cookies or IndexedDB;
- receive a credential, the host object (`tilecastRuntimeHost`) or a host name;
- keep time with anything other than `context.clock`;
- report evidence, Activity, health, proof of play or Layout-zone state;
- use `innerHTML`, `unsafeHTML`, `unsafeCSS` with input, `eval` or dynamic script.

## 3. Repository layout

```text
packages/widget-sdk/          @tilecast/widget-sdk: contract, manifest schema, mount, testing
  src/definition.ts           defineWidget(), WidgetDefinition
  src/context.ts              WidgetContext, WidgetClock, WidgetTheme
  src/resources.ts            WidgetResources, WidgetResolution
  src/events.ts               lifecycle events
  src/manifest.ts             tilecast.widget.json schema (zod)
  src/discovery.ts            pairs manifests with runtime modules, with diagnostics
  src/mount.ts                WidgetMount: the one mount used by every host
  src/testing.ts              manual clock, fixture resources, mount helpers
  src/fixtures.ts             renders a fixture exactly as a host does
  src/stories.ts              Storybook stories built on src/fixtures.ts
  test/widgets/               the catalog suite that npm run widgets:check runs
  tools/widgetctl/            npm run widgets:check | widgets:generate | widgets:new
packages/widget-kit/          @tilecast/widget-kit: signage visual system (Lit 3)
widgets/                      one directory for each V2 Widget; also a Go module that embeds the manifests
  catalog.go                  go:embed */tilecast.widget.json
  clock/
    tilecast.widget.json      catalog, authoring, component and compatibility metadata
    runtime/index.ts          default-exports defineWidget(...)
    runtime/clock.ts          the element
    runtime/clock.test.ts
    runtime/clock.stories.ts
    fixtures/*.json
  visual/                     Playwright visual regression over every story
  .storybook/                 local Storybook (Web Components + Vite)
```

`tilecast.widget.json` is the single catalog source for a V2 Widget. The Server reads it through the `widgets` Go module. The Player Runtime and Studio discover it with `import.meta.glob`. No second registry lists V2 Widgets.

The top-level `configVersion` field identifies the saved Widget configuration schema. It is separate from the definition `version` and `component.version`. The Server stores it when it creates or updates a Widget. If a legacy definition omits `configVersion`, the Server stores version 1.

## 4. The Widget definition

```ts
export interface WidgetDefinition<Config, Data> {
  /** Qualified component type, for example "tilecast.clock". */
  readonly type: string;
  /** Component version. A change that old inputs cannot satisfy increments it. */
  readonly version: number;
  /** Custom element tag, `tc-widget-<name>` for Tilecast Widgets. */
  readonly tagName: string;
  /**
   * Validate untrusted configuration. Never throws. `version` is the
   * component version the Server compiled for; a definition at version N
   * accepts every version from 1 to N.
   */
  parseConfig(value: unknown, version: number): ConfigResult<Config>;
  /** Read prepared resources only. Pure and synchronous. */
  resolveData(
    config: Config,
    resources: WidgetResources,
  ): WidgetResolution<Data>;
  /** The element class. The mount defines it under `tagName`. */
  readonly element: WidgetElementConstructor<Config, Data>;
}

type ConfigResult<Config> =
  { ok: true; config: Config } | { ok: false; problem: string };

type WidgetResolution<Data> =
  | { state: "ready"; data: Data }
  | { state: "empty"; reason: string }
  | { state: "error"; code: string };
```

`defineWidget()` copies and freezes the definition. It does not throw and does not register anything globally, because a throw while the runtime bundle loads would stop the display. Discovery validates each definition with `definitionProblem()` and leaves out a Widget that fails, with a diagnostic; the host tests fail on any diagnostic.

A component can declare what a visitor can do in it. The declaration is `component.interaction` in `tilecast.widget.json`:

```json
"interaction": {
  "input": ["select", "scroll"],
  "events": [
    { "name": "select", "label": "A row is selected", "recordSource": "dataSourceId" }
  ]
}
```

`input` lists `select`, `scroll`, or `text`. Each event has a name and the label that Studio shows. `recordSource` names one of `dataSourceFields` when the event selects a record of that Data Source. The event can then open a details page. A component without the declaration is display-only. The declaration does not change the component version. See [ADR: Interactive presentations](adr/interactive-presentations.md).

The element receives four typed properties: `config`, `data` (null unless the resolution is ready), `empty` (the empty reason, or null) and `context`. The mount assigns them as object properties, never as attributes.

### 4.1 Visitor input

The host owns each pointer and key event. It sends the Widget these messages through the optional element method `receiveInput(input)`: `press`, `release`, `tap`, `scroll`, `focus`, `activate`, and `text`. Points and distances are CSS pixels in the box of the Widget. `WidgetInput` in `packages/widget-sdk/src/input.ts` is the type.

`TilecastWidgetElement` from `@tilecast/widget-kit` handles the messages. A Widget only marks its content:

- `data-tc-item="<record id>"` on each item that a visitor can select.
- `data-tc-scroller` on the one element that scrolls.
- `data-tc-cover` on each element that stays over the items while they scroll, for example a sticky header. A tap on it does not select the item behind it.
- `data-tc-rows` on that element when its items are full-width rows. The selected look then gets space around the text.
- `data-tc-control` on a control of the Widget, for example a filter. It receives a click.

The host element has `data-interactive` when a visitor can use the Widget, and `data-selectable` when `select` does something. Use these attributes in CSS for the interactive appearance: items keep a readable size, and the content scrolls. A display-only Widget must keep its appearance.

`announceAction(element, event, recordId?)` sends a declared event. The host accepts one event for each `tap` or `activate`, for one second. The placement decides the result. The Widget does not know it.

`announceView(element, view)` gives the host the position of the visitor. The host keeps it in memory for the session and returns it as `context.interaction.view` when the visitor comes back to the page. The view can contain the text of a search. It stays in the memory of the Runtime and ends with the session.

A Widget with `text` in its input can have a search field. Show the field only when `this.textInput` is true: the Runtime has no keyboard for a language that needs an input method, such as Bengali, Hindi, or Chinese. Mark the field with `data-tc-control` and call `requestText(field, value, label)` from its click. The Runtime opens its keyboard on the other half of the screen. The keyboard shows the label that the author gave the placement, so a Widget cannot use its own words to ask for a password. `receiveText(value, done)` gets all the text after each key. `searchFilter(query)` from `@tilecast/widget-kit` compares records without case, accents, and punctuation, and `searchText(locale)` has the words around a search field. `widgets/directory` is an example. Never put the text in a log, a URL, or an event.

A Widget from a package gets the same input. The host sends it to the frame, and the base class of the kit handles it in the same way. The manifest and the code of the Widget do not change.

In a test, `mountForTest()` accepts `interaction`, and returns `actions` and `view()`. A fixture can have `context.interaction` to show the interactive appearance.

A Player reports the newest component version it renders. The registry therefore gives version N of a definition to any presentation compiled for a version from 1 to N.

A component can declare `configVersions` when only some configurations need its newest version. The Server then compiles a configuration for `base`, or for the highest `version` of a rule whose `key` holds one of `equals`, and a Player that renders that version gets the component. News uses it so that only the Pictures style needs version 2:

```json
"configVersions": {
  "base": 1,
  "rules": [{ "key": "displayStyle", "equals": ["pictures"], "version": 2 }]
}
```

An older provider that projects into the same component may keep naming a version from `base` up.

## 5. Context and resources

```ts
interface WidgetContext {
  readonly clock: WidgetClock;
  readonly locale: string; // BCP 47
  readonly timeZone: string; // IANA
  readonly hourCycle: "locale" | "h12" | "h23"; // organization time format
  readonly theme: WidgetTheme;
  readonly motion: { readonly reduced: boolean };
  readonly mode: "playback" | "preview";
  readonly interaction?: WidgetInteraction; // absent = display-only
}

interface WidgetInteraction {
  readonly events: readonly string[]; // declared events that do something
  readonly view?: unknown; // the last view from announceView()
  readonly textInput?: boolean; // the host has a keyboard
}

interface WidgetClock {
  now(): number; // corrected Unix ms
  monotonicNow(): number;
  after(delayMs: number, run: () => void): { cancel(): void };
}

interface WidgetResources {
  dataDocument(dataSourceId: string): WidgetDataDocument | null;
  dataset(dataSourceId: string, datasetId: string): WidgetDataset | null;
  media(assetId: string, variantId: string): string | null; // host-authorized URI
  mediaForAsset(assetId: string): string | null; // only when one variant is declared
  attribution(dataSourceId: string): string | null;
  font?(fontId: string): string | null; // `tcf-<fontId>`, bundled Widgets only
}
```

The context has no size. The element measures its own box with CSS container queries (§9). A size change never rerenders a Widget that does not measure.

Widgets use the existing `fieldRef`, `optionalBoolean`, and other configuration and prepared-data helpers from `@tilecast/widget-kit` rather than duplicating their validation rules. Feature-specific defaults and schema validation stay with each Widget.

A Widget that shows names with prices uses `priceList` and `priceListStyles` from `@tilecast/widget-kit`, with a `FitController` on `.price-list`. The two Menu Board Widgets share it. It selects the number of columns that gives the largest type, keeps each section in one column when it can, and shows at most three photos.

Time-sensitive Widgets use the `ClockController` from `@tilecast/widget-kit`. It schedules against `context.clock`, can wake once at a declared future boundary, then returns to its normal second or minute cadence. A Widget must not create its own timer or read wall-clock time.

`WidgetResources` answers only for Data Sources, media variants, and library fonts that the component presentation declares (§6). `font` is optional: the sandbox frame of a package Widget has no library fonts, so a Widget calls it as `resources.font?.(id) ?? null`. Every other lookup returns `null`. The resources object has no network, file, storage or host access.

Before the SDK returns a prepared Data Document to a Widget, it freezes the document and its nested values. A Widget must create its own objects when it needs to transform data. This keeps one Widget from changing data that another reader shares. The SDK skips objects that it already froze, so repeated lookups do not traverse the same resource graph again.

## 6. Manifest v16 and v17 component presentations

```json
{
  "schemaVersion": 2,
  "kind": "component",
  "requiredCapabilities": { "widget.tilecast.clock": 1 },
  "component": {
    "type": "tilecast.clock",
    "version": 1,
    "config": {
      "timeZone": "",
      "format": "locale",
      "showSeconds": false,
      "style": "standard",
      "showDate": false,
      "background": "#0E141B",
      "foreground": "#F5F7FA"
    },
    "dataSources": [],
    "media": []
  }
}
```

Manifest v16 uses component presentation schema 2 as shown. Manifest v17 uses schema 3 and adds the component's declared empty policy:

```json
{
  "schemaVersion": 3,
  "kind": "component",
  "requiredCapabilities": { "widget.tilecast.agenda": 1 },
  "component": {
    "type": "tilecast.agenda",
    "version": 1,
    "config": {},
    "dataSources": ["agenda-source"],
    "media": [],
    "empty": "skip-eligible"
  }
}
```

`empty` is `render` or `skip-eligible`, from the Widget component declaration. The Player Runtime uses the policy with the actual `WidgetMount` state. An empty `skip-eligible` component advances only a local fullscreen playlist item. A `render` component, synchronized playback, and a Widget inside a Layout keep their existing behavior.

A lap of empty Widgets pauses for 30 seconds before the next attempt. A shown Widget resets the empty-skip count. Events from a replaced mount cannot advance the current item.

- `config` is a bounded JSON object: at most 8 KiB encoded, depth 6, 64 keys for each object, 200 items for each array and 2,000 characters for each string.
- `dataSources` lists the Data Source IDs the component may read. Their Data Documents stay in the manifest's `dataSources[]`. The presentation never copies a document.
- `media` lists the `{assetId, variantId}` pairs the component may display. Each pair is also in the manifest's `assets[]`, so the Player verifies and caches it before activation.
- A `data_source_field` that declares the `asset` type may add exact media pairs from its selected, granted Data Source. The Server requires the selected Data Document field to have type `asset`, reads no more than the configured record limit, and resolves only active library images with a Player-compatible variant. The component grant contains at most 16 media pairs. Invalid, unavailable, private, and over-limit values receive no grant.
- `fonts` is optional. It lists the organization library families the component's `font` fields chose, at most four, in the Layout `fonts` shape: `id`, `family`, and `faces`. Each face file is also in the manifest's `assets[]`. Only bundled components carry it. Manifests v16 to v21 accept the key additively, so a Player that predates it ignores it and the Widget keeps its bundled face. See `docs/fonts.md`.
- `media(assetId, variantId)` requires an exact pair. `mediaForAsset(assetId)` returns a URI only when the component declares exactly one variant for that asset. It returns `null` for an ungranted or ambiguous asset.

During manifest projection, the Server resolves every selected `media_asset` field in the Widget schema. The Server writes the selected variant beside the asset field. If the field key ends in `AssetId`, the Server replaces that suffix with `VariantId`; otherwise, the Server appends `VariantId`. A field named `logoAssetId` therefore receives `logoVariantId`, and a field named `brandMark` receives `brandMarkVariantId`. For fields inside a `repeating_group`, the Server writes the variant key into the matching item. The component media grant contains each resolved asset and variant pair. An empty optional field adds no variant key or grant. Clients cannot submit derived variant keys.

The Server compiles `config` from the persisted Widget configuration with the component's `configTemplate` in `tilecast.widget.json`. A template value is plain JSON or `{"$config": key, "default": value, "when": flag}`. No other directive exists. A `when` flag names a persisted key. A falsy flag value resolves the default instead of the mapped value. A missing flag resolves the mapped value. The Go compiler (`contentdefs.CompileComponentConfig`) and the TypeScript compiler (`compileComponentConfig`) implement the same rules, and every Widget fixture compiles in both. A persisted Widget record never changes because a release adds a V2 renderer.

A legacy key that responsive design replaces is not mapped. Clock V2 ignores `textScale` and `contentPadding`: its type and insets follow its box. The keys stay in the persisted record, and Players that render the compatibility presentation still apply them.

A Layout zone that places a V2 Widget carries the same component payload (§11).

## 7. Capabilities and fallback

A Player with component empty-policy support reports:

```json
{
  "presentationSchemaVersions": [1, 2, 3],
  "nativePresentationCapabilities": { "…": 1, "widget.tilecast.clock": 1 }
}
```

The capability list comes from the Widgets bundled in the runtime artifact. `widgets:generate` writes it for each host (`packages/player-runtime/src/widgets/capabilities.gen.ts` and the Edge daemon's generated profile). Nobody edits a host capability list by hand.

For each screen, the Server compiles each reachable Widget:

1. When the Player reports presentation schema 3 and `widget.<type>` at the component version or later, the Widget gets the schema 3 component presentation with its empty policy.
2. A Player that reports only schema 2 gets the schema 2 component presentation, without the new policy.
3. Otherwise, when the Widget has a compatibility presentation, it gets that presentation, exactly as before this change.
4. Otherwise, assignment validation and manifest generation refuse the content with the existing capability error.

A manifest with at least one schema 3 component presentation is v17. A manifest with only schema 2 component presentations is v16. Every other manifest keeps the schema that it had before. Assignment validation and manifest generation use the same rules.

The heartbeat accepts at most 128 capability entries (earlier: 64). Server 0.26.0 is the minimum supported Server for Player releases after 1.7.0, because it is the first release that accepts 128. The bundled Widgets bring these Players to 70 entries, and an earlier Server rejects their heartbeats. A capability name is at most 80 characters, so the full `widget.<type>` capability must fit within that limit (the type may be at most 73 ASCII characters).

## 8. Lifecycle and evidence

A Widget element dispatches bounded, bubbling, composed events:

| Event                   | Detail                                 | Runtime meaning                                 |
| ----------------------- | -------------------------------------- | ----------------------------------------------- |
| `tilecast-widget-ready` | `{ revision }`                         | Meaningful content is painted for these inputs. |
| `tilecast-widget-empty` | `{ reason, revision }` (`reason` ≤ 48) | Expected empty content. It is not a failure.    |
| `tilecast-widget-error` | `{ code, revision }` (`code` ≤ 48)     | The Widget cannot render these inputs.          |

`WidgetMount` advances the input revision for every assignment and in-place update. Synchronous Widgets can use the `announceReady`, `announceEmpty` and `announceError` helpers without a revision argument. A Widget that starts asynchronous work must capture `widgetInputRevision(this)` before it starts and pass that captured revision as the last argument to its announce helper. The mount ignores events for older revisions and gives each revision its own readiness timeout. It turns the current event into a state: `ready`, `empty` or `error`. The Player Runtime turns that state into evidence (`widget-shown`, `widget-alive`, `widget-empty`, `layout-zone-rendered`) and playback errors. A Widget never reports evidence.

A time-sensitive Widget may change between `ready` and `empty` at a clock boundary. The base element reports that transition once, even when its `config`, `data`, `empty`, and `context` properties did not change.

The fullscreen `ComponentWidgetSurface` resolves `prepare()` when the mount is `ready` or `empty` and rejects it on `error` or after the ready timeout (10 s of clock time). So the item swaps in only after the Widget rendered. An error after the Widget is shown is a playback failure.

## 9. Styling, theming and CSP

- Elements use Shadow DOM and Lit static `styles`. Lit adopts them as constructed stylesheets (`adoptedStyleSheets`).
- The runtime CSP stays `style-src 'self'` with no `unsafe-inline`. The runtime refuses to mount a V2 Widget when the engine does not support adopted stylesheets, and reports `widget_styles_unsupported`. It does not fall back to `<style>` elements.
- Dynamic values use typed properties and CSS custom properties set through the CSSOM (`style.setProperty`). No code passes an input string to `unsafeCSS` or to a `style` attribute. In a template, bind `style=${cssProps({ ... })}` from `@tilecast/widget-kit`. Lit's `styleMap` is not a substitute: its first render writes the attribute string, which the CSP refuses, so the value never applies on a Player even though jsdom, Storybook and Studio show it. `widgetctl check` rejects any other `style` binding in `runtime/`.
- Layout uses CSS container queries on the Widget's own box (`container-type: size`) and container units. `ResizeObserver` is only for SVG scale and text-fit measurement.
- `WidgetTheme` is a bounded set of validated colors plus a scheme (`TILECAST_DISPLAY_THEME` in `@tilecast/widget-sdk`). `@tilecast/widget-kit` derives surfaces, muted text, separators and status colors from it in code, so every engine computes the same values. A Widget may apply an author color only when its authoring schema declares that color. An author background that changes the scheme also changes the default accent.
- The display type scale, spacing, radii and motion durations are container-relative tokens in `@tilecast/widget-kit` (`--tc-type-display` to `--tc-type-caption`). Widgets use the bundled Geist face ("Tilecast UI" in the runtime).
- `FitController` finds the largest type at which the content fits its box. Give type sizes as `calc(var(--tc-fit, 1) * <size>)`. `text` names the text that an ellipsis can shorten: the controller makes this text smaller first, down to `textMinimum`. `within` names boxes that must hold their content. `items` names items that the controller hides whole when they do not fit at the minimum size, so no line is cut through. Do not fit content that a visitor can scroll.
- `boardStyles` and `boardHeading` give a data Widget the same margins and heading as the other data Widgets. In a strip, the heading is beside the content. `planTiles` puts equal items in the number of columns that gives them the largest type. `boardArea` gives the box that is available below or beside the heading. `authorColors` uses the author's text color as the accent when the Widget has no accent setting.

The conformance fixture `widget-component` fails when the element has no shadow root, when its styles are not adopted, when a container query does not apply, or when the document records a CSP violation. The `widget-catalog` fixture renders every bundled Widget's `default` fixture, discovered from the manifests, under the same checks: the configuration is compiled through the manifest's `configTemplate` and the wall clock and regional context follow the fixture. Both run on the Chromium reference engine, WPE, WebView2 and the Android emulator.

## 10. Studio preview and authoring

Studio renders V2 Widgets with the real element through `WidgetMount`. React
owns forms, editor chrome, source selection, resize controls, focus and
toolbars. The Widget owns only what appears on the display. The Widget Explorer
shows committed images of each Widget (see
[Gallery previews](widget-authoring.md#gallery-previews)); they are navigation,
not playback previews.

Studio keeps one production `WidgetMount` adapter, `WidgetPreviewHost`, and
every V2 preview surface reuses it: the Widget editor, Layout zones
(`V2ZonePreview`), saved Widget thumbnails, Layout thumbnails, and playlist
preview. Fitting is explicit per host. The standalone editor shrinks a
surface into a narrow column but never upscales it. Layout zones fill the
displayed placement and scale both ways with Studio zoom, while the Widget
keeps its logical intrinsic geometry. Hidden capture surfaces keep
deterministic intrinsic geometry and never inherit editor zoom.

Layout zone previews have a transparent host background. This also applies
to Widgets in Layout playlist zones. The Widget controls its own background
opacity. Standalone Widget and playlist previews keep a black host background.

Studio projects saved typed previews into the Widget resource model. It keeps
time-series points, timezone, and units so a Widget receives the same dataset
metadata in preview and playback.

A fixed date in the Widget editor freezes the Widget's own clock and passes
the selected local calendar date to time-dependent Data Source projections.
A Layout preview date defaults to the browser's local calendar date and does
the same for each zone, so time-sensitive Widgets agree with the Layout's text
bindings. Without a selected date, the preview stays live. A source with no
time-dependent projection keeps its current prepared data.
Saved manual objects and approved Form snapshots keep their actual update
times and cache metadata when the preview date changes.

The current Studio editor, source-connection flow, semantic field mapping, and
preview behavior are defined in [Widget authoring](widget-authoring.md).

## 11. Layout zones

`RuntimeLayoutZone.component` carries the same component payload as a fullscreen Widget. `LayoutSurface` mounts it with `WidgetMount`. The zone reports `layout-zone-rendered` when the mount is `ready` or `empty`. The Widget implementation does not know whether it is fullscreen or in a zone; only its container size changes.

A component zone reports first-render evidence once. A later Widget lifecycle
error reports a failure for that zone through the playback error path. The
Layout remains active, and the error does not count as another render.

## 12. Android

No V2 Widget has Kotlin or Compose rendering code. Android packages the same
Player Runtime in a trusted local WebView and reports generated component
capabilities and component presentation schemas (2 and 3) from the same
Widget manifests as the other native hosts. The empty policy, skipping, and
`widget-empty` evidence are the Runtime's. Android-specific code owns the
WebView host, lifecycle, storage, and platform integration; Widget rendering
stays in the shared component.

Android does not report `widget.external-runtime@2`. Schema 3 delivers its
built-in and bundled-plugin Widgets; executable external Widgets wait for the
Android WebView qualification in the
[Widget sandbox threat model](widget-sandbox-threat-model.md).

The Android conformance suite loads the packaged Runtime assets. Adding a
Widget must not add a Kotlin renderer or a hand-maintained Android capability
entry.

## 13. Extension sources

Plugin API v1 is retired; new bundled plugins use [Plugin Manifest API 3](plugin-api-v3.md). `defineWidget()`,
`tilecast.widget.json`, and `WidgetMount` are the Widget contribution
boundary regardless of where a Widget comes from.

Core, bundled-plugin, and installed-package Widgets use the same Widget
definition and rendering contract. Source and provenance remain orthogonal to
the component. [Extension architecture](content-extension-model.md) defines
the trust and package boundaries.

## 13.5 Plugin-bundled Widgets

A bundled plugin may own Widgets beneath `plugins/<plugin>/widgets/<name>/`.
A nested Widget is an ordinary Widget: the same manifest, SDK, WidgetMount,
Player bundle, Studio editor, and conformance. Only its source differs.

- Identity comes from the parent `tilecast.plugin.json` id, never the
  plugin directory basename. `plugins/emergency-alerts/` is owned by plugin
  `emergency_alerts`. Hosts resolve the directory through the trusted
  plugin manifests; tooling and the Server do the same. A directory without
  a readable parent manifest leaves its Widgets out with a diagnostic.
- A Widget manifest must not declare its own source. The schema rejects a
  source key, the Server rejects one at startup, and `widgets:check`
  re-resolves the parent manifest behind every discovered identity.
- Scaffold with `npm run widgets:new -- <name> --plugin <plugin>`, where
  `<plugin>` is the manifest id or the directory. The provider id stays in
  the plugin's lane (`emergency_alerts_siren`); the component type uses the
  plugin id without separators (`emergencyalerts.siren`), because qualified
  type segments allow neither underscores nor leading hyphens.
- The Server composes nested manifests from the generated
  `widgets/plugin_widgets.gen.go` ledger (Go embedding cannot reach
  `plugins/`), with the same startup validation as core modules: duplicate
  ids, reserved `tilecast.*` types from non-core sources, and repeated
  component types or tags fail the boot.
- Effective availability is static definition AND plugin installation. A
  plugin-owned provider cannot be created, assigned, or projected while its
  plugin is not installed; creation locks the installation row in the same
  transaction so removal cannot race it. The API refuses creation with
  `409 plugin_not_installed`, and assignment and manifest generation refuse
  with `409 playlist_conflict`. Persisted rows survive removal and become
  usable again on reinstall.
- Removing a plugin with remaining contributed Widgets is blocked with one
  `widget` blocker naming the row count and the `delete` resolution.
  Installing or removing a plugin with static contributions invalidates
  screen manifests, even without Plugin API runtime entries.
- Studio shows `Plugin · <name>` on a plugin-owned card and disables it
  with `Requires <name>` while the plugin is not installed.
- `plugins:check` validates each nested manifest against the portable
  Widget schema and allows nested runtime code the Widget imports only
  (Widget SDK, widget-kit, Lit, Storybook, Vitest, relative files inside
  the plugin). Deep conformance stays in `widgets:check`.

## 14. Tools and tests

- `npm run widgets:check` runs `widgetctl check` (manifests, identity, unique IDs, types and tags, entry points, stories, tests, fixtures, configuration bounds and generated files) and then the catalog suite, which mounts every Widget in jsdom and settles each fixture in its declared state.
- `npm run widgets:generate` writes `schema/tilecast-widget.schema.json`, the host capability lists, and the Server-side plugin Widget ledger. `npm run widgets:new -- <name>` creates a complete Widget module; add `--plugin <plugin>` to scaffold a plugin-owned one.
- `npm run widgets:storybook` starts the local Storybook. Stories render fixtures at fixed frames (1920×1080, 1080×1920, 960×540, a wide strip, a tall sidebar and a small zone) through the production mount. No hosted Storybook service is used.
- `npm run widgets:gallery` writes the committed Widget Explorer images from each `fixtures/gallery.json`. `npm run widgets:visual` also compares those images with a new render.
- `npm run widgets:visual` builds the stories and compares each one with a committed Linux Chromium baseline (`widgets/visual/__screenshots__/linux`). Regenerate the baselines in the `mcr.microsoft.com/playwright` image for the installed Playwright version.

### 14.1 Recorded performance

`conformance/widget-perf.mjs` ran on 2026-09-27 on Linux Electron 39.8.5 (Chromium 142), arm64 container, software GL, 1280×720, 120 seconds for each scenario. The runner forces a garbage collection every 10 seconds and then records the JS heap, the DOM node count and the live Widget element instances.

| Scenario                                      | Renderer CPU | Heap after GC (KB) | DOM nodes | Live Widgets |
| --------------------------------------------- | ------------ | ------------------ | --------- | ------------ |
| Compatibility clock, fullscreen, seconds      | 0.25 %       | 2957 → 2959        | 108       | 0            |
| Clock V2, fullscreen, seconds                 | 0.40 %       | 2966 → 2955        | 198       | 1            |
| Layout with four Clock V2 zones               | 0.50 %       | 3163 → 3148        | 546       | 4            |
| Rotation, Clock V2 only (1 s items, 119)      | 1.37 %       | 3290 → 3390        | 236–465   | at most 2    |
| Rotation, compatibility clock and image (120) | 1.20 %       | 3092 → 3365        | 105–109   | 0            |
| Rotation, images only (control, 120)          | 1.29 %       | 3018 → 3253        | 105–106   | 0            |

- Repeated mount and unmount leaves no Widget element behind: at most the Widget on screen and the Widget on the hidden layer are alive after a collection.
- The DOM node count follows the item on screen and does not grow.
- The heap grows by about 100 KB during 119 Clock V2 rotations. This is less than the image-only control, which shows that the conformance host's own evidence log causes the growth.
- A static Widget has no timer. Clock V2 wakes once each second with seconds and once each minute without seconds.

### 14.2 Structured capability evidence

`playlists.Service.PresentationCapabilityEvidenceInTx` reads the reachable
Widget requirements for a playlist, published Layout, or asset. It uses the
same compilation, renderer choice, and capability comparison as assignment
validation. The caller supplies a transaction and authorizes resource access.
The [Playback Plan API](playback-plan.md) uses this evidence for selected
current content. Historical inspection does not read today's capability
profile. The Screen Overview Why this selection control shows the report.
An unpublished Layout returns a conflict; it does not return an empty report
that could imply support for a published presentation.

The report includes Widget identities, required schema and capability
versions, reported Player capabilities, and stable reason codes. It excludes
Widget configuration and Data Source payloads. A supported component takes
precedence over its compatibility presentation. A supported compatibility
presentation remains a valid fallback when the component is unsupported.

An unreported Player profile is `unknown`. Each requirement has a null
`supported` value until the Player reports capabilities. A component-only Widget or content
that requires manifest v13 is `blocked` when the Player has not reported
capabilities. No Widget presentation requirements means `not_applicable`.
This evidence does not establish content readiness, media decoder support,
network availability, or proof of actual playback.

## 15. Compatibility and evolution

- Widget-owned copy is localized only where the authoring or component
  contract provides it. Do not add host-specific copy paths.
- Studio previews every trusted V2 Widget with the real element through
  `WidgetMount`; external package Widgets use the sandboxed executor.
- Saved provider IDs remain compatibility identities. More than one provider
  may project to one component only when the component type, version, tag, and
  entry point are identical.
- The final provider-to-component mapping is
  [Widgets V2 catalog](widgets-v2-catalog.md). Do not infer current migration
  work from old implementation phases.

## 16. Contribution path

Use the current contracts rather than a historical migration sequence:

1. [Widget authoring](widget-authoring.md) for Studio fields, previews, source
   connections, and semantic mapping.
2. This document for component runtime, lifecycle, capability, and fallback
   rules.
3. [Widgets V2 catalog](widgets-v2-catalog.md) for persisted provider
   compatibility.
4. [Extension architecture](content-extension-model.md) for source, package,
   provenance, and trust boundaries.
5. `npm run widgets:check` and the shared Runtime/platform conformance suites
   before a new component is considered supported.
