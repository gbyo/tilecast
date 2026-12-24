# ADR: Interactive presentations

Status: proposed. The pure rules, the fixture corpus, and the touch test of phase 0
are implemented. The Server stores and validates level 1 actions, and sends linked
pages to a Player that reports `interaction.session@1`. The Android, Edge, Windows,
and Browser Player hosts run visitor sessions and hold an ordinary change for the
visitor. macOS shares the Windows implementation and waits for its renderer.
Studio authors tap actions, Widget events, details pages, and session limits, and
its preview runs the visitor session of the Player. Level 2 is implemented: details
pages, six Widgets that accept input, a search in the Directory Widget, the
on-screen keyboard, and bridge 2.
Its page map lists what visitors can open, and a starter makes a touch menu. The
Screen page says when a screen cannot use the tap actions of its content. Players
report visitor sessions, and Studio Activity shows them.
No real touchscreen passed the touch test.
[ADR: Plugin Model V3](plugin-model-v3.md) defers interactive and touch Players
to a separate core record. This is that record.

## Context

### Need

A visitor must be able to use a Tilecast screen. There are three levels:

| Level | Name                | Examples                                                   |
| ----- | ------------------- | ---------------------------------------------------------- |
| 1     | Tap navigation      | Menu, wayfinding, event pages, attract loop                |
| 2     | Interactive Widgets | Directory search, category filter, scrolling list, details |
| 3     | Visitor input       | Visitor check-in, sign-up, poll, feedback                  |

The three levels are one feature. They share one session, one action model, and
one Studio workflow. Each Player obeys the same rules. A level is an increment of
the same contract. It is not a separate mode or application.

### Behavior on `main`

- A Layout placement has an ID, a position, a type, and a content reference. It
  has no action (`apps/server/internal/layouts/types.go`).
- The manifest carries `layouts[]` and `playlists[]`. A Player prepares all
  content in a manifest before it activates the manifest.
- Each record in a Data Document has an `id`. A dataset has at most 2,000 records
  and 16 fields.
- A Widget announces `ready`, `empty`, or `error`. The sandbox bridge permits a
  frame to send lifecycle states only.
- The Runtime does not handle touch, pointer, or key input during playback.
- A Takeover or a Quick Present arrives in a new manifest. The rules in
  `crates/player-core/src/offline_activation.rs` activate it immediately. Other
  pending manifests wait for an item boundary or for the grace period.
- The Runtime refuses a Layout document with a `schemaVersion` other than 2.
- The Android Website view is clickable while it is visible. An installation can
  already depend on this.
- Forms owns fields, revisions, validation, workflow, and review.
  `form_records.submitted_by` can be null, but each submit route needs a Studio
  user. A Player has no route that sends content data to the Server.

## Design rules

1. **A visitor never delays an urgent change.** A Takeover or a Quick Present
   does not wait.
2. **A screen always returns to its scheduled content.** No visitor action can
   leave a page on a screen permanently.
3. **Navigation works offline.** A tap never starts a download.
4. **An operator selects each result.** A Widget reports an event. It does not
   select a target, except a record in its own data.
5. **An old Player shows useful content.** It shows the start page without
   actions.
6. **Visitor data has one location.** It exists in the receiver's record and
   nowhere else.

## Decision

### 1. Ownership

Interaction is a core feature. A plugin or a package can supply a Widget or
receive a submission. It does not own navigation, sessions, or input.

| Owner              | Responsibility                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------- |
| Server             | Action validation, link closure, compatibility projection, submissions, retention         |
| Presentation Model | Pure rules: hit target, action result, page history, idle and session limits              |
| Player Runtime     | Input handling, focus, interaction session, page display, form fields, on-screen keyboard |
| Player Core        | Deferred activation, submission transport, protected capture, Activity                    |
| Host               | Input delivery to the web view, input device facts, kiosk lockdown                        |
| Studio             | Authoring, interactive preview, screen readiness, reports                                 |

The Browser Player host does the Core tasks in its own session model. No shared
behavior branches on a platform name.

### 2. Action model

An action is data that an operator selects. It never contains code or a free URL.

| Action          | Fields                 | Level | Result                                                     |
| --------------- | ---------------------- | ----- | ---------------------------------------------------------- |
| `open_layout`   | `layoutId`             | 1     | Shows the Layout as the next page                          |
| `open_playlist` | `playlistId`           | 1     | Plays the Playlist one time, then shows the previous page  |
| `back`          | none                   | 1     | Shows the previous page                                    |
| `home`          | none                   | 1     | Shows the start page and clears the history                |
| `open_record`   | `layoutId`             | 2     | Shows the Layout as a details page for the selected record |
| `open_form`     | `receiverId`, `formId` | 3     | Shows the form page                                        |

A placement refers to an action through an optional `interaction` member:

```json
{
  "id": "0b1c…",
  "type": "asset",
  "interaction": {
    "label": "Second floor",
    "on": {
      "activate": { "action": "open_layout", "layoutId": "7f3e…" }
    }
  }
}
```

`activate` is the only event of a placement that is not an interactive Widget. A
tap, a click, the Enter key, and the D-pad center key all cause it. `label` is
required. The Runtime uses it as the accessible name.

#### Hit target

- The Runtime tests visible placements from the top layer to the bottom layer. The
  first placement that has an action or accepts input receives the event.
- A display-only placement does not receive or block input. A text placement on
  top of a button therefore does not make the button fail.
- If placements share a `groupId`, one action on the group applies to each member.
- A drag that passes the scroll threshold is a scroll. It does not cause
  `activate`.
- The Runtime ignores input during a page transition and for 300 ms after it. A
  double tap therefore cannot start an action on the next page.

An action that opens the page on the screen does nothing. A link to the start page
has the same result as `home`, so a loop of links does not fill the history.

#### Way back

The Runtime draws a Back and Home control when a page has no visible `back` or
`home` action. It always draws the control for a Playlist, a Website, a form, and a
page that failed. The second page of a visit has only Home, because Back does the
same. It gets Back also when a Widget on the first page keeps a search or a scroll
position, because Home starts over. A Layout can select the corner with `interaction.wayBack`:
`bottom_left` (the default), `bottom_right`, `top_left`, or `top_right`. A page
without a value uses the value of the start page. An author cannot remove the
control from a page that has no other way back.

### 3. Pages and links

There is no new content type. A Layout becomes interactive when a placement has an
action. It keeps drafts, revisions, Content Review, campaigns, schedules, content
access, import, export, and preview capture. The Layout that the operator assigns
or schedules is the start page.

A Layout can set these session limits. The start page supplies the values for the
session:

| Field               | Default | Limits      | Meaning                                            |
| ------------------- | ------- | ----------- | -------------------------------------------------- |
| `idleSeconds`       | 60      | 15 to 600   | Time without input before the session ends         |
| `warningSeconds`    | 10      | 5 to 30     | Time that the "Are you still there?" message shows |
| `maxSessionSeconds` | 600     | 60 to 1,800 | Maximum session length with continuous input       |

The warning starts at least 5 seconds after the last input. If the idle time is
short, the Presentation Model decreases the warning time.

A Playlist can set `interaction.startLayoutId` for an attract loop. The first
input on the Playlist opens that Layout. That input does not start an action on
the Layout. The Layout is then the start page of the session, and supplies its
limits. When the session ends, the Playlist continues from the item that the visitor
interrupted. These rules apply:

- Only a Playlist that fills the screen is an attract loop. A Playlist in a Layout
  zone is not one. An author can put an action on that zone.
- The items of an attract loop do not receive input. This also applies to an item
  that is a Layout with actions, and to a Website that the Runtime draws.
- If the start Layout is not published or cannot show, the Playlist plays without
  input. The manifest still names that Layout, so the Player keeps the items
  display-only. The deletion of the start Layout does not block an edit or the publication
  of the Playlist.
- The Runtime does not draw a prompt. The author adds one to the content.

When an interactive Layout is a Playlist item, a session holds that item. The
Playlist continues when the session ends.

Pages normally link to each other in a cycle. The Server refuses a cycle of nested
content, because nested content must have an end. A link is therefore not nested
content. The Server stores links in a separate `layout_links` table. These rules
apply:

- An author can select only a target that the author can access. An inaccessible
  target answers `404`.
- The Server checks a target when an author adds the link. A target that is deleted
  later does not block an edit of the page that links to it.
- A link can point to a Layout without a published revision. The Runtime does not
  offer an action for a target that is not in the manifest.
- Studio names the pages that link to a target before an operator archives or
  deletes it.
- A new published revision of a target updates each screen that can reach it. The
  existing manifest dependency traversal (`bumpResourcesInTx`) must follow links.
  It already stops at a cycle.
- Content Review evaluates each Layout separately. The reviewer sees the links
  that a revision adds or removes.

### 4. Details pages

A directory with 100 people must not need 100 Layouts. A details page is one
Layout that shows one selected record.

- A Layout declares `interaction.record` with one `dataSourceId`.
- A text binding or a Widget placement on that Layout can use `record: "selected"`.
  The Runtime then supplies a dataset with that one record. A text binding with
  this member can read each Data Source that supplies records. An ordinary text
  binding reads the first record of a Data Source of each type, or its values
  when the Data Source has no records.
- An interactive Widget sends the `id` of a record in its own prepared data. The
  Runtime checks that the record exists in the Data Source that the page declares.
- The preview shows a sample record and lets the author select another.
- Only `open_record` can open a details page. It cannot be a start page, an item of
  a Playlist, or the target of `open_layout`. The Server refuses to assign it. The
  Server also refuses to publish a details page while a screen, a schedule, a
  Playlist, or a campaign shows that Layout by itself.

A record ID is valid during one session only. Some Data Sources derive the ID from
the row position, so an ID can change after a refresh. The Player keeps the active
manifest during a session, so the data does not change before the session ends.

### 5. Manifest and compatibility

The wire format uses optional, additive members. The manifest version and the
Layout document version do not change. The `fonts` member of a Layout entry uses
the same method.

| Location                          | Added member                                                         |
| --------------------------------- | -------------------------------------------------------------------- |
| Layout document                   | `interaction` on the document and on a placement                     |
| Widget placement                  | `widgetInput`                                                        |
| Text binding and Widget placement | `record`                                                             |
| Widget component                  | `interaction`, the input and events of the verified Widget manifest  |
| Playlist                          | `interaction.startLayoutId`                                          |
| Manifest                          | `forms[]`, the bounded public projection of each form in the closure |

The manifest and Layout schemas refuse unknown members, so each schema must declare
the new members. `documentSha256` identifies the published revision. It does not
identify the document after the Server removes a member for an old Player.

The Server sends a member only to a Player that reports its capability:

| Capability              | Reported when                                                 |
| ----------------------- | ------------------------------------------------------------- |
| `interaction.session@1` | The Runtime and the host implement level 1                    |
| `interaction.widget@1`  | The host implements level 2, details pages, and bridge 2      |
| `interaction.input@1`   | The host implements form pages, the keyboard, and submissions |
| `web.remote.input@1`    | The host can control input to an isolated Website             |

These are not required capabilities. A Player without them receives the start page
and does not download the linked pages. Studio shows that the Player needs an
update.

The Server computes the link closure of each interactive Layout that the manifest
can show. It visits each target one time, in breadth-first order. The pages go
into the existing `layouts[]` and `playlists[]` arrays, and the media goes into
`assets[]`. The proposed limit is 64 linked Layouts and 32 linked Playlists for
each start page. A Layout that a linked Playlist shows counts as a linked Layout.

A change to one page can increase the closure of another start page. The Server
checks each affected start page when an author publishes a Layout or a Playlist.
It runs these publications one at a time, so two of them cannot exceed the limit
together. It refuses a revision
that exceeds the limit. The message names only pages that the author can access.
The manifest projection also stops at the limit, so an old document cannot create
an unbounded manifest.

The Server examines each linked page for the target Player. It leaves out a page
that is not published, not approved, not ready, or not supported. If the manifest
still cannot be built, the Server builds it without linked pages. The start page
therefore plays when a page behind it is broken.

#### Device facts and policy

A capability states software support. An input device is a separate fact:
`input.touch`, `input.pointer`, `input.keyboard`, and `input.dpad`, each `true`,
`false`, or unknown. A missing device is a warning in Studio. It does not block an
assignment.

The setting `player.interaction.enabled` is a boolean. It has a value for the
organization and for each screen, and the default is `true`. When it is `false`, the
Server sends the screen a display-only manifest: no actions, no linked pages, and no
start Layout. This makes a public screen display-only without a content change. The
Server applies the setting, so it does not depend on the Player version. A change
of the value of a screen sends a new manifest only to that screen. A change of the
organization value sends a new manifest to all screens, like each other
organization setting.

A Website or a Web Widget that accepts input keeps its current behavior. The
setting does not change it.

An interactive placement on a screen in a Display Group or a Span wall has no
effect. Each Display Group is synchronized, so the setting has no group value. One visitor would move the content of the other screens. The Server does
not send actions or linked pages to these screens. Studio shows this reason.

### 6. Session and precedence

The first input on an interactive start page or an attract Playlist starts a
session. The session has a random ID, a history of at most 32 pages, and timers on
the monotonic clock.

The idle time does not run while a visitor watches a Playlist that an action
opened. It starts again when the Playlist ends. The maximum length always applies.
An opened Playlist plays one time and then shows the page before it. A Layout
inside it is display-only.

The session ends at the idle limit, at the maximum length, or for an event in the
table below. The Runtime then deletes the history and the form values, creates
each interactive Widget again, and shows the start page. It does not reset a
Widget through a message, because an external Widget could ignore the message.

A session is not a source of content. It exists inside the current Quick Present,
scheduled, or assigned content. The order in
[Cross-feature behavior](../feature-integration.md) does not change.

| Event                                                                     | Result during a session                               |
| ------------------------------------------------------------------------- | ----------------------------------------------------- |
| Takeover, AirPlay Present, Quick Present, disable, or end of active hours | The session ends immediately                          |
| Command that skips, reloads, or restarts                                  | The session ends immediately                          |
| End of the validity of the content that shows                             | The session ends immediately                          |
| Schedule change, item boundary, end of the grace period, or new manifest  | The change waits for the end of a session             |
| Plugin strip or corner surface                                            | It shows. The session continues                       |
| `identify`                                                                | It shows. Touch marks receive the input until it ends |
| A page cannot show                                                        | The Runtime shows a message with Home                 |
| The renderer stops or disconnects                                         | The session ends. Normal recovery applies             |

The wait has these limits:

- The Runtime reports `interaction-session` as `active` or `ended`. Core holds an
  ordinary change only while the state is `active`, and for at most
  `maxSessionSeconds` after the session started.
- Core still prepares and examines the new manifest. If it contains a Takeover or a
  Quick Present, the session ends immediately.
- When a held session ends, Core applies the change before the Runtime accepts
  input again. A line of visitors therefore cannot hold a change repeatedly.
- The Browser Player host applies the same rule to a new Server decision. It
  downloads the content of a decision that waits after the session ends.

One pure predicate defines the wait. Core and the Browser Player host use the same
fixtures for it.

Page navigation supplies playback evidence for the root presentation. A page that
a visitor reads for a long time is not a playback stall.

### 7. Interactive Widgets

A Widget declares its input needs in its manifest: `select`, `scroll`, or `text`. It
also declares the events that it can send. An event can name the Data Source whose
record it selects. A Widget without the declaration stays display-only. Its
placement can still have `activate`.

An author turns the input on for each placement:

```json
{
  "id": "44c0…",
  "type": "widget",
  "widgetInput": {
    "label": "Staff directory",
    "on": { "select": { "action": "open_record", "layoutId": "9ab1…" } }
  }
}
```

A placement has `interaction` or `widgetInput`, not both. An update therefore never
makes a Widget on an existing Layout react to touch. A Widget can have `widgetInput`
without an event, for example to let a visitor scroll. The start page is then
interactive without a link.

The Widget context gets one optional member, `interaction`. It has `events`, the
declared events that do something on this placement, `textInput`, which says that the
Player has a keyboard for the language, and `view`, the last view that the Widget
reported. A Widget without the member is display-only. The Widget kit
supplies one controller for selection, scrolling, and focus, and a helper for local
search in prepared Data Documents. Bundled and external Widgets use the same code.

#### Delivery of input

The Runtime receives all input. It finds the target with the rules in section 2 and
gives a Widget these messages:

| Message    | Content                                                          |
| ---------- | ---------------------------------------------------------------- |
| `press`    | A point in the Widget. A finger is down, and nothing is selected |
| `release`  | None. The finger moved away, or the tap follows                  |
| `tap`      | A point in the Widget                                            |
| `scroll`   | A start point and a distance                                     |
| `focus`    | `enter`, a direction, or `exit`                                  |
| `activate` | None. The visitor selected the focused item                      |
| `text`     | The text that the visitor entered for a field                    |

The Widget never receives a native pointer or key event. The message goes to a
bundled element through a method, and to an external frame through the bridge. The
same rules for a tap, a page transition, and a double tap therefore apply to each
Widget.

A Widget sends `tilecast-widget-action` with a declared event name and an optional
record ID. The placement maps the event to an action. The Widget does not know the
target. A Widget sends `tilecast-widget-text-request` to open the Runtime keyboard.

A Widget sends `tilecast-widget-view` with its scroll position and similar values, at
most 4,096 characters of JSON. The Runtime keeps the last view of each Widget in
memory with the page in the history. When the visitor uses Back, the Widget gets that
view again. Home and the end of the session remove it.

An external Widget stays in its `allow-scripts` frame, and the frame stays inert.
Bridge protocol 2 adds the parent message `input` and the frame messages `action`,
`view`, and `textRequest`. The frame offers protocol 2 in its hello, which stays on
protocol 1. An older frame or an older Player therefore continues to work, without
input. The host refuses the focus of the frame, so a frame cannot take the keys of a
remote control.

- The parent accepts only event names in the verified package manifest.
- The parent accepts one `action` for each `tap` or `activate` message that it sent,
  and only for one second after it. A frame therefore cannot send an action without a
  visitor.
- The message can cause only the action that the operator set.
- A frame message cannot start a session or extend it. Only input that the Runtime
  receives does that.
- `textRequest` opens the Runtime keyboard for local search. The frame receives
  only the text that the visitor enters for that Widget.
- The frame receives no form value and no submission result.
- Plugin surfaces stay inert.

The first proposal gave native input to the frame and trusted an `input-activity`
message. A hostile frame could then take the focus, start a session, and keep it
active. Delivery through the Runtime removes these three problems.

The first interactive Widgets are List, Table, Cards, Agenda, and Menu Board. The
Directory Widget adds search. It uses the existing `directory-entries` definition,
which accepts at most 100 entries. A larger directory uses another Data Source that
supplies records.

#### Local search and the keyboard

The Runtime draws the keyboard. Search compares text without case and without Latin,
Greek, or Cyrillic accents. A keyboard therefore needs no accent keys. The keyboard
is QWERTY, AZERTY for French, or the Russian layout, from the language of the
organization. The Russian keyboard can change to Latin letters.

Bengali, Hindi, and Chinese need an input method. Until open question 3 has an
answer, the Widget context says that text input is not available in these
languages. A Widget then offers its groups and scrolling, and does not draw a
search field that cannot work.

### 8. Visitor input

The trusted Runtime draws each visitor form. A Widget or a package cannot draw a
field that submits data to the Server.

Each Player uses the Runtime keyboard, because Edge in direct-display mode has no
desktop that can supply one. The first version has Latin, Cyrillic, numeric, email,
and phone layouts. Bengali, Hindi, and Chinese forms can use bounded choices. Free
text in those languages needs an input method.

A submission receiver is a new contribution in the plugin SDK. Core does not name
a plugin. Forms is the first receiver. It supplies fields, validation, workflow,
review, and Form Views. Image, URL, and long-text fields are not available in the
first version.

An operator must open a form for visitors in Studio and select its screens. The
default is off.

#### Transport

`POST /api/v1/player/submissions` uses the device credential. The Browser Player
uses its own session route. The request has a UUID, the form and its revision, and
typed values.

- The Server checks that the form is open for this screen and that the receiver
  still accepts the revision.
- The Server validates each value again. The UUID makes a retry idempotent.
- The Server limits the request size, the rate for each screen, and the number of
  records that wait for review.
- The record stores the screen as its source. `submitted_by` stays null. The audit
  log has the screen, the form, and the record ID. It has no value.
- The answer has only success or field error codes. A Player cannot read, list, or
  search records.

A submission needs a Server connection in the first version. The form page tells
the visitor when there is no connection. The Runtime keeps values in memory only,
because Player storage is not encrypted. An encrypted offline queue needs a later
record.

A form can send a notification for a new visitor record through the existing
notification channels. The message has the form name, the screen name, and a Studio
link. It has no value.

#### Review and display

A visitor record starts in the submitted state. Text from a visitor can reach a
screen only through a Form View after the form workflow approves it. A poll can
show counts of bounded choices without a review.

#### Privacy

- Visitor values and search text never enter Activity, telemetry, a log, a URL, a
  diagnostic file, or an error message.
- A form declares each personal field, a purpose, and a retention period. The
  default is 30 days. The Server deletes expired records and their events.
- An operator with access to the form can export or erase one record.
- The form page shows the organization's notice before the first field.
- A form page, an open keyboard, and a page that still shows entered text are
  protected states. The session report has
  `privateInput` while one of them shows. Core then stops previews and Watch Live.
  The screen stays protected for 10 seconds after the text goes away, which is the
  time limit of one capture. The Browser Player accepts only a
  frame that it presented after the text went away.

### 9. Websites

`visitorInput` on a Website has three states:

| Value     | Result                                                                                      |
| --------- | ------------------------------------------------------------------------------------------- |
| Not set   | The Player keeps its current behavior. An existing Website does not change after an update. |
| `blocked` | The host refuses input. This is the default for a new Website.                              |
| `allowed` | The host delivers input during a session.                                                   |

The host allowlist, permission refusals, and navigation policy do not change. When
a session ends, the host deletes the cookies and storage that the session created.
Tilecast does not supply a login to a Website.

The host reports input activity to the Runtime without a position or a key. The
Runtime draws the Back and Home control outside the Website viewport, so a page
cannot hide it.

### 10. Player hosts

Each host passes the same interaction corpus. A host adapts input and lockdown
only.

| Host    | Runtime input                                                             | Isolated Website input                                           | Lockdown                                                       |
| ------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------- |
| Android | WebView input, and D-pad focus for a TV remote                            | Present. Add the `blocked` state                                 | Managed Kiosk uses lock task mode                              |
| Windows | WebView2 input                                                            | Child WebView2 input. Focus must return to the Runtime           | New: Assigned Access guidance and a readiness check            |
| Edge    | WPE direct display. The renderer unit is in the `input` group. Not proven | New: input messages to the headless helper, with a threat review | No desktop. The unit must prevent a change of virtual terminal |
| Browser | Browser input                                                             | Sandboxed frame input. Add the `blocked` state                   | Kiosk mode of the browser or the operating system              |
| macOS   | Follows the WKWebView renderer (gbyo/tilecast#1926)                       | Follows gbyo/tilecast#1927                                       | Follows gbyo/tilecast#1930                                     |

The experimental Edge desktop profile receives input through its compositor. It
stays outside the first release.

A technician must be able to leave a locked touchscreen without a keyboard. The
Android Player has a local administrator PIN with an attempt limit and a lockout.
Each native host gets the same PIN rules and one touch gesture that opens the
maintenance screen. The PIN stays on the Player as a hash.

### 11. Studio

- The placement inspector gets a **When tapped** section: an action, a target, and
  a label. **Create a new Layout** makes a linked Layout with the same canvas and
  background. A group stores its action on one member, because a Player does not
  receive the group itself. Studio saves only a complete action.
- For a Widget that accepts input, the action list has **Use the Widget**. The
  section then shows an action for each event that the Widget declares.
- **Create a details page** makes a page from the fields of the Data Source that the
  Widget uses, and links to it. Its text can be edited as any other text. A visitor
  needs data to search, so a starter without a Data Source is not useful.
- The preview runs the visitor session, the input layer, and the keyboard of the
  Runtime at Full HD size. It does not copy their rules. It shows drafts, and it
  reports a page that a Player would not open.
- A page map shows each page that visitors can reach from a Layout, what opens it,
  and the links that do nothing because their target is unpublished or deleted. It
  follows the drafts, as the preview does. It can publish the linked Layouts that
  were never published. It does not publish the changes of a published Layout,
  because its author can have more to do.
- The Server says why a screen shows the tap actions of its assigned content as
  display-only: a Display Group, the policy, or a Player without
  `interaction.session`. `BuildManifest` applies the same rules. The Screen page
  shows the reason. A Display Group shows a notice when its author selects such
  content.
- No Player reports its input devices yet, and a browser engine cannot do so
  reliably. The Screen page shows the last visit, and `identify` is the touch
  test. A later contract can add the input devices and the lockdown state.
- A **Touch menu** starter makes a first page with three cards and the three
  Layouts that they open. A check-in needs level 3.
- The API, CLI, and MCP use the same Layout document. The iOS app uses the embedded
  editor.

### 12. Activity and proof of play

The Activity contract gets these additions:

- the event `interaction.completed` with the session type `interaction`, a child of
  the root presentation session;
- the terminal reasons `visitor_navigation`, `idle_timeout`, and `session_limit`.

A page that a visitor opens starts no presentation session. The root session
continues, because the screen still shows the assigned presentation.

A session reports its duration, its page count, and a count of each action by
placement ID. It reports no coordinates, no time for each tap, and no record ID.
Proof-of-play totals exclude pages that a visitor opened. A report can show them
separately. Reports use the terms "sessions" and "actions". They do not estimate
the number of people.

### 13. Accessibility

- Each action works by touch, pointer, keyboard, and D-pad, with visible focus.
- Studio warns when a target is smaller than 48 by 48 CSS pixels on the smallest
  assigned screen. It refuses a target below 24 by 24, which is the WCAG 2.2 AA
  minimum.
- A pixel size does not give a physical size. The screen settings accept an optional
  diagonal size, and Studio then shows the target in millimetres.
- On a tall screen, one control moves the page into the lower part for a person
  who cannot reach the top.
- The idle warning uses text. One action extends the session.
- Reduced motion applies to page transitions.

Speech output on a shared screen needs a headphone and a privacy design. It is not
part of this record. An operator must supply another way to complete a required
task.

## Delivery

Each phase includes the Server, Studio, Runtime, hosts, tests, and documentation. A
phase is available only when Android, Edge, Windows, and Browser Player pass its
gate. macOS joins when its renderer is qualified.

| Phase | Content                                                                                      | Gate                                                                                                           |
| ----- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 0     | Touch test on each host, the pure rules, and the fixture corpus                              | A tap reaches the Runtime on a real touchscreen on each host, also on a rotated display                        |
| 1     | Level 1: actions, links, sessions, deferred activation, policy, Studio authoring, Activity   | Navigation without a network, a Takeover during a session, a line of visitors, and an eight-hour input test    |
| 2     | Level 2: Widget events, SDK controllers, bridge 2, details pages, keyboard, Directory Widget | A hostile frame cannot start a session, select another target, or keep a session active after its maximum time |
| 3     | Level 3: receiver, Forms, form pages, submissions, retention                                 | Security and privacy review, and a test that finds no visitor value outside its record                         |
| 4     | Isolated Website input                                                                       | Edge helper threat review, and no session data after the session ends                                          |

The touch test is part of `identify`. While a screen identifies itself, the Runtime
draws a ring where each touch or click lands. A host-owned Website view can be above
the ring layer, so do the test on other content. Touch each corner and the center.
Do the test again after a change of rotation.

Phase 0 decides the Edge approach. Complete it before phase 1. Phase 3 needs the
keyboard from phase 2. Phase 4 needs phase 1 only.

Phase 2 has these changes, in this order. Each one builds on the change before it:

1. The Server contract: `widgetInput`, details pages, and the Widget declaration.
2. The Runtime: input delivery, details pages, the SDK controllers, and the first
   five Widgets.
3. The on-screen keyboard and the protected screen state.
4. Bridge protocol 2 for external Widgets.
5. Studio: authoring, details pages, the sample record, and the preview.
6. Search in the Directory Widget.

### Test evidence

- `packages/player-contracts/fixtures/interaction.json` is the one corpus. It covers
  hit targets, actions, history, limits, deferred activation, and refused messages.
  Each implementation of a rule runs it.
- The conformance suite sends synthetic input to each engine.
- Synthetic input and an emulator do not qualify latency, missed input, or
  lockdown. The qualification ledger of each host gets a touchscreen section.

## Consequences

- The Layout, Playlist, Widget SDK, bridge, and Activity contracts get additive
  members or a new version. An old Player shows the start page.
- One start page can add many pages to a Player cache.
- A published page can affect more screens than before. Studio must show them.
- An ordinary change can appear up to `maxSessionSeconds` later on a screen in use.
- An installation that opens a form to visitors stores personal data. Backups
  contain that data until they expire.

## Rejected alternatives

- **A separate kiosk application.** It duplicates pairing, updates, offline
  behavior, and Studio.
- **A "Kiosk" content type.** It duplicates Layout revisions, review, schedules, and
  access rules.
- **A plugin presentation provider.** Navigation changes activation, the manifest,
  and Activity. A plugin must not own those.
- **Websites as the only interactive content.** They need a connection, have no
  Studio workflow, and give no useful Activity.
- **One Layout for each directory entry.** It does not scale, and data changes would
  need new Layouts.
- **A new manifest or Layout document version.** The Runtime on an old Player
  refuses a new Layout document version, so the screen would lose the start page.
  Capability negotiation is sufficient.
- **Free URLs or scripts as actions.** They bypass the Website policy and the
  prepared content.
- **Navigation on the Server.** Each tap would need the network.
- **A Studio account on the screen.** The device would hold a credential that can
  reach Studio.

## Open questions

1. Does the WPE direct-display platform deliver touch with correct rotation and
   calibration? Phase 0 must answer this. If it does not, Edge needs an input
   adapter before phase 1.
2. Is a 30-day default retention period correct for schools and local governments?
3. Which open-source input method can the Runtime use offline for Bengali, Hindi,
   and Chinese? Local search works without one. Select one before a visitor form
   offers free text in these languages.
4. Does visitor check-in need badge printing? This record excludes it.
