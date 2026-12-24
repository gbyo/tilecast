# Tilecast Studio and Player design system

Tilecast Studio and Tilecast Player share an operational, compact, accessible
character. They favor clear hierarchy, readable density, and explicit state over
decoration, while using different rendering systems.

This specification is for contributors designing or implementing Tilecast
interfaces. It records what is available today and the rules new work must
follow. It is not a component gallery, a marketing style guide, or permission
to present planned features as complete.

## System boundaries

Tilecast has two related but separate interfaces:

| Surface         | Purpose                                        | Implementation source                                                                                              |
| --------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Tilecast Studio | Browser-based management interface             | shadcn Base UI Base Nova primitives in `apps/dashboard/src/components/ui`, with Geist and Tailwind theme variables |
| Tilecast Player | Fullscreen Android TV application              | Native Compose theme and components under `org.tilecast.player.ui.theme`                                           |
| Signage content | Organization-authored material shown by Player | Content, layout, and organization-branding settings. it does not redefine Studio                                   |

Studio and Player share accessibility expectations. They do not share a
rendering library. CSS is authoritative for Studio. Compose is authoritative
for Player.

Studio's canonical component baseline is shadcn Base UI **Base Nova**, with a
neutral theme, Geist, Lucide, CSS variables, the default Nova radius, and a
subtle menu accent. Generated
components are kept aligned with the official Nova registry. Compatibility
tokens remain for domain-specific and not-yet-migrated surfaces; do not use them
to restyle canonical shadcn components or the Studio shell.

Organization branding is content identity, not application chrome. An
organization accent or logo may appear in a preview, avatar, or small identity
detail. It never replaces the Base Nova neutral tokens used by Studio navigation,
actions, selected states, links, or focus rings.

## Status of guidance

Use these labels when discussing the design system:

| Status            | Meaning                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Implemented**   | Available from shared tokens, React primitives, or the Player theme and safe to use now.                                      |
| **Normative**     | Required behavior for new or changed UI, even if enforcement is partly manual.                                                |
| **Page-specific** | Present in the product but not yet a shared pattern. Reuse its behavior cautiously. do not describe it as a system primitive. |
| **Proposed**      | Discussed in an issue or PR but not yet available as a shared pattern.                                                        |

This document and the current shared components are authoritative for
implemented and normative behavior. A proposal becomes a shared pattern only
after its implementation and tests land here. See the [Nova migration audit](studio-nova-migration.md)
for registry provenance, local integrations, and the validation inventory.

## Principles

1. **Make state and action clear.** Show what is happening, what changed, and
   the next safe action without requiring interpretation.
2. **Prefer useful density.** Fit operational information comfortably without
   oversized cards, decorative whitespace, or compressed touch targets.
3. **Use predictable patterns.** Prefer shared controls and familiar layouts to
   page-specific interaction inventions.
4. **Keep identity in its lane.** Tilecast application chrome stays neutral
   and restrained. Organization branding belongs to signage and small identity
   details.
5. **Communicate beyond color.** Pair every status color with readable text;
   add an icon or marker where it helps recognition.
6. **Preserve focus.** Keyboard and D-pad focus must always be visible, ordered,
   and recoverable.
7. **Show real system truth.** Do not fabricate analytics, storage totals,
   processing progress, compatibility, or feature availability.

Avoid gradients, glass effects, decorative motion, nested cards,
consumer-streaming patterns, hover-only operations, and a different icon for
every field.

## Foundations

### Token architecture

`packages/design-tokens/tokens.css` is Studio's public CSS import. It composes
the token layers in this order:

| Layer      | File             | Responsibility                                                   | Usage rule                                                 |
| ---------- | ---------------- | ---------------------------------------------------------------- | ---------------------------------------------------------- |
| Primitive  | `colors.css`     | Neutral and chromatic color values                               | Use only while defining semantic or component tokens.      |
| Semantic   | `semantic.css`   | Canvas, surface, text, border, action, focus, and status meaning | Default choice for page and component styling.             |
| Typography | `typography.css` | Font families and text roles                                     | Use roles instead of recreating font shorthand values.     |
| Scale      | `spacing.css`    | Spacing, radii, and motion timing                                | Keep new work on the shared scale.                         |
| Component  | `components.css` | Sidebar, input, table, notice, and related roles                 | Use when the meaning is specific to that component family. |

Compatibility aliases such as `--tc-ink`, `--tc-surface`, and `--tc-brand`
exist while older page CSS moves to semantic names. New work uses the
`--tc-text-*`, `--tc-bg-*`, `--tc-action-*`, `--tc-border-*`, and
`--tc-status-*` families.

Raw color values belong only in token definitions, the native Player theme, or
dynamic previews of organization-controlled values. A page must not copy a hex
value from this document.

### Color

Base Nova's neutral preset defines standard Studio chrome. The Signal semantic
tokens below remain for legacy and domain-specific surfaces; they do not define
the generated components' colors. Broadcast Amber is a Tilecast identity color
used in the logo and restrained brand details, not a warning color. Success,
warning, danger, information, and neutral each have separate foreground,
background, and border roles.

#### Core identity and surfaces

| Role             | Light value | Dark value | Use                                                   |
| ---------------- | ----------- | ---------- | ----------------------------------------------------- |
| Canvas           | `#F6F8FA`   | `#0E141B`  | Application background                                |
| Surface          | `#FFFFFF`   | `#151D26`  | Panels and controls                                   |
| Subtle surface   | `#EEF2F5`   | `#202C38`  | Secondary grouping and table headers                  |
| Elevated surface | `#FFFFFF`   | `#1B2632`  | Menus, dialogs, and overlays                          |
| Primary text     | `#17212B`   | `#F5F7FA`  | Main copy and labels                                  |
| Secondary text   | `#667582`   | `#9EADB9`  | Supporting and metadata copy                          |
| Primary action   | `#3E6FE0`   | `#3E6FE0`  | Actions, links, selection, and focus-related emphasis |
| Broadcast Amber  | `#E9B44C`   | `#F4C15A`  | Tilecast identity only                                |

Values are references for review. Consume their semantic token, not the literal
value.

#### Studio control roles

Control colors are theme-scoped. Legacy Signal surfaces consume the aliases in
`components.css`. They must not assume the dark palette is the default.

shadcn components never read these roles; they read the Base Nova tokens
(`--background`, `--accent`, `--border`, `--input`, `--ring`, and the rest)
defined in `apps/dashboard/src/styles.css`. The legacy roles therefore carry
the `--tc-` prefix. An unprefixed legacy token with a shadcn name would win
over the Nova value, because the legacy theme selectors are more specific, and
would recolor every generated component.

| Token                    | Light value                | Dark value                 | Use                                     |
| ------------------------ | -------------------------- | -------------------------- | --------------------------------------- |
| `--tc-accent`            | `#3E6FE0`                  | `#3E6FE0`                  | Primary actions, links, selected states |
| `--tc-accent-hover`      | `#4D7CE6`                  | `#4D7CE6`                  | Primary hover                           |
| `--tc-accent-active`     | `#3563CF`                  | `#3563CF`                  | Primary pressed state                   |
| `--control-border`       | `#D4DCE8`                  | `#2A3D5C`                  | Secondary control border                |
| `--control-label`        | `#3D4C66`                  | `#C6D4EA`                  | Secondary control label                 |
| `--control-hover-bg`     | `#EEF2F8`                  | `#16223A`                  | Secondary hover fill                    |
| `--field-bg`             | `#FFFFFF`                  | `#111D31`                  | Input and search background             |
| `--field-border`         | `#D4DCE8`                  | `#24344E`                  | Input and search border                 |
| `--field-text`           | `#1A2333`                  | `#F5F7FA`                  | Input and select values                 |
| `--field-placeholder`    | `#8494AB`                  | `#66799A`                  | Placeholder text                        |
| `--chip-bg`              | `#EEF2F8`                  | `#1A2942`                  | Nested keycap and chip background       |
| `--chip-border`          | `#D4DCE8`                  | `#2A3D5C`                  | Nested keycap and chip border           |
| `--chip-text`            | `#61718C`                  | `#7F93B3`                  | Nested keycap and chip text             |
| `--divider`              | `#E5EAF2`                  | `#2C3947`                  | Hairlines and utility-header dividers   |
| `--tc-accent-focus-ring` | 25% alpha of `--tc-accent` | 25% alpha of `--tc-accent` | Three-pixel keyboard-focus outer ring   |

The Studio sidebar uses the neutral shadcn sidebar tokens in the selected
appearance. Preserve the current route model and offcanvas mobile Sheet.

#### Status roles

| Tone        | Meaning                                          | Typical examples                                      | Never use for                     |
| ----------- | ------------------------------------------------ | ----------------------------------------------------- | --------------------------------- |
| Success     | Completed, verified, healthy                     | Online, uploaded, saved                               | General positive decoration       |
| Information | Neutral guidance or active information           | Setup guidance, available detail                      | Primary actions                   |
| Warning     | Attention is needed but continuation may be safe | Stale data, partial compatibility                     | Broadcast Amber identity          |
| Danger      | Failure, revocation, or destructive consequence  | Failed processing, revoked player, validation failure | Routine cancellation              |
| Neutral     | Inactive, unknown, queued, or non-urgent         | Offline, pending, not configured                      | Disabled text without another cue |

Status assignments follow domain meaning. Do not infer a tone from an internal
enum name, and do not move server-owned screen status thresholds into Studio or
Player presentation code.

#### Data visualization fills

Status roles are text and background roles. A `--tc-status-*` foreground value
placed behind a chart segment, bar, or swatch is a role mismatch: it is tuned
for contrast against a surface at text weight, not for a saturated fill a few
pixels tall. Measured graphics use the visualization family instead.

| Token               | Meaning                                   |
| ------------------- | ----------------------------------------- |
| `--tc-viz-up`       | Connected and playing                     |
| `--tc-viz-impaired` | Reporting but degraded                    |
| `--tc-viz-down`     | Not reporting                             |
| `--tc-viz-unknown`  | Not measured, with no claim either way    |
| `--tc-viz-track`    | The unfilled remainder of a bar or column |

The family is theme-scoped: dark themes lift the up and impaired fills to the
400 ramp, because the 700 ramp muddies against the dark canvas at segment size.
Fills carry no meaning on their own. Pair every series with a legend, a label,
or an accessible name, per principle 5.

### Typography

Studio uses Geist. Technical values use the shared monospace family. Player
uses the platform sans-serif family at TV scale.

#### Studio roles

| Role          | Token                     | Size / line height         | Use                                                |
| ------------- | ------------------------- | -------------------------- | -------------------------------------------------- |
| Page title    | `--tc-text-page-title`    | 24 / 30 px, semibold       | One title for the current route                    |
| Section title | `--tc-text-section-title` | 18 / 23.4 px, semibold     | Major section within a page                        |
| Panel title   | `--tc-text-panel-title`   | 15 / 20.25 px, semibold    | Bordered group or compact region                   |
| Body          | `--tc-text-body`          | 14 / 21 px                 | Default UI copy                                    |
| Label         | `--tc-text-label`         | 13 / 17.55 px, semibold    | Controls and compact headings                      |
| Supporting    | `--tc-text-supporting`    | 12 / 17.4 px               | Hints, metadata, and secondary context             |
| Technical     | `--tc-text-technical`     | 13 / 18.85 px, medium mono | IDs, versions, hashes, and machine-oriented values |
| Metric value  | `--tc-text-metric-value`  | 24 / 26.4 px, semibold     | The single number in a summary tile                |
| Metric label  | `--tc-text-metric-label`  | 13 / 17.55 px, medium      | What that number counts                            |
| Metric delta  | `--tc-text-metric-delta`  | 12 / 15.6 px, semibold     | Change against a stated comparison period          |

Use metric roles in single-figure summary tiles. Use body or table typography
for other numbers. Label every delta with its comparison period.

Use tabular numerals for counts, timestamps, durations, storage, versions, and
percentages when values align or update in place. Do not reduce essential
information to supporting text merely to make a layout fit.

#### Player roles

| Compose role     | Size / line height   | Typical use                       |
| ---------------- | -------------------- | --------------------------------- |
| `displayLarge`   | 52 / 60 sp           | Dominant pairing or state message |
| `headlineLarge`  | 40 / 48 sp           | Primary screen heading            |
| `headlineMedium` | 32 / 40 sp           | Secondary state heading           |
| `titleLarge`     | 24 / 32 sp           | Panel or step title               |
| `bodyLarge`      | 20 / 29 sp           | Main instructions                 |
| `bodyMedium`     | 17 / 25 sp           | Supporting detail                 |
| `labelLarge`     | 18 / 24 sp, semibold | Remote actions                    |

Player copy must remain legible at viewing distance. Do not transfer Studio's
compact type sizes to TV.

### Spacing, radius, and elevation

| Token           | Value | Common use                     |
| --------------- | ----- | ------------------------------ |
| `--tc-space-1`  | 4 px  | Tight internal separation      |
| `--tc-space-2`  | 8 px  | Icon-to-label and compact gaps |
| `--tc-space-3`  | 12 px | Control groups                 |
| `--tc-space-4`  | 16 px | Standard component padding     |
| `--tc-space-6`  | 24 px | Sections and page grids        |
| `--tc-space-8`  | 32 px | Major page separation          |
| `--tc-space-12` | 48 px | Large structural separation    |
| `--tc-space-16` | 64 px | Rare outer or TV spacing       |

These control tokens apply to legacy domain surfaces only. Do not use their
sizes for shared Nova controls. Use the geometry in Appearance and density.

| Control token         | Value | Use                          |
| --------------------- | ----- | ---------------------------- |
| `--control-height`    | 36 px | Standard buttons and fields  |
| `--control-height-sm` | 30 px | Compact controls             |
| `--control-height-lg` | 42 px | Explicit large controls      |
| `--control-radius`    | 8 px  | Buttons, inputs, and selects |
| `--chip-radius`       | 5 px  | Nested chips and keycaps     |

New Studio controls use the radius scale generated by shadcn Base Nova from the
default-radius preset (`--radius: 0.625rem`). Do not add larger one-off radii or
pills to shell and navigation components. The `--tc-*` radius values above are
retained for domain-specific and unmigrated surfaces while they move to the
shared primitives. Normal panels use borders. Shadows are reserved for
overlays and drag states. Do not nest bordered panels when spacing, a heading,
or a divider can express the relationship.

Player reuses the 4–48 dp spacing rhythm, adds 72 dp horizontal and 52 dp
vertical screen insets, and keeps remote controls at least 52 dp high.

### Motion

| Token                  | Duration | Use                                    |
| ---------------------- | -------- | -------------------------------------- |
| `--tc-motion-fast`     | 120 ms   | Small hover or focus response          |
| `--tc-motion-standard` | 180 ms   | Normal state transition                |
| `--tc-motion-slow`     | 240 ms   | Larger but still restrained transition |

Motion explains a state change. It does not decorate idle UI. Honor the system
`prefers-reduced-motion` setting and the user's reduced-motion preference.
Loading indicators may rotate, but their accessible label must describe the
work rather than the animation.

A skeleton may fade into the data that replaces it. The skeleton fades out in
`--tc-motion-fast`. The data fades in and settles 3 px in `--tc-motion-standard`.
The one element that summarizes a page uses 5 px and `--tc-motion-slow`. Obey
these rules:

- Play the hand-off only when a section first resolves. A refetch or a change of
  range keeps the current data on screen and plays nothing.
- Let each section resolve when its own data arrives. Do not stagger sections.
- Use opacity and a small vertical movement only.
- When reduced motion is on, replace the skeleton at once and do not move
  anything. Skeletons do not pulse.

The Overview uses `LoadReveal` for this hand-off.

### Themes and density

Studio supports light, dark, and system appearance through semantic tokens.
Components are not duplicated by theme. System appearance follows
`prefers-color-scheme`. Explicit light or dark settings take precedence.

Studio supports two saved density preferences. `ThemeProvider` normalizes the
root `data-density` value. `styles/studio-density.css` owns the layout rules.

- **Comfortable** uses the official Nova geometry. Standard buttons and fields
  are 32 px high. Small buttons are 28 px high. Extra-small buttons are 24 px high.
- **Compact** reduces table body cell padding and normal page vertical padding.
  Collection `ItemGroup` compositions opt in with `data-density-surface="collection"`.
  Media, Widgets, schedules, group members, playlist items, and editor layers use
  this marker. Compact does not change type, icons, focus rings, control sizes,
  dialog spacing, validation text, or the global Tailwind spacing scale.

The preference changes presentation only. It must not alter stored domain data.
The plugin host shares these rules. Plugin collections use the supported Table
primitives or the collection marker on their shared ItemGroup.

Whenever tokens or shared components change, verify inputs, notices, statuses,
tables, dialogs, disabled states, and focus rings in light and dark themes.

### Responsive layout

Signal does not currently expose shared breakpoint tokens. Existing pages use
content-driven, page-specific breakpoints. This is **Page-specific**, not a
license to copy arbitrary breakpoint values.

New work must:

- preserve the primary task without horizontal page scrolling.
- let tables scroll within a labeled or clear container when columns cannot
  collapse safely.
- stack actions and field rows before labels or controls become cramped.
- keep important actions visible rather than hover-only.
- preserve document order, focus order, and readable line lengths, and
- provide a deliberate narrow-screen alternative for desktop editing surfaces.

## Studio components

Generated shadcn Base UI components live in `apps/dashboard/src/components/ui`.
A component that the public website also uses lives in `packages/ui`, and
Studio re-exports it from that directory. `packages/catalog` holds the plugin
cards, plugin page sections, and Widget gallery that Studio and the public
website share. These packages contain no requests, routes, or installation
state. Each application supplies its data, links, and actions.
Use them before writing equivalent markup in a page. Their current registry
implementation and rendered semantics are the source of truth. Keep these files
canonical; do not turn them into a Tilecast wrapper library.

### Component inventory

| Component family                                                                     | Use                                                                                                                       |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `Button`, `ButtonGroup`, `Toggle`, `ToggleGroup`                                     | Actions and compact, persistent modes or filters. Use real links for navigation.                                          |
| `Input`, `InputGroup`, `Textarea`, `Field`                                           | Labeled form entry, descriptions, and validation.                                                                         |
| `Select`, `Combobox`, `Checkbox`, `RadioGroup`, `Switch`, `Slider`                   | Choose controls by option count and interaction semantics.                                                                |
| `Tabs`, `Breadcrumb`, `Sidebar`, `Command`                                           | Same-page panels, route-aware workspace tabs, route hierarchy, primary navigation, and global search.                     |
| `Table`, `Item`, `Card`, `Empty`                                                     | Collection and resource composition. Use TanStack Table with shadcn Table only when the feature needs richer table state. |
| `Badge`, `Alert`, `Toast`, `Skeleton`, `Spinner`, `Progress`                         | Persistent state, contextual feedback, transient action results, and loading.                                             |
| `Tooltip`, `HoverCard`, `Popover`, `DropdownMenu`, `ContextMenu`, `Menubar`          | Short hints, supplemental previews, anchored forms, and command menus.                                                    |
| `Dialog`, `AlertDialog`, `Sheet`, `Drawer`                                           | Focused modal tasks, consequential confirmation, desktop detail, and swipeable narrow detail.                             |
| `Accordion`, `Collapsible`, `AspectRatio`, `Attachment`, `Avatar`, `Bubble`, `Chart` | Disclosures and media, identity, conversation, file, and data visualization compositions.                                 |

Page-specific helpers remain appropriate when they encode domain behavior, such
as Activity metrics, URL-backed report filters, layout canvases, timelines, and
previews. Keep those helpers out of `components/ui` unless they are actual
generated primitives.

#### Surface choice and overlay lifecycle

Choose the component that matches the content and task:

- `Tooltip` explains a control briefly; `HoverCard` adds a supplemental preview
  to a usable resource link.
- `Popover` holds interactive anchored content such as a filter form. It
  scrolls within the available viewport height. Keep the full-size calendar
  day targets on touch devices, even in a short viewport.
- `DropdownMenu` and `ContextMenu` hold commands, not arbitrary forms.
- `Dialog` handles a focused modal task; `AlertDialog` handles destructive or
  otherwise consequential confirmation.
- `Sheet` is the desktop contextual detail surface; `Drawer` is for narrow,
  swipeable contextual detail where that interaction helps.
- A `Drawer` on a narrow browser screen pushes the page back. `DrawerIndentShell`
  wraps the app once in `main.tsx`. Base UI writes the swipe progress to
  `--drawer-swipe-progress`, and `styles/drawer-indent.css` uses it to scale,
  lower, and round the page. A feature does not add this effect itself. The
  effect is off when the user prefers reduced motion, at desktop width, and
  inside the Tilecast native host.
- A bottom or side `Drawer` reserves the bottom safe area inside its content.
  Keep actions above the system navigation area.
- For a form or review that is a dialog or side sheet on a wide screen and a
  drawer on a phone, use `AdaptiveWorkflow` from `native-presentation`. Do not
  write a new switch between `Dialog`, `Sheet`, and `Drawer`. The same frame
  shows the workflow in a native iOS presentation.

Use the generated Base UI components for portal, focus, dismissal, and motion
behavior. Do not recreate those contracts with page CSS or a custom overlay
shell. Shared Dialog and AlertDialog geometry follows the visible viewport when
a software keyboard covers part of the layout viewport, without overriding
pinch zoom. Overlay transitions honor either the OS reduced-motion preference
or the Studio preference. Keep controlled detail payloads mounted through the
exit transition and clear them after `onOpenChangeComplete(false)`. Test nested menus and Selects in
the browser when an overlay workflow changes.

#### Authoring workspaces

The Playlist Editor, Content Picker, media uploader, Layout Editor, Schedule
Editor, and Data Source editor are composed from the generated components by these rules:

| Need                                        | Component                                                           |
| ------------------------------------------- | ------------------------------------------------------------------- |
| Ordered resource rows (timeline, list view) | `ItemGroup` and `Item`                                              |
| Visual media in a grid                      | `Card` with `AspectRatio` and one `Checkbox`                        |
| Related actions (Add, Undo/Redo)            | `ButtonGroup`                                                       |
| Related state (Grid/List)                   | `ToggleGroup`                                                       |
| Panels of one resource shown one at a time  | `Tabs` (picker Library/Upload, playlist details, Layout library)    |
| Row commands                                | A visible `DropdownMenu`, with `ContextMenu` as a supplement only   |
| Persistent desktop editor commands          | `Menubar` in the Layout Editor. The Playlist Editor does not use it |
| Files being uploaded                        | `Attachment` with `Progress`                                        |
| Result of a completed action                | `Toast`. Persistent problems stay in an inline `Alert`              |

- **Playlist Editor.** The header holds the name, one publication-state
  badge (Published, Unpublished changes, or Draft), Preview, Publish, and a
  More menu for details, history, duplicate, and delete. The Studio breadcrumb
  is the only way back to the list. A compact authoring bar sits above the
  timeline: Add content with Add Layout beside it, the playlist transition,
  and the fixed image duration. Timeline rows show a drag handle, position,
  media, name, one muted metadata line, the duration, and an overflow menu;
  badges appear only for an override or unavailable media. The overflow menu
  and the right-click menu use one semantic command set. Move commands use a
  single submenu; the context menu omits unavailable moves and shortcut hints. On desktop the
  timeline and the inspector scroll independently inside a viewport-height
  region, and the inspector pane exists only while an item is selected.
  Playlist details use General, Content source, and Usage tabs; History stays
  a separate surface.
- **List pages.** The header breadcrumb names the page, thus the page shows no
  second title and no introduction. The first row has the number of items and
  the primary action. The second row has the search, the filters, the sort
  order, and the view switch. On a phone, the primary action is beside the
  search. A page for one resource shows its name as the `h1`, one line of
  facts, and its actions.
- **Playlist library.** The grid uses `Card`. The list uses `Table` at desktop width
  and `Item` in a narrow workspace. A card shows the first item as the cover and
  the next items in a strip below it. Each tile is 16:9 and shows its item whole,
  thus items of different shapes do not change the card. A standard, published
  playlist has no badge.
- **Content Picker.** One `Dialog` holds Library and Upload tabs, so uploading
  never opens a second dialog. Each grid card or list row is a single checkbox
  whose label covers the entry, so clicking anywhere toggles it without
  nesting controls. The footer always shows the selection and the confirm
  action. Loading uses `Skeleton`, an empty result uses `Empty`, and a load
  failure uses `Alert` with a retry.
- **Media library.** The grid uses `Card`. The list uses `Table` at desktop width
  and `Item` in a narrow workspace. The title button covers the card. The
  checkbox and the menu are above it, thus no controls nest. Ready media has no
  badge. Only a state that is not normal has one. Portrait media is shown whole.
  During a selection, a toolbar replaces the page actions in the same row, and
  the library below does not move.
- **Uploads.** `MediaUploadPanel` is the one upload surface, hosted by the
  picker's Upload tab and by the standalone Upload media dialog. Each row maps
  Tilecast state onto `Attachment`: waiting to idle, transferring to
  uploading, inspection or encoding to processing, failure to error, and ready
  to done. A row stays processing until the server reports the asset ready or
  failed. Closing while a file is still transferring asks first.
- **Layout Editor.** The toolbar holds the Layout name, the `Menubar`, an
  Undo/Redo `ButtonGroup`, a passive save status, Preview, and Publish. Rename
  and History live in the File menu. Save state is status text, and only a
  failed save offers Retry. A revision conflict shows a persistent `Alert`.
  The desktop library, canvas, and inspector panes keep their sizes when the
  selection changes: the inspector shows Layout settings when nothing is
  selected. The inspector header is the name of the selected layer. The
  settings of its kind come first and do not fold. Position and size starts
  open. Appearance, spacing, live data, and the tap action start folded, and a
  folded section shows its value when that value is not the default. Each
  section heading has an icon before its text. The inspector does not repeat
  the commands of the selection toolbar.
- **Form builder.** The header follows the Playlist Editor: name, one
  publication-state badge, passive save status, Preview, Publish, and a More
  menu. Questions are `Card`s in one centered column, shown as submitters see
  them. Selecting a question edits it in place, and one question is open at a
  time. The type list is a `Popover` with a `Command`. Rarely used settings are
  in a `Collapsible` on desktop and in a `Drawer` on narrow screens. Each
  question has a drag handle. Its menu has the same moves, and Alt with an
  arrow key also moves it. Drafts save automatically. Publish is the only action that
  changes what submitters see.
- **Form responses.** The Responses tab and the Approvals inbox use one review
  layout. On a desktop, the list and the open response are side by side and fill
  the window. The decisions stay at the bottom of the response. On a narrow
  screen, the open response is a `Sheet`. The address contains the open
  response. Answers are text until the reviewer selects Edit answers. After a
  decision, the next response opens and gets the focus. The confirmation is a
  status line above the decisions, because a toast covers them. A final decision
  or a required note opens a `Dialog`. J and K move through the list.
- **Form settings.** The Settings tab shows who can submit and the review
  choice as `RadioGroup` choice cards. A change saves at once, and a
  `useConfirm` dialog comes first when responses would skip review. Each person
  has one role in a `Select`. The first Publish asks who can submit, then shows
  the link and the QR code. Customize steps replaces the tab content with the
  step editor. The editor lists the statuses of the form in four groups. One
  status is open at a time, and its buttons are in it. Problems and warnings
  are on the status that has them. Save steps is explicit, because a save can
  change what is on screens. A dialog first states the number of responses that
  start or stop being ready to use. A form with steps of its own never shows
  the review choice, so a preset cannot replace those steps.

- **Schedule Editor.** The editor is an immersive route (`immersiveEditor`)
  that uses the Studio editor header. The header holds the save state, Save
  changes (Create schedule for a new one), a Review button when the outcome has
  no pane of its own, and a More menu with Discard and Delete. Saving is
  explicit and never automatic, because a saved schedule can change what
  screens play. The Enabled switch is part of the draft and applies on Save; the
  editor has no second, immediate enable control. The form is one continuous
  document: Schedule, Presentation, Timing, Targets, and Conflict handling. It
  uses headings and `Separator`, not `Tabs`, `Card`, a wizard, or a sticky
  footer, because the sections are parts of one rule and an administrator
  checks them together. Exclusive choices that are saved with the schedule
  (Content or Display control, Weekly or One-time, the priority presets) are a
  `RadioGroup` of described choices; the seven weekdays are a multiple
  `ToggleGroup`. The optional date range and Conflict handling use
  `Collapsible`. Conflict handling stays folded at normal priority and opens
  itself only to show a problem. The selected Playlist or Layout is an `Item`
  with a separate Change button, and the picker loads the library only when it
  opens. Targets use a popup `Combobox` that groups Display Groups before
  screens, and the selected targets are rows of an `ItemGroup`. A persistent
  Outcome pane on the right (about 22 rem, not resizable) reads the draft back
  as What, When, Where, and Priority, then shows the server's next-run check.
  The same `ScheduleOutcomeContent` appears in a `Sheet` on a tablet and a
  `Drawer` on a phone, opened by Review, and only one of the three is mounted.
  The pane needs room, so the workspace measures itself rather than trusting the
  viewport: an open sidebar can leave a wide window with a narrow editor. The
  editor never works out recurrence or precedence in the browser. One
  aggregate server request (`POST /api/v1/schedules/preflight`) covers every
  targeted screen at the next occurrence. The pane keeps the last answer while
  a new one loads and marks it as checking, because an old green result must
  not read as current. The wording says "next run", never "no conflicts", since
  later runs can differ. A check that fails never blocks Save, but a check that
  finds screens that cannot run display control does.

- **Data Source editor.** All Data Source types use one frame,
  `DataSourceWorkspace`, on an immersive route. A type supplies its settings
  and, if it has them, its data. The frame owns the header, the name and
  description, Save, and the unsaved-changes warning. The header holds Back,
  Used by, the save state, Save, and a More menu with Use in a Widget,
  Duplicate, Discard, and Delete. From 1024 px, the data is on the left and the
  settings are on the right, and the user can resize the two panes. Below
  1024 px, Setup and Data are `Tabs`. A type with no data pane uses one
  centered column. The setup steps for a new source are in a closed
  `Collapsible`. Settings are in `SettingsSection` groups, in the order an author
  uses them: Connection, Fields, and What to show. Fields and What to show appear
  after there is data to read. Settings that most sources do not change are in
  More options, which starts open only when a filter is set. Do not add a setting
  outside More options unless most authors must answer it. Save stays available
  when the name is empty, and then moves focus to the name and shows the error.
  `useLivePreview` reads the source when its connection is complete and again
  after an edit settles. It keeps the last result while a new one loads and
  dims that result if the read fails. `ManualTableGrid` is the editor for typed
  rows. Its cells are the fields, a column heading opens the settings of the
  column, and a value that does not match the column type stays visible, is
  marked invalid, and blocks Save. `useDataSourceDraft` keeps automatic
  adjustments, such as regional defaults and a detected field mapping, apart
  from edits. An adjustment can be saved, but it does not cause the
  unsaved-changes warning. In a Widget or Layout editor, the same settings
  show in one column with Save at the bottom.

Page CSS in these workspaces is limited to what the components do not own:
canvas geometry, guides, resize handles, placement outlines, and preview
rendering. Toolbars, pane headings, tabs, lists, and empty states use the
generated components and utility classes.

`Carousel` has no current consumer: snapshot history is easier to scan as a
grid. `Direction` remains uninstalled because Tilecast has no established RTL
product requirement.

#### Reporting primitives

A `MetricTile` states one figure. Its delta requires a `comparisonLabel`,
because a change with no stated period is not interpretable, and it takes a
`direction` so a rise is toned by whether rising is good news rather than by its
sign. A metric with no better or worse direction reports movement without a
success or danger tone. Set `to` when the metric has underlying records that users can open.

The `hint` states the measurement's scope. A tile
without one invites the reader to assume the selected date range applies, so say
"Right now, not over the range" wherever that is true.

A `MetricTile` in its default form is a bordered box, which is right on its own
in a grid. Place several figures inside one `Card` with `variant="plain"`, which
drops the border and padding and keeps the hint, the delta, and the link. Nesting
bordered tiles inside a bordered card would say each figure is a separate
section when they answer one question.

**Absent data reads as absent.** A metric with no data shows "No data", never
zero. Zero is a measurement: a compliance figure of 0% claims every expected
play was missed, when in fact none was expected. The same applies to a mean time
to recover with nothing to average.

**Overlapping and partitioning counts are separated visually.** The fleet-health
row places Online apart from the four states beside it, with a rule between,
because Online overlaps the others while healthy, impaired, offline and
unmeasured partition the fleet. Five identical tiles in a row would imply five
comparable slices.

**A drill-down must select exactly what the number counted.** Build every link
through the Activity link helper so the reader's date range and applicable
filters survive, and so a filter the destination cannot apply is dropped rather
than carried. A link that opens a differently-filtered report is worse than no
link, because it silently contradicts the figure just read.

**Excluded quantities stay visible.** List quantities excluded from a metric denominator, such as emergency-overridden
or intentionally stopped playback, beside the metric.

**Severity lives on a rail, not only in color.** Timeline rows carry severity
as a left border alongside their badge text, so a failure is findable while
scrolling and legible without color vision.

**Status language distinguishes ongoing from finished.** An incident still
failing reads "Ongoing for 40m". One that recovered reads "Lasted 40m".
Recovered items are grouped apart from failing ones and never described as
still failing.

Long-format reporting tables use a header row on the same grid and collapse to
two columns on narrow viewports. Prefer a table when the reader needs exact
operational figures. Use the generated Chart composition when a plotted trend
helps reveal change over time; keep status fills in the visualization token
family and expose labels, thresholds, and missing data in an accessible form.

A `FilterBar` renders from filter definitions rather than hand-placed controls,
and reflects every active filter except the search field as a removable chip, so
a narrowed result set never reads as an empty one. Filter state belongs in the
URL through `useUrlFilters`, which leaves parameters it does not own untouched.
A filtered report that cannot be reloaded or shared is not finished.

`resolveTimeRange` returns the selected bounds together with the equally long
window immediately before them. It returns no comparison window for a custom
range missing a bound, where the length to step back by would be arbitrary.

### Primary navigation

The inset Studio sidebar uses static groups: Screens (Fleet, Display Groups),
Content (Media, Widgets, Data Sources), Presentations (Playlists,
Layouts, Campaigns), and Operations (Schedules, Plugins). Group labels are not
routes or controls. Every destination is a real link and remains visible while
the sidebar is open. Overview stays above the groups; Activity, capability-
gated Approvals, and Settings sit at the bottom of SidebarContent. NavUser
alone occupies SidebarFooter. The desktop sidebar hides off-canvas and mobile
uses the Sidebar Sheet behavior. Do not add category disclosure state or
duplicate these route links with workspace bars on the same pages. Fleet and
Archive are the exception: Archive is a screen-inventory view at
`/screens/archive`, reached through the route-aware Fleet/Archive Tabs within
the shared Screens workspace. Same-resource tabs, such as Screen detail views,
remain distinct.

### Persistent Studio header

Authenticated Studio routes use one persistent 56px utility header above page
content. It contains three stable regions:

- The left region renders breadcrumbs from the route hierarchy. A top-level
  route shows one semibold current-page label; a single breadcrumb is not an
  empty state. Detail routes link muted ancestors and render the entity name
  as the unlinked current page. Breadcrumbs come only from route `handle`
  entries in `App.tsx`: every authenticated Studio route declares a
  `breadcrumb`, and a detail route that names an entity declares a `resource`
  so the header can resolve the name. Pages never render their own
  breadcrumbs. Page headings remain `h1` elements. Breadcrumbs are navigation,
  not headings.
- Below the `md` breakpoint, the header shows the current page and a Back link
  to its parent. A page does not show a second link to the same parent at this
  width. If the parent only redirects, set `breadcrumbRedirects` in its route
  `handle`, and the header does not show the link.
- An editor puts its Back control in the `back` slot of `EditorHeaderPortal`.
  Below the `sm` breakpoint, an editor header shows Back, the title, and the
  controls of the editor. It does not show navigation, search, or
  notifications.
- The center region opens global search with `Command+K` on Apple platforms or
  `Control+K` elsewhere. The implemented search providers cover Studio route
  destinations, settings sections, and screen names. Additional entity
  providers may extend this registry without changing the palette interaction.
- The right region contains active-alert notifications. Screen alerts link to
  screen details. Failed Player update deployments link to Player update
  settings. Page-level actions such as Pair screen and Create belong to each
  page header, not the persistent header.

The header is composed from the generated Breadcrumb, Button, Kbd, Popover, and
Item components. Every icon-only control requires an accessible name. The palette supports arrow-key selection, Enter
to navigate, and Escape to close. The global shortcut must not override text
entry inside a dialog.

### Buttons and actions

Use one primary action per local decision area. Secondary actions are bordered
alternatives. Quiet actions reduce visual weight. Danger actions communicate a
destructive consequence. Icon buttons are reserved for familiar actions where
space is constrained and always require an accessible label.

Default buttons are 32 px high and small (`sm`) buttons are 28 px high. Loading
preserves the label's width, exposes busy state, and disables repeat activation.
Disabled controls use a not-allowed cursor, but a disabled state must not be the
only explanation of why an action is unavailable.

Primary buttons use the Nova `primary` fill and `primary-foreground` text.
Outline buttons use the Nova border on the background surface, and ghost
buttons change only to the `accent` fill on hover. Links that act as buttons
use `buttonVariants` rather than hand-copied classes. Underlines belong to inline
text links, never button labels. Use at most one primary action per decision
region.

A destructive action remains visually restrained until the final confirmation.
The confirmation names the object and consequence. “Cancel” is not destructive
and does not receive danger styling.

### Overflow and context actions

Use `ActionMenuButton` for visible object actions. Use `ActionContextMenu` as an
accelerator on the corresponding resource row or card. Define the semantic
command set once. Dropdown and context menus may present that set differently
according to the interaction surface. Both consume `StudioActionGroup[]`;
plugins import that model and both components from `@tilecast/studio`.
Keep the visible menu for important object actions. The context menu is supplemental.
Phone-width touch and touch-only devices use the swipeable action drawer;
wider hybrid devices with a precise hovering pointer use an anchored menu
with coarse-pointer-sized targets. Menu labels wrap instead of clipping, and
menus respect the available collision width.

The trigger is a three-dot icon by default. For a labeled trigger, such as
"Organize" or the arrow half of a split button, put the visible content in
`children`. The visible text is then the accessible name, and `label` names
the menu and the drawer. Do not write a new `DropdownMenu` for commands. Keep
`DropdownMenu` for radio and checkbox choices, such as sort and view menus.

Context menus hide disabled and unavailable commands. Visible menus can keep
meaningful disabled commands for discoverability. Shortcut hints appear only in
visible dropdowns. A `StudioSubmenu` contains commands, never another submenu.
Empty groups and submenus disappear after filtering. Stable IDs never come from
translated labels. Unknown semantic icon tokens render text only.

Keep `label` as the localized accessible action label. Use the optional `title`
for a resource name only when it helps identify the target. Do not add redundant
headers to every menu.

Keep menus short and relevant to the target. Put common actions first. Separate
related groups. Limit nesting to one submenu level. Put destructive actions last
with the destructive variant. Use consistent labels and useful icons in a group.
Base UI owns opening, positioning, focus, keyboard navigation, and dismissal.
The shared trigger prevents macOS Control-click from activating a nested control.
Windows and Linux Control-click keep their normal activation behavior.

Keep overflow buttons visible on touch and keyboard surfaces. A desktop hover
treatment must also respond to keyboard focus and coarse pointers without layout
shift. During an existing batch selection, show the selected count, applicable
batch actions, and an exit path. Suppress conflicting individual row commands.
Do not introduce selection where the workflow does not require it.

Editor menus track Base UI `onOpenChange` state. Do not infer open state from
styling classes. Menu keys must not also move, delete, or save canvas objects.
Preserve pointer and keyboard reorder paths. A non-drag pointer action must reach
the same order as dragging. Failed persistence must restore order and usable focus.

### Forms and selection

Labels sit above controls. Supporting text follows the label. Validation follows
the control. Required state must be available to assistive technology, not only
shown as an asterisk. Errors identify the problem and, when known, how to fix
it.

Controls are the generated Base Nova components. Their height, radius, surface,
border, placeholder, disabled treatment, focus ring, and dark-mode fill come
from the component itself. Global element selectors such as `input`, `select`,
or `textarea` must not style them: unlayered CSS outranks Tailwind utilities
and silently replaces the Nova treatment. Use the control that matches the
data:

- checkbox for an independent choice.
- switch for an immediate enabled/disabled setting.
- radio group or toggle group for a small set whose alternatives should
  remain visible.
- Select for a longer closed set, and
- text input only when free entry is genuinely allowed.

Compose Select canonically. Pass the options to `items` on `Select` and render
a bare `<SelectValue />`. Without `items`, `SelectValue` shows the raw value,
such as an ID. Do not render the selected label yourself.

List and filter toolbars follow the same rules everywhere:

- Search uses `DashboardSearch`: an `InputGroup` with a leading search icon
  and, when there is text, a clear `InputGroupButton` in an inline-end addon.
- Each `SelectTrigger` gets an intentional width at the call site, sized to
  its longest option, because the popup takes the trigger's width. Use
  `max-sm:flex-1` so filters share a row evenly on phones. Never widen the
  generated Select globally for one toolbar.
- Controls in one toolbar share the default 32 px height. Do not mix `sm`
  controls into a default-height row.
- Grid and list view switches are outline toggle groups with `spacing={0}`.
- The toolbar itself wraps with flex utilities and needs no page CSS.

Settings translate bytes, durations, weekdays, enums, colors, and Android
package lists at the UI boundary without changing stored values.

When the window is 850 px wide or less, `/settings` is a list of the sections
that the account can open. A wider window shows the section column and opens the
first section. Studio keeps unsaved organization settings when the user moves
to a different section, and shows an "Unsaved" badge on the changed section.
Studio gives a warning before the user leaves Settings with unsaved changes.

### Status and feedback

Every status includes readable text. Use `Badge` when a compact contained label
helps; plain text or an `Item` description is often enough. Translate raw
internal values into user-facing language.

Use `Alert` for information that must remain visible in context, including load
failures, security warnings, and operations that need attention. Use `Toast` for
brief feedback after a user action; do not use it for persistent failures,
validation, or active incidents.

Use `Empty` only after loading succeeds and the result is genuinely empty.
Permission denial, network failure, and processing failure are separate states.
`Skeleton` preserves structure while loading; `Spinner` represents
indeterminate work. Neither replaces explanatory text when a wait may be long.

### Panels, tables, and dialogs

Panels group genuinely separate concepts. Within a panel, use spacing, headings,
rows, and dividers instead of one card per field.

Use generated `Table` primitives for semantic tables. Feature-rich tables use
TanStack Table with those primitives; do not create a universal table wrapper.
Keep headers meaningful, contain horizontal overflow, and preserve readable
structure on narrow screens. Use `Item` for resource/action rows that are not
tabular.

Borders have three weights and they are not interchangeable. `--tc-border-default`
outlines a panel, a control, or a table against the page. `--tc-border-subtle`
divides rows and regions _inside_ a container that already carries a default
border, so a list does not read as a stack of boxes. `--tc-border-strong` marks
a deliberate emphasis such as a selected boundary. Because the subtle weight is
derived from the theme's own border and surface, it needs no per-theme copy.

`Dialog` is for a bounded task that needs attention before returning to the
page. Give it a specific title, a visible close action, and an unambiguous
primary action. Use `AlertDialog` for destructive confirmation and unsaved-work
decisions. Avoid stacking dialogs; let the generated components handle focus,
dismissal, and nested popup behavior.

The shared Dialog bounds its height to the dynamic viewport and scrolls when
content exceeds it. Split-pane and fullscreen dialogs can explicitly own their
scrolling instead. Reserve inline-end room in the header for the close button,
including its larger coarse-pointer target. A collapsed offcanvas sidebar is
inert, and its mobile Sheet closes after navigation commits.

Use matching foreground/background tokens for controls and status text,
including on previews. Artwork placeholders on dark canvases
need fixed inverse colors independent of the Studio theme. Keep editor
selection outlines and resize targets in a separate, non-captured overlay above
all artwork layers: canvas clipping and placement opacity must not affect them.

### Icons and logos

Icons clarify familiar actions and states. They do not replace necessary text.
Use the existing Lucide icon vocabulary in Studio. Keep stroke weight and size
consistent within a control group. Do not assign a unique icon to every field or
use an unlabeled icon for an unfamiliar operation.

The Tilecast logo is the tile mark and the `tilecast` wordmark. The mark is
three stacked, slanted tiles. The logo has one color.

- `.github/logos/tilecast-logo-black.svg` is the logo for light surfaces.
- `.github/logos/tilecast-logo-white.svg` is the logo for dark surfaces.
- `.github/logos/animated/` has looping logo and mark animations for loading
  and startup screens. See its [README](../.github/logos/animated/README.md) for file selection.
- `.github/logos/tilecast-edge-mark-black.svg` and
  `.github/logos/tilecast-edge-mark-white.svg` are the Tilecast Edge mark. The
  mark is one slanted tile with a separate outer edge. Use it only for Tilecast
  Edge.
- In Studio, the logo components use the current text color.
- Application icons show the mark only, in light color on the signal
  background. The documentation favicon shows the mark in white on black.
- Studio and Browser Player have two favicons. `favicon.png` shows the white
  mark on a rounded black tile with transparent corners, for a light browser
  interface. `favicon-dark.png` shows the white mark on transparency, for a
  dark browser interface. Safari puts a light backing behind a dark favicon
  on a dark tab bar, and browsers do not all obey `media` on icon links. A
  script therefore sets the icon from `prefers-color-scheme` and follows
  changes. `scripts/generate-favicons.mjs` writes both files. Vite adds a
  content hash to the production icon file names so that an updated image has
  a new URL.

Do not redraw, distort, or recolor the logo per page.

### Sign-in background

The built-in sign-in background has two independent layers:

1. A CSS radial gradient (`--login-backdrop` in
   `apps/dashboard/src/styles.css`). Its center, radius, and color stops are
   fitted to the rendered pixels of the Blender backdrop. Its geometry is the
   16:9 render scaled to cover the viewport, so all aspect ratios show the
   same glow. A fine inline SVG noise layer, overlay-blended, prevents
   banding. It does not change the average color.
2. The three glass panels, `apps/dashboard/src/assets/login-glass.webp`. This
   is a WebP image with a transparent background. Studio places it on the
   right of desktop layouts. Phones and short landscape windows do not show
   it and do not download it.

While the sign-in page shows, the document root also carries the gradient,
the page sets `viewport-fit=cover`, and `theme-color` matches the gradient.
Thus the backdrop fills the Safari safe areas and the area behind its
toolbars. The page pads its content by the safe-area insets. When the page
closes, Studio restores the root background, the viewport, and
`theme-color`.

`apps/server/internal/httpapi/assets/login-background.py` renders both
images from one Blender scene. `LAYER=glass` renders the panels on a
transparent background. The backdrop stays invisible to the camera but the
glass reflects and refracts it. `LAYER=composite` renders the full-frame
image that `GET /api/v1/auth/background` serves when no custom background is
set. The commands are in the script header. If you change the scene, render
both layers again and fit the gradient again.

An administrator's custom background replaces both layers. If the custom
image does not load, Studio shows the built-in layers.

## Player interface

Player is a fullscreen appliance interface, not a television version of
Studio. Its theme is dark, high-contrast, and intentionally small in scope.
Dynamic Material colors are disabled so device or launcher preferences cannot
change operational meaning.

Player supplies dark navy surfaces, TV typography, shared dimensions, logo
colors, and focus-aware filled and outlined buttons. Every remote action must:

- be reachable in a logical D-pad sequence.
- show a strong Signal Blue focus outline.
- retain at least a 52 dp control height.
- provide a small scale cue that remains stable at viewing distance, and
- remain operable without touch, mouse, or color perception.

Motion is restrained and state-driven. Focus must not cause surrounding layout
to jump. Normal Player UI never displays raw exceptions, internal IDs, debug
JSON, credentials, or development placeholders.

Organization-controlled Player background, text, logo, fallback messages, and
footer use validated settings with safe Tilecast defaults. Organization colors
must not weaken emergency readability, remote focus, or system-state contrast.

## Content and language

Tilecast speaks plainly and operationally. Prefer short sentences, concrete
nouns, active verbs, and the terminology already used by the product.

| Context                 | Rule                                                          | Example                                        |
| ----------------------- | ------------------------------------------------------------- | ---------------------------------------------- |
| Page and section titles | Name the object or task. use sentence case                    | “Player updates”                               |
| Buttons                 | Start with a specific verb. name the result when useful       | “Pair screen”, “Save changes”                  |
| Labels                  | Name the value, not an instruction to the user                | “Server address”                               |
| Supporting text         | Explain consequence, format, or scope                         | “Applies after the player reconnects.”         |
| Status                  | Translate internal state into concise human language          | “Waiting” instead of `queued`                  |
| Error                   | State what failed and the next useful action                  | “Upload failed. Check the file and try again.” |
| Confirmation            | Name the affected object and irreversible consequence         | “Revoke Lobby display credential?”             |
| Empty state             | Explain why the area is empty and offer the next valid action | “No screens are paired.”                       |
| Loading                 | Name the object or operation                                  | “Loading player status…”                       |

Do not use “Are you sure?” without naming the consequence. Avoid “successfully”
when the completed action is already clear. Do not blame the user, expose stack
traces, or turn a server error code into visible copy.

Format dates and times with the user's locale and include timezone context when
the schedule or event can be ambiguous. Present durations and storage in human
units while preserving exact values where operationally useful. Versions and
technical identifiers use technical typography. Secrets, full credentials,
poll tokens, and enrollment tokens must never appear in UI copy, examples,
screenshots, or logs.

## Accessibility

WCAG AA is the minimum contrast target for normal text and controls. In
addition:

- keep keyboard and D-pad focus visible at all times.
- preserve logical document, reading, and focus order.
- associate labels, descriptions, validation, and switch state semantically.
- pair status color with text and an icon or dot.
- honor reduced-motion preferences.
- keep standalone pointer targets at least 24 × 24 CSS px, subject to the
  documented WCAG 2.2 exceptions. Do not use an exception to hide a critical action.
- retain at least 36 × 36 CSS px for shared buttons, selectors, and tabs when
  `any-pointer: coarse` matches. Keep menu items at least 36 px high in that mode.
  The icon keeps its normal size. Verify both density modes.
- keep Player controls at least 52 dp high.
- supply accessible names for icon-only controls.
- announce urgent errors assertively and routine updates politely.
- avoid organization colors where they could weaken Studio or emergency
  readability, and
- verify zoom, narrow screens, text expansion, and contained overflow.
- move focus to the new content when a control opens content that replaces
  it, and return focus to the control when that content closes.
- use one `main` landmark on a page. The Studio shell supplies it.

The light `muted-foreground` and `destructive` tokens keep 4.5:1 for small
text on the muted, sidebar, and selected surfaces and on the 10% and 15%
destructive tints. Do not put muted text on a darker surface without a new
contrast check. The accessibility tests in [Testing](testing.md#accessibility-tests)
find these failures.

Accessibility behavior is part of a component's contract, not a final review
step.

## Contributor checklists

### New or changed Studio UI

- [ ] Uses semantic or component tokens instead of raw values.
- [ ] Uses shared React primitives where an implemented primitive exists.
- [ ] Does not describe a Proposed or Page-specific pattern as shared.
- [ ] Shows loading, empty, error, disabled, and success states that can actually
      occur.
- [ ] Keeps the primary action clear and destructive consequences explicit.
- [ ] Works in light, dark, and system appearance.
- [ ] Works in comfortable and compact density.
- [ ] Preserves keyboard access, visible focus, labels, and announcements.
- [ ] Adapts deliberately to narrow screens and contains table overflow.
- [ ] Respects reduced motion and avoids hover-only operations.
- [ ] Uses real product state and does not fabricate future capability.

### New or changed Player UI

- [ ] Uses the native Signal theme rather than copied Studio CSS values.
- [ ] Works entirely with D-pad focus and remote activation.
- [ ] Keeps controls at least 52 dp high with a visible focus outline.
- [ ] Remains legible at TV viewing distance and does not use Studio-scale type.
- [ ] Preserves state-machine truth and does not expose raw diagnostics or
      credentials.
- [ ] Uses organization branding only through validated Player settings.
- [ ] Has a safe narrow/overscan layout and restrained state-driven motion.
- [ ] Is verified on the supported emulator or device when behavior depends on
      focus, launcher, WebView, or platform rendering.

### Review before merging

- [ ] Token, component, and terminology claims match their source files.
- [ ] Status meaning is not encoded by color alone.
- [ ] Automated formatting, lint, and relevant tests pass.
- [ ] Visual review covers themes, density, responsive layout, and focus.
- [ ] Documentation is updated with the implementation and does not promise
      unfinished work.

## Correct and incorrect use

**Correct:** a white or navy bordered panel with one section heading, compact
rows, a blue primary action, an inline textual status, and a clear narrow-screen
layout.

**Incorrect:** one rounded card per field, a gradient header, amber warnings,
organization-colored focus rings, unlabeled icon actions, fabricated metrics,
or a subtle TV focus state that disappears at viewing distance.

## Contextual Studio guidance

Use a shared Alert for a pairing advisory or a contextual tip. Do not put a
second dialog over a pairing review. Use a Card with Item rows for recommendations
on Overview. Use the existing empty states and confirmation dialogs for the
actions themselves. Recommendations must use a successful domain query and
the account's capabilities. A hint cannot establish a Player's compatibility.
Dismissals are account-scoped local preferences. A changed affected set or
release can show the recommendation again. A dismissal never changes Server
policy or the underlying operational state.
