# Installable built-in plugins

Tilecast plugins are release-owned optional capabilities. Installing one activates code that ships with the Tilecast release; it does not download executable code. This release offers Bell Schedule, Countdown Bar, Emergency Alerts, Forms, Now Serving, Planning Center, Room Sign, and Square Menu Board.

## Catalog, installation, and removal

The catalog at `GET /api/v1/plugins` lists the plugins available in this release. Each definition has a stable ID, a version, requirements, and capabilities. Installation state is stored in `plugin_installations`; configuration stays in the plugin's own tables. Installation is the runtime gate: uninstalled plugins contribute no manifest entries or background work.

The plugin store at `GET /api/v1/plugin-store` is the normalized discovery surface for **Included**, **Marketplace**, and **Custom** entries. Included entries wrap release-owned bundled plugins. Marketplace and Custom entries describe separately installed extension packages and follow the package trust pipeline. `GET /api/v1/plugin-store/{packageId}` returns one normalized entry. An Included entry may carry an `included` block with its publisher, long description, and artwork paths from `tilecast.store.json` (see [Plugin API](plugin-api.md#plugin-store-presentation)). Store presentation metadata never changes identity, trust, or runtime permissions. See [Extension packages](packages.md) and [Marketplace](marketplace.md).

| Plugin           | Configured                         | Active                        | Instances   |
| ---------------- | ---------------------------------- | ----------------------------- | ----------- |
| Countdown Bar    | At least one instance              | At least one enabled instance | Bars        |
| Forms            | At least one form                  | At least one form             | Forms       |
| Emergency Alerts | Areas or zones chosen, or any rule | Monitoring switched on        | Alert rules |

Owners and Administrators install with `POST /api/v1/plugins/{pluginId}/install` and remove with `DELETE /api/v1/plugins/{pluginId}/installation`, using a session and CSRF token. Installation returns `201` initially and `200` when repeated. Removal is idempotent and never deletes plugin data. Active resources may block removal with `409 plugin_in_use` and a resolution in `error.details`: delete, disable, or wait. Countdown Bar is blocked while instances exist; Forms while undeleted forms exist; Emergency Alerts while monitoring, rules, or activations remain. Configuration mutations require installation and otherwise return `409 plugin_not_installed`.

Studio shows installed plugins on the **Installed** view and offers the store on the **Explore** view (`/plugins/store`), with one detail page per entry (`/plugins/store/{packageId}`). The detail page uses one layout for included, Marketplace, and custom entries. It has a hero, optional screenshots, main sections, and a sticky sidebar on wide viewports. The screenshot and Featured carousels support horizontal trackpad scrolling. Vertical scrolling moves the page. A narrow viewport shows one column with the package status directly below the hero. Install and update reviews open in a dialog on wide viewports and in a drawer on narrow viewports. Package management holds rollback, and a separate danger zone holds removal. A Studio UI frame reports the height it wants over its bridge port, and Studio clamps it. See [Extension packages](packages.md). Older `?add=<id>` links redirect to the store. Opening an uninstalled supported plugin page shows its installation gate. A retired installation is labeled **Plugins removed from Tilecast**. A user with `plugins.manage` can remove its installation record there. This does not delete the old data.

### Retired installations and compatibility

Brand Bug / Watermark (`brand_bug`) and Noise Meter (`noise_meter`) are retired. Neither can be installed, configured, rendered by the shared Player runtime, or projected into new manifests. Older `plugin_installations` rows remain inert and distinct from unknown plugins that might come from a newer Tilecast release. Removing a retired row preserves its historical tables and data. Shipped migration `00102_plugin_installations.sql` remains unchanged; its old backfill rule is historical, not current plugin availability.

Already-deployed Players may retain cached manifests with `brand_bug` or `noise_meter` entries. The runtime ignores those entries without disturbing supported plugins. Older Linux and Edge Players may still send a `noiseMeter` heartbeat field; the server accepts and ignores it, without storing history or changing status. Edge's native microphone and capture code is removed; its session bridge remains only as a session holder.

### Unknown installations and backups

A database restored from a newer release may name a plugin this release does not know. Startup succeeds; the row is kept and listed under `unsupportedInstallations`, and no code runs for it. An administrator can remove that row without deleting unknown plugin data. Full backups include installation rows and old plugin tables.

## Forms

Forms collects submissions, applies review and approval workflows, and exposes approved records to Widgets and Layout bindings. Once Forms is installed, operators create and manage forms at **Plugins → Forms**. Submitters continue to use **My Forms** (`/forms`), and reviewers use the Forms Approvals inbox (`/approvals`); both are plugin-owned Studio routes outside the management subtree.

A manager starts a form from a blank form or from a template in Studio (`/plugins/forms/new`). The first edit creates the form, and Studio then saves each edit to the draft. A new form is an unpublished draft. A manager publishes it to accept submissions, and can open it to every account instead of granting access to each user. A published field can be removed unless a Widget, a Layout, or a saved view uses it. See [Form Data Sources](api.md#form-data-sources) for the exact rules.

Forms remains a typed Data Source provider in the internal content contract because its approved records are reusable signage data. That implementation detail does not make a form an external data connection: the provider contribution hides Forms from the Data Sources library and creation gallery, and legacy `/data-sources/...` form links redirect to the canonical `/plugins/forms/...` routes through that same generic metadata.

Forms does not add a Player plugin manifest entry. Its published views flow through the ordinary authenticated Data Source projection used by Widgets and Layout bindings.

## Dependency Explorer is a system tool

Dependency Explorer is not a plugin: it has no installation and no instances, and projects nothing to Players. It lives at **Settings → System tools → Dependency Explorer** (`/settings/dependency-graph`); the old `/plugins/dependency-graph` address redirects there. Its API remains at `GET /api/v1/plugins/dependency-graph` for now. Because it is a spatial tool, Settings gives it the full content width and moves the section list into a **Settings sections** Sheet; every other section keeps the permanent section column.

It maps Data Sources, media, Widgets, Layouts, playlists, Campaigns, schedules, sync groups, and screens. Edges point from a dependency to its consumer. Following them forward answers where a change can appear; following them backward answers what feeds a presentation or screen. Every resource links to its canonical Studio surface.

Widget Data Source edges use the release definition catalog, as playback projection does.
The reader follows declared Data Source fields in nested repeating groups and App source ownership.
It excludes deleted sources, deleted Widgets, duplicate references, and IDs in ordinary text fields.
Legacy Widgets retain their `dataSourceId` playback contract.

The explorer uses progressive disclosure so it stays readable with hundreds or thousands of resources:

- **Overview.** With nothing selected it draws one node per resource type, with its count, in three labelled stages — Sources (Data Sources, Widgets, media), Presentations (Layouts, playlists, Campaigns), and Delivery (schedules, Display Groups, screens) — and one edge per type pair. Selecting a type highlights its edges with their relationship counts and lists its resources in the inspector without adding them to the graph.
- **Search is navigation.** The resource search groups matches by type. Choosing one makes it the root.
- **Focus.** The root sits in the centre column; direct dependencies are one column to its left, their dependencies two, and consumers likewise to the right. Direction (Dependencies, Both, Consumers) and depth (1, 2, or 3 hops, or All) re-derive and re-lay out the visible graph; the defaults are Both and 2 hops. Zoom and Fit act on the visible graph only.
- **Large fan-out.** When one visible node connects to eight or more leaf resources of one type — screens that consume nothing further, or media that depend on nothing — and nothing else visible connects to them, they appear as one node such as “30 screens”. Selecting it lists them in the inspector, where **Show on graph** expands them. Resources that lead further, or that another visible node also reaches, are never grouped.
- **Inspector.** On desktop it is a resizable pane beside the graph; on narrow screens it opens in a Sheet. It shows the selected resource's type, an Open resource link, total dependency and consumer counts, and its direct dependencies and consumers with their relationships. Selecting a row makes that resource the root.

The query string carries the view, so a focused view can be shared and browser Back and Forward move between views: `?node=<type>:<id>` selects the root, `direction` and `depth` appear only when they differ from the defaults, and `?type=<type>` browses a type from the overview. A missing or unknown node falls back to the overview.

The graph uses the same stored dependency records and assignment tables as playback and the existing “Used by” panels. Deleted content, deleted groups and schedules, and archived screens are excluded. A screen-scoped account sees only the screen nodes and screen-targeting edges allowed by the same scope used for the Screens list; the shared content library remains organization-wide.

## Countdown Bar

Countdown Bar was the first built-in plugin. It is a [Plugin Manifest API 3](plugin-api-v3.md) plugin. The host stores its instances and generates its routes and its Studio pages from its manifest. The plugin judges the countdown rules and projects one instance to Player state. It keeps the [Plugin API v2](plugin-api-v2.md) Player contribution: a Player that reports `plugin.host@2` receives each instance as `plugin_state`, and every other Player receives the same instance as a `countdown_bar@1` entry. One Shared Runtime implementation draws both. It has two visual contributions on the `scheduled` tier: the bar in `strip.bottom` and the confetti in `overlay`. An installation can create multiple instances, each with its own name, message, schedule, lead time, optional completion text and confetti, display mode, height, horizontal padding, text size, an optional organization font, background countdown, urgency stages, enabled state, priority, and targets.

Weekly instances use an IANA timezone, a wall-clock target time, and one or more days where Sunday is `0` and Saturday is `6`. One-time instances use an absolute RFC 3339 target. A bar is active from its configured lead time until the target. When completion text is configured, it replaces the countdown message and value for one minute after the target; otherwise the bar hides at zero. Optional confetti falls from the top for several seconds when the selected countdown reaches zero, independently of whether completion text keeps the bar visible. Reduced-motion settings suppress the effect where the platform exposes that preference. If active instances overlap, the Player shows the highest priority instance, then the earliest target, then the stable instance ID.

Targets are one of:

- all active screens;
- one or more individual screens;
- one or more sync groups; or
- one or more locations.

### Font

An instance can name a family from the [organization font library](fonts.md) in `fontId`. A Player that reports `plugin.host@2` and `player.fonts@1` receives the family with the instance state, downloads its face files as verified offline resources, and draws the bar with it. A Player without these keeps the Player's own face, and so does a Player that cannot load the font. The Plugin API 1 entry never carries `fontId`. Countdown Bar records its use through `Host.Fonts`, so the library refuses to remove a family that an instance uses.

### Background countdown

`progressFill` controls the bar's background. `none` leaves it plain. `drain` tints the whole bar when the lead window opens and retreats the tint leftward as the target approaches, so the bar holds only its background colour at zero — the elapsed share of the lead window, read as a shrinking block rather than a number. While completion text shows, the fill stays empty.

The fill is a share of the configured lead time, not of a fixed span: a fifteen-minute lead empties over fifteen minutes and a two-minute lead over two. Players animate between the once-a-second steps, which smooths the sweep without implying a finer clock than the Player has, and honour a reduced-motion preference where the platform exposes one.

`progressFill` is optional on the wire. An omitted value is stored as `none`, and a Player released before the field existed ignores the key and draws the bar exactly as before.

### Text fit

`contentPadding` is the percentage of the bar width reserved on both the left and right. It defaults to `4`; lowering it toward `0` lets text use more of the bar. `textScale` multiplies the height-derived type size and defaults to `100`. Studio accepts padding from 0–40 percent and text size from 25–500 percent. Players clamp both values defensively, and older manifests that omit them retain the original appearance.

### Urgency stages

Urgency stages are opt-in per instance. For the default fifteen-minute lead window, they enter **Starting soon** five minutes before the target with an orange bar, enter **Urgent** at 60 seconds with a red bar, and pulse in the final ten seconds. A new instance starts with 5 minutes, 60 seconds, and 10 seconds. The thresholds do not follow changes to the lead window. Studio and the Server require the thresholds to remain ordered: starting soon, urgent, then pulse. During the pulse stage, the bar height and text grow by 25 percent. At zero the bar returns to its configured height and text size while completion text is visible, or disappears immediately when no completion text is configured. Players suppress the pulse animation when the platform exposes a reduced-motion preference.

Changing an instance increments the manifest revision of the screens that the instance reached before the change and the screens that it reaches after it. The next authenticated manifest contains only enabled instances that apply to that screen. An instance that moves from one target to another revises both sets.

### Revisions and compatibility

An update must send `expectedRevision`, the revision of the instance that the caller read. A stale revision answers `409 plugin_instance_revision_conflict` and changes nothing. A request without it answers `428 expected_revision_required`. Studio shows a conflict message and keeps the person's edits on screen until they reload the latest version.

The instance routes, the field names, and the operation IDs are the same as before. A migration copied each existing bar to the host tables with its ID, so the Player output is the same. See [Plugin Manifest API 3](plugin-api-v3.md#countdown-bar-on-plugin-manifest-api-3).

## Emergency Alerts

Emergency Alerts watches official National Weather Service alerts and takes matching screens over automatically while one is active. It is a plugin rather than an organization default: an installation opts into monitoring, and the alert rules are its instances. Settings keeps only the defaults for a Takeover a person starts by hand and for player commands.

The catalog reports the plugin as active when monitoring is on — a monitor switched on with no rule yet is a half-finished setup, and the catalog flags it — and its instance count is the number of alert rules.

### Response mode

A rule answers a matching alert in one of two ways, chosen per rule as `responseMode`.

`takeover` raises an ordinary Takeover with the `emergency` class through the existing bounded playback-override machinery, so Player behavior is exactly Takeover behavior. An operator or routine plugin Takeover on the same screen waits behind it and cannot cancel it ([ADR: Takeover priority classes](adr/takeover-priority.md)). It shows either Tilecast's live fullscreen alert or a custom playlist, and normal playback is restored when the alert clears.

`ticker` leaves playback running and delivers the alert as a bar along the bottom of the screen, through the same manifest `plugins` channel and the same `overlay`/`push` geometry as Countdown Bar. It raises no Takeover, owns no managed Data Source, Widget, or playlist, and has nothing to restore: the bar is gone once the screens hold a manifest without it. `tickerDisplayMode`, `tickerHeightPx`, and `tickerSpeed` (`slow`, `medium`, or `fast`) give the bar its shape. A ticker always shows the live alert; asking for a ticker and a custom playlist together is rejected rather than resolved in one direction, because a playlist is fullscreen content by nature.

Both responses use the same matching, the same `maximumDurationMinutes` ceiling, and the same targets. Changing a rule's response mode clears its live activations so the next poll answers the same alert in the new form.

Emergency Alerts uses Plugin Manifest API 3. The monitor is the plugin's organization settings, and the rules are instances of the kind `rule`, so the host stores them and generates their routes, OpenAPI, and Studio editor. The monitor reaches `api.weather.gov` through an `nws` connection. The plugin keeps three routes of its own under `/api/v1/alerts/nws/`: the overview, the zone list, and Check now. A durable `poll` timer runs each poll. See [takeover-and-operations.md](takeover-and-operations.md) for the monitor, rule matching, and poll health, and [Plugin Manifest API 3](plugin-api-v3.md#emergency-alerts-on-plugin-manifest-api-3) for the upgrade.

## Room Sign

Room Sign (`room_sign`) is a Plugin Manifest API 3 plugin. A room is an
instance with a calendar service, an `oauth2` connection for it, and a
calendar address, or with sample meetings. A `tick` timer schedules a sync timer for each enabled room
every five minutes. A sync of a Google room reads Google Calendar `events.list` through
`http.fetch@1`: a full read without `timeMin` or `timeMax`, then incremental
reads with the sync token, and a bounded full read after a 410. A sync of a
Microsoft 365 room reads the look-ahead in full from the Microsoft Graph
`calendarView` of the room, and removes the subject of a private event. A room
without `provider` in its configuration is a Google room. The room's
state (calendar, sync token, coverage, and at most 250 events) is one
`storage.kv@1` value. The room publishes the feed `events@1` (title, start,
end, all day, status) with `validUntil` 30 minutes ahead. The title is
personal data with a retention of 7 days. The Room Sign Widget
(`room_sign_room-sign`) reads the feed and the corrected Player clock. The
Google connection asks only for `calendar.events.readonly`. The Microsoft
connection asks for `Calendars.Read.Shared` and `offline_access`.

## Bell Schedule

Bell Schedule (`bell_schedule`) is a Plugin Manifest API 3 plugin. A school is
an instance with day types, periods, a rotation, and a calendar. The Server
finds the day type of a date in this order: a staff change, the calendar, the
rotation, the weekdays. Staff changes are one `storage.kv@1` value for each
school. `GET /plugins/bell-schedule/overview` returns the days ahead. `PUT` and
`DELETE` on `/plugins/bell-schedule/schools/{id}/days/{date}` set and remove a
change. They need the capability `plugin.bell_schedule.change_day`.

The school publishes the feed `periods@1` with eight days of periods. A closed
day is one record of the kind `closed`. A timer publishes again when a day
starts, and only when the periods changed. The Bell Schedule Widget
(`bell_schedule_bell-schedule`) reads the feed and the corrected Player clock.

A school can also show a countdown bar on its target screens. The Player state
`bell_schedule_bar@1` holds the same eight days, as a name, a start, and an end
for each period. A staff change refreshes the feed and the target screens. The
bar claims `strip.bottom` with priority -1, so a Countdown Bar with the default
priority wins the strip. There is no Plugin API v1 entry for the bar.

## Now Serving

Now Serving (`now_serving`) is a Plugin Manifest API 3 plugin. A queue is an
instance with a prefix, a number range, a list of counters, and a time zone.
`storage.kv@1` holds the date, the next number, and the latest 30 calls of
each queue. Each action changes them with a compare-and-set, so two counters
never call the same number, and then publishes the feed `calls@1` at once. A
timer publishes each queue every hour and after the local midnight of a queue
that starts over each day. The host writes an audit event for each
publication. The plugin adds one for a change of the next number.

The capability `call` allows the routes that call, repeat, and undo. The
capability `reset` allows the route that sets the next number. The counter page
is the standalone Studio route `/now-serving` with the capability `call`. The
Now Serving Widget (`now_serving_now-serving`) reads the feed. It marks a call
as new for 15 seconds, from the time of the call and the Player's corrected
clock.

## Planning Center

Planning Center (`planning_center`) is a Plugin Manifest API 3 plugin with
one `oauth2` connection and two instance kinds. An event list reads Calendar
event instances and publishes the feed `events@1`. A service list reads
Services service types, plans, and plan times, and publishes the feed
`services@1`. A `tick` timer schedules a sync of each enabled list every ten
minutes. A sync reads the full look-ahead through `http.fetch@1` and publishes
at most 200 records, the earliest first, with `validUntil` one hour ahead. A
failed read publishes nothing, so the last list stays.

An event list leaves out cancelled events, events that are not approved, and,
by default, events that are not published on Church Center. It uses the
published times when an event has them. The connection asks for the scopes
`calendar` and `services`. Planning Center has no read-only scope. The plugin
sends only `GET` requests, and the connected account decides what they return.

## Square Menu Board

Square Menu Board (`menu_board`) is a Plugin Manifest API 3 plugin. A menu is
an instance with a Square `oauth2` connection (`ITEMS_READ`, JSON token
requests), an optional `square_images` `http` connection for item pictures,
and an optional location ID. A sync reads `GET /v2/catalog/list` with
`Square-Version: 2026-11-18`, at most 30 pages, and publishes the feed
`items@1` with one record for each sellable item variation. Prices,
currency, availability, and the Square ID are `upstream`; the name and
description are `local_until_changed`; the sign label, sign order, and
visibility are `local`. Pictures are remote feed images through the
`square_images` connection, so the Square bearer token never goes to the
image host. `storage.kv@1` holds only the metadata of the last read. The Menu
Widget (`menu_board_menu`) reads the feed. A visitor can scroll the Widget
and select an item. If the Layout gives the selection no action, the Widget
shows the item details.

## Player behavior

The manifest's optional `plugins` array can contain `countdown_bar@1` and `alert_ticker@1`, and, for a Player that hosts Plugin API v2, Countdown Bar `plugin_state` entries instead of `countdown_bar@1`. Players cache the timing rules and evaluate them locally while offline. A Player safely ignores an unimplemented or retired entry in an older cached manifest.

Emergency Alerts takes the strip ahead of Countdown Bar. An alert ticker expires at its `expiresAt` even when the Player is offline. Plugin presentation uses a separate renderer channel and does not restart the underlying playlist item or proof-of-play session. Overlay mode places a bar over content; push mode insets the content stage while leaving its media mounted.

## API

Dashboard reads require a valid session. Mutations require the `plugins.manage` capability, CSRF, strict JSON, and normal request-size limits.

- `GET /api/v1/plugins` — current catalog plus unsupported or retired installations
- `GET /api/v1/plugin-store` — normalized store entries with provenance
- `GET /api/v1/plugin-store/{packageId}` — one store entry
- `GET /api/v1/plugin-store/{packageId}/artwork/icon` and `.../artwork/screenshots/{index}` — marketplace artwork from the server cache; see [Marketplace](marketplace.md#artwork)
- `POST /api/v1/plugins/{pluginId}/install` — install a supported plugin
- `DELETE /api/v1/plugins/{pluginId}/installation` — remove an installation row
- `GET /api/v1/plugins/dependency-graph` — Dependency Explorer system tool
- `GET /api/v1/plugins/countdown-bar/instances` and matching instance create, read, update, and delete routes. The host generates them from the manifest.

All successful JSON responses use the standard `{ "data": ... }` envelope. The retired Brand Bug and Noise Meter configuration and history endpoints are no longer offered.
