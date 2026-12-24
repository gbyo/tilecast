# Widgets, Data Sources, and Layouts

Tilecast separates reusable signage behavior into two distinct kinds of record backed by one closed provider registry.

- **Data Sources** provide data.
- **Widgets** display content.
- **Layouts** arrange Widgets and Media.
- **Playlists** sequence Widgets and Media.

Uploaded images and videos are **Media** and live in their own library. Data Sources are not Media and are not Widgets.

## Data Sources

A Data Source is a reusable, non-visual connection. It owns everything about acquiring data and nothing about how it looks:

- connection URL or uploaded payload
- fetching, parsing, and field mapping
- refresh interval, caching, and staleness policy
- filters and sorting
- date-aware record selection
- offline cached data and diagnostics
- a typed field schema

Providers: **Calendar, RSS, Atom, JSON, CSV, Manual Table, Weather, Transit, CAP Alerts, and Air Quality**. Transit joins public GTFS Static metadata with Realtime trip updates and optional service alerts. CAP Alerts normalizes active public CAP 1.2 warnings. Air Quality exposes current and hourly Open-Meteo/CAMS values with mandatory attribution and a noncommercial-or-self-hosted endpoint policy. A Data Source cannot be assigned to a screen, added to a playlist, or dragged into a Layout as visual content.

Release-defined Data Sources add three further groups, all built on generic adapters rather than provider-specific code:

- **Single current value** (`manual_object`): School Status, Emergency Message, Fundraising Goal, Occupancy Count, and Today's Hours. Each maintains one typed object in Studio.
- **Studio-maintained tables** (`manual_records`): Announcements, Events, Closures and Delays, Directory, Menu Items, and Shout-outs. See [Time-windowed record tables](#time-windowed-record-tables).
- **Guided public feeds** (`http_records`): Google Sheet, US Weather Alerts, and Public Holidays. See [Guided public feeds](#guided-public-feeds).

Data Sources appear under the Data tab of the Studio Content workspace, and are also created inline from any Widget or Layout binding that needs one. Each detail view shows the provider, current status, last successful and last attempted refresh, cached record count, available fields, date-selection policy, errors and diagnostics, the Widgets using the Data Source, and the Layout text bindings using it. Usage entries link to the records that consume the Data Source.

## Widgets

A Widget owns how content appears. A Widget is either **standalone** or references exactly **one** Data Source. It owns visual settings, the selected Data Source, selected fields, labels, typography, colors, spacing, record count, empty-state presentation, and provider-specific behavior. It does **not** own fetching, parsing, source refresh, cached records, date selection, or source diagnostics — those belong to the Data Source.

- Standalone providers: **Website, YouTube, Clock, QR Code, Countdown, and Text**. Date and World Clock are Clock modes, Text Notice maps into Text, and Image Notice is compatibility only. See [Widgets V2 final catalog](widgets-v2-catalog.md).
- Data-driven providers: **Ticker, Menu / Price Board, List, Table, Agenda, Metric, Cards, Weather, Status, Alert Banner, Spotlight, Chart, Progress, and Timeline**, plus saved compatibility identities such as **School Status Banner, Stat Grid, Fundraising Thermometer, Now and Next, Recognition Board, and School Schedule**.

Studio also offers the guided presets **Leaderboard, Status Board, Queue Board, Schedule / Departures, Opening Hours, and Directory**. Presets persist authoring-only `presetId` metadata and compile through their underlying generic provider; the Player does not dispatch on preset identity.

A Widget is a Content record (an asset of type `widget`) and may play fullscreen in a playlist or be placed inside a Layout. Editing a Widget placement in a Layout must not mutate the shared Widget; Studio offers an explicit **Edit shared Widget** action and reports every playlist and Layout that consumes it.

Native Widget content automatically follows the Widget's rendered bounds, whether it is fullscreen, in a playlist zone, or directly placed in a Layout. The default `contentPadding` is 10 percent on each edge, giving the content the center 80 percent of the Widget; authors may set it from 0–40 percent. Long text is fitted within that area, and dense list-style Widgets reduce row typography or visible rows instead of clipping. Authors may optionally set `textScale` from 25–500 percent to reduce or enlarge provider typography; omitting it keeps automatic bounds-first sizing. The scale multiplies the automatic size, so scales above 100 percent genuinely enlarge the content rather than being capped at the automatic fit. Fit-to-bounds remains the final guard: a scale that would overflow the content area is shrunk back on measurement instead of clipping.

Both values are percentages the whole way down. A v13 presentation carries them on its `surface` node as `paddingPercent` and `textScale`, and every renderer resolves the padding against the Widget's own bounds — never as absolute pixels or dp. The legacy `padding` prop remains on the node for Players that predate the percentage props.

Countdown Widgets may run once or repeat daily, weekly, monthly, or yearly in their configured IANA timezone. Monthly and yearly recurrences preserve the selected local day and time, clamping dates such as the 31st or February 29 to the final valid day when necessary. The title can appear above the countdown, beside it, or be hidden with the countdown-only layout. Recurrence is available for count-down mode; one-time countdowns retain their completion-text, hide, and continue-counting-up behaviors.

### Widgets V2

A migrated Widget has one renderer: a first-class component in `widgets/<name>/` that the shared Player Runtime and Studio mount unchanged. [widgets-v2.md](widgets-v2.md) is the binding design. Clock is the first Widgets V2 Widget:

- It has three styles (Standard, Minimal and Analog) and an optional date line. The optional `style` and `showDate` configuration keys add to the existing Clock configuration. A Player that predates Clock V2 ignores them and shows the time alone.
- Its layout follows its own box. It becomes one row in a wide strip, stacks hours over minutes in a tall sidebar, and shows only the time in a small Layout zone.
- The Server sends the component to a Player that reports `widget.tilecast.clock@1` and presentation schema 2 or 3. Schema 3 also carries the declared empty policy; every other Player receives the Clock's compatibility presentation. The persisted Widget does not change.

The Data Source and Widget boundary does not change: a Widgets V2 component reads only the prepared Data Documents and verified media variants its presentation declares.

### Data-driven Widget compatibility

The server validates that the selected Data Source provider is compatible with the Widget provider and that every selected field exists in the Data Source schema.

| Widget             | Accepted Data Sources                    |
| ------------------ | ---------------------------------------- |
| Ticker             | Any record-based Data Source             |
| Menu / Price Board | Any record-based Data Source             |
| List               | Any record-based Data Source             |
| Table              | Any record-based Data Source             |
| Agenda             | Calendar or another temporal Data Source |
| Metric             | A Data Source exposing a numeric field   |
| Cards              | Any record-based Data Source             |
| Weather            | Weather Data Source                      |

| Now and Next | Any record-based Data Source |
| Recognition Board | Any record-based Data Source |
| Alert Banner | An object Data Source exposing a message; severity and a label are optional |
| Fundraising Thermometer | An object Data Source exposing two numeric fields |
| School Schedule | Calendar or another record Data Source exposing start and end fields |

The registry never loads third-party code and rejects unknown providers, unknown configuration keys, scripts, HTML templates, and executable expressions.

### Time-windowed record tables

A `manual_records` Data Source is a bounded table maintained in Studio. Unlike Manual Table, its rows carry their own visibility window, so content retires itself:

| Output field | Behavior when the definition declares it   |
| ------------ | ------------------------------------------ |
| `publishAt`  | The row is hidden until this moment.       |
| `expiresAt`  | The row is hidden from this moment onward. |
| `priority`   | Higher values sort first.                  |

The keys are conventions read from the definition's output schema, not requirements. A definition that declares none of them produces an unfiltered list in the order the author entered. Rows are otherwise ordered by descending priority, then by the definition's first declared date or datetime field.

Visibility depends on the clock rather than on an edit, so the projection also reports the next moment the visible set changes. The Server schedules that Data Source's next refresh for exactly that moment instead of polling, and bumps affected manifests only when the projected payload actually changed. Entering tomorrow's closures tonight with a publish time therefore reaches every screen in the morning without anyone touching Studio, and an expired announcement disappears without a cleanup pass. A table is bounded at 200 visible rows.

### Guided public feeds

An `http_records` Data Source fetches an endpoint that the **release** pins and maps the response using a mapping the release fixes. It exists so a recognizable source ("a published Google Sheet", "active weather alerts for a state") can ship as a definition instead of another bespoke provider. It is deliberately narrower than the JSON and CSV providers, which remain the right choice for an arbitrary endpoint an operator maps by hand:

- The scheme and host come from the definition. A definition whose URL template placed a placeholder in its scheme or host is rejected at startup.
- The author fills only the placeholders the definition declares, and each substituted value is percent-encoded, so a value can never add a path segment, add a query parameter, or reach another host.
- The response mapping is a set of plain dot paths (JSON) or column names (CSV). There are no expressions, scripts, or templates.
- Every request still passes the standard source-fetch policy: private-network refusal, size cap, redirect cap, and timeout.

Attribution declared by the definition is carried through to the Player alongside the records.

## Apps and managed Data Sources

An **App** is a catalog entry that presents one provider-specific setup flow while preserving the Widget/Data Source boundary internally. A feed App such as ESPN creates a normal Widget plus a hidden, explicitly owned Data Source in one transaction. The Widget stores the author's App settings separately from its compiled configuration; that compiled configuration carries the managed Data Source ID used by dependency discovery, usage tracking, invalidation, manifests, and backup/restore.

Editing an App updates its managed source in the same transaction. Duplicating it creates a new source rather than sharing mutable provider state. Deleting an unused App cleans up its source. If another Widget or Layout has started using that source, Tilecast promotes it to a visible shared Data Source instead of silently deleting it. Managed sources use the same refresh diagnostics and stale cache as sources created from the Data tab; Studio shows the App source's last successful refresh, item count, and cached-data state in the App editor.

The initial native feed Apps are **ESPN, BBC News, Sky News, The Guardian, Custom RSS, Atom Feed, and RSS Ticker**. Provider Apps use release-controlled feed choices; Custom RSS and Atom accept a public URL. All feeds are fetched only by the Server through the existing timeout, response-size, content-type, redirect, and private-network checks. RSS and Atom share one bounded parser and normalize IDs, title, description/summary, publication time, author, canonical link, source name, and common enclosure/Media RSS image metadata. Native Players receive only the bounded cached Data Document.

`news-feed` is the reusable native renderer behind the news Apps and remains available in **Building Blocks / Advanced** for authors who want to connect an existing records Data Source. It offers Featured, Headlines, and Compact styles, a bounded story count, concise visibility choices, an automatic empty state, and optional skip-when-empty. `rss-ticker` uses the existing native marquee capability; it is not a WebView.

Feed images are deliberately not enabled yet. The Server recognizes common image metadata, but no image reference enters the Data Document or Player until the planned Remote Asset Cache can fetch, verify, rasterize, deduplicate, retain, and garbage-collect it through Tilecast's existing asset pipeline. Players never fetch arbitrary feed image URLs.

## Web Integration Apps

Release-owned Web Integration definitions provide provider-specific names, setup guidance, URL fields, fixed host allowlists (or an explicit per-installation HTTPS host for self-hosted Grafana), a closed built-in URL transform, timeout, fallback, lifecycle, warm window, and optional bounded reload interval. Definitions cannot contain JavaScript, regex replacements, HTML, or executable expressions. The Server validates and canonicalizes the URL and emits the same provider-neutral web presentation descriptor to Android and Linux.

The initial integrations are **Google Sheets — Display, Google Slides, Canva, Grafana, Power BI, Tableau, Looker Studio, Airtable, and Smartsheet**. They require the provider's public/published/embed mechanism and cannot bypass authentication, `X-Frame-Options`, or CSP. Private documents and dashboards need a future server-side Connection. **Notion** remains visible but disabled with a specific explanation rather than pretending an unsupported mechanism works. The **Google Sheets Data** placeholder is removed; the existing Google Sheet Data Source is the structured-record path.

Google Sheets — Display is a visual web App for showing the spreadsheet itself; the existing Google Sheet Data Source is the structured-record path for a published CSV and powers lists, tables, cards, tickers, and News. Google Slides and Sheets normal links are converted on the Server to their provider embed/preview forms. Canva accepts design view/embed links and supported `canva.link` design redirects. Dashboard Apps accept only the provider's documented public/embed path, except Grafana, whose self-hosted hostname is selected by the submitted HTTPS URL and then pinned in the manifest.

Future Google Connections may add private authenticated Sheets and a Slides API/export path behind Tilecast-managed slide images for offline-capable slideshows. That path is separate from the Widget migration and changes no Widget contract: private Sheets arrive as the same Google Sheet records, and managed slide images arrive as Tilecast media.

Web Integration Apps that opt into periodic reload require manifest v15 and `web.remote@2`. The closed reload mode is `periodic`, with an interval from 30 seconds through 24 hours. Android and Linux reuse their existing website reload timer, do not reload a hidden destroyed view, and preserve the descriptor's warm lifecycle and offline placeholder behavior. Assignment compatibility rejects Players that only report web runtime 1. Manifest v14 semantics and cached v1-v14 manifests remain unchanged; v15 also formalizes the optional canvas/viewport fields used by video-wall playback.

### Canva link and preview contract

Use Canva **Share > See all > Embed** to publish a public embed.
Copy the Smart embed link or the `src` URL from the HTML iframe.
Tilecast accepts HTTPS `/design/<id>/view`, `/design/<id>/watch`, `/design/<id>/<access-path>/view`, and `/design/<id>/<access-path>/watch` URLs on `www.canva.com` or `canva.com`.
Presentation designs use these same provider surfaces.
Tilecast sets the `embed` query field and preserves other query fields except `utm_*` tracking fields.
The Canva Widget's `slideshow` setting selects the final provider surface: enabled uses `/watch`; disabled or omitted uses `/view`. Tilecast removes any submitted `autoplay` query field because Canva does not document it as an embed control.
New Canva Widgets default `slideshow` to disabled. Existing saved Widgets that predate the field also remain on manual `/view` playback until the author enables presentation mode.
Tilecast removes fragments and one trailing slash.
Encoded path characters must decode to the same supported path shape.
The canonical playback host is `www.canva.com`.
Existing saved view links compile without a database migration.
Editor, template, `/present`, website, and other path shapes are unsupported.

The Server resolves `https://canva.link/<slug>` only during preview or save.
Each redirect must stay on a supported Canva URL.
The resolver stops when it receives a supported design destination.
It allows at most five requests within five seconds.
It reads no response body and caps response headers at 16 KiB.
The existing Source transport pins connections to public DNS results.
Installation private-network permission does not apply.
The resolver sends no cookies or authorization headers and uses no proxy.
Save stores the resolved design URL in `canvaUrl`.
Manifest compilation does not contact Canva.
An expired short link or a short link to a published website requires a new design embed link.

URL validation does not prove public access or embedding permission.
Canva requires a separate public embed publication.
Private embeds need Canva login and cookies; Tilecast does not support this workflow.
Studio uses the shared presentation iframe with its existing sandbox.
The production Studio CSP permits only same-origin frames and blocks Canva frames.
An enforced browser CSP event changes the preview to an unavailable explanation.
The global Studio policy remains unchanged.
Studio environments that permit external frames can show the embed.
Studio reports the Canva preview as unverified even after an iframe load event.
Studio cannot inspect cross-origin content or detect every remote error page.
**Open in Canva** opens the submitted provider link for troubleshooting.
Changing or clearing the URL removes the previous Canva frame.
Compilation failure shows an error instead of the previous design.
Tilecast does not fetch thumbnails or scrape Canva pages.

Canva keeps the existing online-only placeholder, 30-second load timeout, periodic reload, and 60-second warm lifecycle.
Shared Runtime, Android, Edge, and Windows profiles report `web.remote@2` for existing periodic reload support.
Older version-1 Players require an update.
Browser Player plays Canva as a Website surface with the Browser limits in `website-content.md`. Canva on Browser Player is not qualified.
Legacy Linux Electron reports version 2.
Native hosts load remote content in isolated views; Studio uses an iframe.
Provider restrictions can produce different results on each surface.
Tilecast does not inject autoplay scripts, synthesize navigation input, or add undocumented autoplay, loop, or slide-transition query parameters.
Presentation mode uses Canva's `/watch` surface. Canva may still open paused: Tilecast does not inject provider DOM scripts or synthesize the UI action that starts Canva autoplay. Canva remains responsible for page duration, animation, and transitions; Tilecast intentionally has no per-slide duration override.
Export video when playback must be independent of Canva or the network, or use existing image/PDF media for static content.

Provider references: [Canva embedding](https://www.canva.com/help/embed-designs/),
[public view links](https://www.canva.com/en_in/help/sharing-your-design-as-a-public-view-link/), and
[Canva iframe restrictions](https://www.canva.dev/blog/engineering/how-canva-makes-content-embeddable-and-why-you-should-too/).

### Manual Canva verification

Automated tests use deterministic fixtures and do not contact Canva.
For live verification, use a non-sensitive design that you own.
To test the real short-link resolver separately, run this command from `apps/server`:

```sh
TILECAST_CANVA_LIVE_URL='https://canva.link/<your-public-design-slug>' go test ./internal/media -run TestCanvaLiveShortLink -count=1
```

This check verifies the redirect destination, not remote playback.

1. Publish a public embed in Canva. Open its iframe `src` URL in a signed-out browser.
2. Create a Canva Widget. Paste the public view link, watch link, embed URL, and short link in separate attempts. Check the unverified preview or the Studio CSP explanation. Use **Open in Canva** to check the design. Check that access query fields remain in the saved URL. With **Slideshow** enabled, verify the compiled/saved provider URL uses `/watch`; disable it and verify the URL uses `/view`.
3. Paste an editor link or an expired short link. Check the error and recovery guidance. Clear the URL. Check that the previous design disappears.
4. Save and assign the Widget to a Player that reports `web.remote@2`. Test fullscreen and a Layout placement. Check clipping, sizing, reload, and transitions to another item.
5. Disconnect the Player network. Check the unavailable placeholder. Restore the network and reactivate the item. Check recovery. Do not expect offline Canva content.
6. Repeat on Edge/WPE, Android TV, Fire TV, Windows/WebView2, and legacy Linux Electron when those targets are available. Record OS and engine versions. A Studio preview or build does not prove device compatibility.

Physical Fire TV, Google TV WebView, WPE, and WebView2 Canva validation remains required before a device-specific playback claim.

## Layouts

A Layout arranges Media, Widgets, static text, shapes, playlist zones, and groups. Data Sources are never listed as normal draggable content.

A Layout playlist zone supports image, video, and Widget items. A Widget uses
the same component, compatibility presentation, or isolated remote web surface
as a direct Layout placement. Package Widgets retain their sandbox execution
and resource grants. The target Player must report `layout.playlist_widgets@1`
and every capability that the Widget requires. Assignment and manifest
generation reject unsupported Players. Media-only zones do not require this
new capability. Nested Layout items are unsupported in playlist zones.

Studio reports an unsupported zone Playlist before publication. The Layout editor reads each visible zone's Playlist and applies `playlistZoneUnsupportedItems` from `@tilecast/presentation-model`, the same rule as `isPlaylistZoneMediaItem` and the server's `ValidatePlaylistZoneMediaOnly`. When a Playlist has an unsupported item, Studio does these things:

- It refuses to add the Playlist as a new zone, and names the offending items.
- It marks the zone on the canvas instead of previewing the playable subset.
- It shows the item names and kinds (Widget, Website, YouTube, Layout) in the zone inspector and in a banner above the canvas.
- It disables Publish and Submit until the Playlist or the zone changes.

Studio rechecks when the window regains focus, so a Playlist that changed after the zone referenced it shows the same report. The server remains the authority. Publication and assignment readiness return `layout_playlist_zone_unsupported` and `presentation_not_ready` with a message that names the Playlist and the items. Do not copy the media rule into another component. Extend the shared helper.

A playlist zone uses the Player's timing and playback defaults. An image uses its item duration or the configured default image duration. A Widget uses its item duration or the 30-second Widget default. The duration starts after the surface is ready and visible. Pause preserves the remaining duration. A YouTube Widget with play-until-end enabled advances on media completion. A video starts at its configured start offset and advances at its end offset, or when the media ends if there is no end offset. Videos do not use the image duration timer. A single-item looping zone restarts the video at its start offset. A non-looping zone pauses its final video at its end offset.

Playlist-zone playback settings are part of the Player payload. The zone loop setting decides whether playback returns to the first playable item or stops on the last one. Each item keeps the zone's corner radius and its Playlist transition. When media fails, the fallback setting shows the Layout background, keeps the last successfully loaded item, or hides the zone. A failed item advances when another item is available. A video that cannot become ready or stops reporting playback progress for 30 seconds is treated as a failed item; pausing the Layout suspends that timeout. At a non-looping final item, the Player retries after two seconds.

Studio filters playlist-zone items with the same availability windows as the Player. It checks both the item and its asset at the selected Layout preview date, or at the current time when the date is not valid. A live preview reevaluates at the next availability boundary without a Layout edit.

A Widget placement stores a Widget ID, bounds, layer, opacity, and visibility. A Widget manifest may publish a Studio-only `authoring.preview.recommendedFrame` so new placements and previews start at geometry that matches the visual purpose instead of inheriting the Layout canvas aspect ratio. The frame is a preferred shape, not a maximum size: a new placement keeps the area of the default placement with the frame's aspect ratio, limited to 80 percent of the canvas on each side, centered when there is no drop position. The hint is never Player configuration; the placed bounds remain ordinary Layout geometry. Alert Banner uses 1920×160, so it places at 1536×128 on a 1920×1080 canvas and at 3072×256 on a 3840×2160 canvas. Its appearance comes from the shared Widget. Studio does not expose placement-level overrides because the Player Runtime does not apply them. Existing saved override values remain accepted for compatibility but have no effect. Publishing permits at most one visible video-capable placement or zone and one audio-emitting placement or zone.

The canvas unit is the unit of all sizes in a Layout document. This includes the font size, padding, border, stroke, and corner radius of a primitive. `packages/player-runtime/src/views/layout-primitive.ts` changes these values to CSS for the Player and for Studio. Do not add a second set of these rules to Studio. A text primitive fills its bounds. `verticalAlign` puts the text at the top, center, or bottom, and the default is center. With `autoFit`, the text shrinks until it fits, but not below `minimumFontSize`. The fit compares the lines of the text with the box. A glyph can extend out of its line, for example an accent with a small `lineHeight`. The renderer shows that part and does not count it as overflow.

When the author changes the canvas size, `rescaleLayout.ts` changes all placements to the new size. It does not remove a placement. A change to a different shape scales each axis separately, but circles stay round. The document schema and the Server do not take part in this change.

A placement can have a `rotation`, a `shadow`, and an `entrance`. A text or shape primitive can have `italic`, `backgroundGradient`, or `fillGradient`, and the canvas can have a `backgroundGradient`. All these fields are optional. A Player that does not know them ignores them: it shows the first color of a gradient and an upright placement without a shadow or an entrance. `packages/player-runtime/src/views/layout-effects.ts` changes the fields to CSS, and `layout-entrance.ts` plays the entrances. Studio uses the same two files.

The Server applies these rules:

- Only text, shapes, and media can have a rotation. The center of a rotated placement must be on the canvas, and each side must not be longer than the longest side of the canvas. The box of a placement without a rotation must be fully on the canvas.
- A group cannot have a shadow or an entrance. A playlist zone cannot have an entrance. Only text can use the `words` entrance.

- Only a media placement with the `cover` fit can have a crop.

A crop is `playback.crop` with `x`, `y`, and `zoom`. `x` and `y` are a point of the media from 0 to 1, and they set the CSS `object-position`. `zoom` is from 1 to 10 and scales the media around that point. The box of the placement clips the media. The crop does not change the file. A Player that does not know a crop fills the box from the center of the media. `cropCss` in `layout-effects.ts` changes the crop to CSS for the Player and for Studio, and `mediaCrop.ts` in Studio changes a drag of the picture or of the frame to a crop.

Studio keeps copied layers in the local storage of the browser with the ID of the account. `pastedLayers` gives them new IDs, scales them to the canvas, and removes a `record` that the target Layout cannot use. The Server validates the draft as usual.

Custom text primitives may bind directly to a Data Source field using a safe typed binding model: the binding names a `dataSourceId` and one declared `field`, with optional prefix, suffix, bounded fallback text, hide-when-empty behavior, and fixed text/date/number/integer/currency formatting. Display syntax such as `{{lunch.option_1}}` is editor shorthand that compiles to a typed field reference; it is not a template language and cannot execute code. The bound Data Source is referenced directly — it is **not** placed in the Layout — and its bounded cached dataset and date policy are projected to the Player once and shared.

### Layout templates

Tilecast has two types of Layout template:

- **Built-in templates** are designs in `apps/dashboard/src/layout-templates/designs/`. They are part of Studio, and the Server does not know them. Each design has a landscape page and can have a portrait page.
- **Saved templates** are Layouts with `is_template` set. They have a draft, but the Server does not publish them. The usual list of Layouts, the choosers, and the content history do not include them.

A Layout from a template is an independent copy. A later change to one does not change the other.

When a person uses a built-in template, `create.ts` does these steps:

1. It finds each font of the design in the font library by its catalog ID or its family name. If the font is not there, it adds the font from the Google Fonts catalog. The `layout.edit` capability is sufficient for the fonts of the templates.
2. It finds each photo in the media library by its file name and size. If the photo is not there and the person has `media.upload`, it uploads the photo.
3. It creates the Layout with an ID from Studio and saves the design as the draft. A retry uses the same ID, so it does not make a second Layout.

If a font is not available, the text uses Inter. If a photo is not available, a rectangle with a color of the design is in its place. Studio tells the person which parts are missing.

The names of the templates are translated. The sample text in a design is in English, because it is content that the author replaces.

To add a design:

1. Add its ID to `types.ts` and its layers to a file in `designs/`.
2. If it uses a new font, add the font to `fonts.ts` and to `apps/server/internal/fonts/template_families.json`.
3. Add its name to `templates.names` in all `layouts.json` locale files.
4. Run `npm run templates:previews --workspace @tilecast/dashboard -- <id>`. This command draws the pictures in `previews/` with the same renderer as the Player. It downloads the fonts from the Fontsource CDN and gives a warning when a text does not fit.
5. Run `npm test --workspace @tilecast/dashboard -- src/layout-templates`. The test compares each design with the Layout schema.

Record the source and the license of each photo in `photos/CREDITS.md`.

## Date-aware structured content

Date-aware Data Sources store a mapped date field, a fixed or safely detected format, an IANA timezone, a selection mode (today, tomorrow, next available date, current week, custom range), whether past records are excluded, and explicit no-match behavior. The manifest carries the bounded dataset and policy once; a structured Source's maximum item count applies to the selected records. The Player evaluates the active record locally, uses timezone calendar rules across DST, and reevaluates at startup and on local date changes, DST transitions, reboot, sleep recovery, timezone changes, and clock corrections — without requiring a new Layout, Widget revision, or manifest. It never assumes a day is 24 hours and never reuses yesterday's record unless `last_known_good` is explicitly configured. `current_week` follows the organization's configured or locale-derived first day. Automatic date parsing leaves ambiguous slash dates as text; select an explicit format to choose month-first or day-first order. Studio can preview a Data Source with a selected date.

Temporal Widget selection is distinct from date selection. A declarative binding or repeated region may identify typed start and end fields and request the current, next, upcoming, or current-or-next records. The Player evaluates those windows from its clock and sorts future records by their start instant. The `relative-countdown` typed format compares a selected datetime with that same Player clock, so a Schedule Board can move from “Starts in” to “Ends in” and advance its upcoming cards without receiving a new manifest. Records without a valid end instant cannot be considered current, but they can still be selected as upcoming.

Eligible data-driven Widgets may expose **Skip when empty**. The compiled native presentation carries an explicit, typed empty condition; Players evaluate it against the same local dataset and clock used to render the Widget. When enabled for a fullscreen playlist item, an empty Widget records an expected `content.skipped` result with terminal reason `empty_content` and advances immediately. If every item is empty, the Player pauses for 30 seconds before reevaluating instead of spinning the playlist or flooding Activity. The signal is ignored inside Layout placements and by synchronized playback timelines, where one zone or one Player must not advance the containing presentation independently. A missing or malformed signal fails closed and leaves the configured empty-state text on screen.

## Manifest and the Player

The Player manifest projects Widgets and Data Sources as separate arrays. Manifest v12 normalizes every Data Source into typed field definitions and bounded records, with cache state, optional date-selection policy, and optional attribution. The Player renders Widgets natively, shares one dataset across consumers, continues date-aware selection locally, and preserves offline playback. Players supporting v12 continue accepting cached v11 manifests.

Manifest v13 adds a stable declarative runtime boundary. Data Sources project provider-neutral scalar, record, time-series, list, or object datasets. Native Widgets compile to a closed, non-executable tree of layout, content, and bounded collection nodes. Website and YouTube Widgets compile to constrained web descriptors with explicit hosts, timeouts, fallback behavior, and lifecycle. The Player dispatches on presentation kind and node type rather than provider names.

Capability revision 2 implements native icons, downloaded Tilecast asset images, line/bar/donut charts, target progress, repeat indexes, numeric/date conditions, legends, bounded chart axes, and collection empty states. Remote images remain unsupported.

Provider creation is currently limited to Tilecast releases. The Server embeds and validates one content-definition catalog and exposes it through `GET /api/v1/content-definitions`; the injected catalog is the single runtime source of truth for validation, compilation, dependency discovery, v13 requirement detection, manifest compilation, and fingerprint reconciliation. Studio does not maintain a second provider list for newly release-defined content. Supported generated controls are text, multiline text, number, integer, boolean, select, color, date, datetime, timezone, URL, Data Source, Data Source field, media asset, and bounded repeating group. Raw JSON, scripts, executable expressions, arbitrary HTML, uploaded definitions, and user-provided presentation trees are not exposed.

The accepted future extension model keeps those validation and data/presentation
boundaries while allowing source-owned Widget and declarative Data Source
definitions. See [Tilecast content extension model](content-extension-model.md).

Startup validation of the catalog is conservative and bounded. It rejects duplicate output field keys, unsupported output field types, unknown capability names, capability versions below one, presentation nodes whose capability is not declared, unknown binding sources or condition operators, dataset bindings without a dataset reference, malformed node structure, excessive presentation depth or node count, empty repeating groups, contradictory numeric or string bounds, select defaults outside their options, required fields with empty defaults, and deprecation replacements that do not exist.

The database no longer enumerates providers. `widgets.provider` and `data_sources.provider` are constrained only by a bounded identifier shape (`^[a-z][a-z0-9_-]{0,79}$`); the application catalog decides which providers are supported and rejects unknown IDs before insertion. Adding a catalog definition therefore needs no schema migration. The TypeScript contract mirrors this: `WidgetProvider` and `DataSourceProvider` accept catalog-provided IDs while preserving the known legacy IDs, so a new definition needs no `api/types.ts` edit.

The School Status Source and School Status Banner are the reference implementation. The Source uses the registered generic `manual_object` Server adapter and emits a Data Document v1 object; that adapter validates configuration from the definition, converts configured values into the declared output fields, generates declared fields such as `updatedAt`, caches and previews the typed object, and projects it into Data Document v1 with no provider-specific lifecycle branches. The Banner resolves configuration placeholders on the Server and uses only existing `surface`, `column`, `badge`, `text`, and `conditional` nodes. Neither provider appears in Android production source. Studio renders both from catalog metadata (name, description, category, icon, and optional setup guidance) rather than provider-specific copy, and derives selectable fields directly from each Source definition's output schema.

New Data Source adapters that normalize to Data Document v1 and new native Widgets using existing declarative nodes therefore require only a catalog definition — no Android, TypeScript provider-union, Studio gallery, or database change. A new Android rendering primitive, presentation schema, or playback capability still requires a Player update.

Two narrow additions extend what a definition may express without weakening that boundary:

- A presentation template may reference a **derived configuration key** that manifest projection supplies rather than the author. For each `media_asset` field, the Server resolves the selected asset and adds its variant under a derived key. If the field key ends in `AssetId`, the Server replaces that suffix with `VariantId`; otherwise, it appends `VariantId`. For example, `logoAssetId` maps to `logoVariantId`, and `brandMark` maps to `brandMarkVariantId`. For a field inside a `repeating_group`, the Server adds the variant key to the matching item. The manifest includes each resolved asset and variant. For a component Widget, the Server also adds each pair to its media grant. Clients cannot set derived keys. An empty optional field produces no alias or manifest asset, so a Widget without a selected media asset still compiles.
- A `repeat` node may declare an **offset**, so one Widget can feature the current record and list the ones that follow it. Now and Next uses an offset of one.

The Widget editor's live preview renders at the current instant by default and can instead render at a date and time the author picks, read in the author's own time zone. The chosen instant drives everything the preview derives from the clock — clock and date formats, countdowns, and the current/next/upcoming record selection — and passes its local calendar date to date-sensitive Data Source previews. Studio evaluates these in the browser rather than at compile time; the compiled presentation itself is unchanged. Studio also uses the `fieldSchema` from Structured previews to preserve field metadata and value types. The preview time never changes the saved Widget or its thumbnail. Studio captures the thumbnail from the saved Widget at the current instant (see [Widget authoring](widget-authoring.md#thumbnails)).

The Layout preview opens in its own browser popup, leaving the editor available behind it. The current draft is saved before the popup navigates to the preview route, and the canvas retains its aspect ratio below the preview toolbar in both portrait and landscape orientations. Widgets use the shared renderer at the scale of that canvas.

The Playlist preview uses the same live Layout canvas with the published Layout document and the current time. It does not use the draft thumbnail. A Layout item reports ready after Studio loads its document and preview dependencies. A failed document or dependency load reports an item error instead of retaining the preceding crossfade item.

The Widget Explorer shows a committed image of each Widget, made from the gallery fixture of the Widget (see [Widget authoring](widget-authoring.md#gallery-previews)). A Widget with no image shows its icon, so a definition from a later release never breaks the Explorer.

A Data Source that requires manifest v13 declares `requiresManifestV13` in its definition; the Server reads that metadata from the catalog rather than matching provider names. A Widget may reference more than one Data Source: every configuration field whose control is `data_source`, including fields inside `repeating_group` rows, is followed for manifest projection, usage tracking, deletion protection, assignment compatibility, and catalog invalidation.

Presentations containing only legacy Widget configurations continue using manifest v11. Saving a generalized data-driven Widget upgrades it to configuration version 2 and requires manifest v12. Studio refuses to assign v12 content to a screen or synchronized group until every target reports a compatible Player version.

The v13-compatible Player reports presentation schema versions, native capability identifiers and versions, web runtime version, and bundle size limits. The Server checks the exact requirements of every Widget and Data Source reachable from the assigned playlist, Layout text and visibility bindings, nested playlists, Layout dependencies, schedules, screen groups, and Takeover presentations. Assignment validation and manifest generation use the same requirements and the same catalog, so content that would fail manifest generation is rejected before assignment — including a presentation that reaches a v13-only Data Source through a Layout binding with no Widget. Compatibility errors name the screen where known, the Widget or Data Source, the missing schema or capability, and the required and reported versions, and never expose internal database IDs. Player-version checks remain only for Players that have not reported presentation capabilities; v11/v12 dual projection remains available for staged upgrades.

## Deletion and usage

- Deleting a Data Source is refused while any Widget or Layout binding uses it; the error names the dependents.
- Deleting a Widget is refused while any playlist or Layout uses it.

## Worked example

```text
Elementary Lunch Data
Type: CSV Data Source
```

```text
Today's Lunch
Type: Menu Widget
Data Source: Elementary Lunch Data
```

```text
Cafeteria Layout
Contains: Today's Lunch Widget
```

The CSV Data Source fetches, parses, caches, and date-selects the lunch rows. The Menu Widget owns the presentation and references the Data Source by `dataSourceId`. The Layout places the Menu Widget. Updating the CSV dataset updates every consumer without rewriting the Widget or the Layout.

## API and routing

Studio uses `/api/v1/widgets` for Widgets and `/api/v1/data-sources` for Data Sources. There are no `/api/v1/apps` or `/api/v1/sources` aliases. `/assets` owns uploaded Media.

Studio navigation is organized by task rather than by record type. **Content** is one workspace whose tabs are Media (`/assets`), Widgets (`/widgets`), and Data (`/data-sources`); **Presentations** is one workspace whose tabs are Playlists (`/playlists`) and Layouts (`/layouts`). Those five routes remain canonical, so deep links, breadcrumbs, and search entries are unchanged; `/content` and `/presentations` redirect to the first tab of their workspace. The records themselves are unchanged — a Data Source is still a Data Source, and the "Data" tab label names the category, not the record type.
