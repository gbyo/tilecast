# Tilecast for Apple Watch

Tilecast for Apple Watch is a native watchOS companion of Tilecast for iOS. It
gives an operator three tasks: Glance at the fleet, Inspect one screen, and Act
on that screen. It does not host Studio and it does not copy Studio pages.

This document is the contract for the Watch app, its complications and Smart
Stack widgets, and the Player update Live Activity. The decisions behind it are
in
[ADR: Apple platform notifications and operational integrations](adr/ios-m8b-push-and-quick-actions.md).
The rules of [Tilecast for iOS and iPadOS](ios-app.md) apply, including rule 12.

## Requirements

- watchOS 26 or later. On watchOS 27 the favorites list uses the system reorder
  interface. On watchOS 26, **Move to Top** in the swipe actions does the same
  task.
- A paired iPhone with Tilecast for iOS 26 or later, signed in to at least one
  Tilecast Server.
- A Tilecast Server with the operations projections and the Watch delegation
  endpoint. See [Operational status for native clients](operations-status.md).

## Components

| Part                 | Location                                           | Responsibility                                                                         |
| -------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Watch app            | `apps/ios/TilecastWatch/`                          | SwiftUI screens, the Watch model, WatchConnectivity, localized text                    |
| Watch widgets        | `apps/ios/TilecastWatchWidgets/`                   | Complications and Smart Stack widgets. No credential and no network access             |
| iOS widgets          | `apps/ios/TilecastWidgets/`                        | The Player update Live Activity                                                        |
| iPhone companion     | `apps/ios/Tilecast/Features/Watch/`                | The WatchConnectivity end on the iPhone, delegation, and Live Activity updates         |
| `TilecastOperations` | `apps/ios/TilecastKit/Sources/TilecastOperations/` | The operations service, the relay codec, command progress, snapshots, and sync payload |
| `TilecastClient`     | `apps/ios/TilecastKit/Sources/TilecastClient/`     | Server profiles, address policy, `NativeAuthSession`, and `DelegatedTokenClient`       |
| `TilecastAPIWatch`   | `apps/ios/TilecastKit/Sources/TilecastAPIWatch/`   | The generated API client for watchOS                                                   |

`TilecastAPIWatch` uses the same contract and generator configuration as
`TilecastAPI`, through symbolic links. Xcode runs a package build-tool plugin
one time for each platform, but it gives both runs one output directory. An iOS
app that embeds a watchOS app therefore cannot build one plugin target for both
platforms. `TilecastClient` imports `TilecastAPIWatch` on watchOS and
`TilecastAPI` on the other platforms, and re-exports the module that it
imports. Other code imports `TilecastClient` only.

Bundle identifiers derive from `TILECAST_BUNDLE_ID` in
`apps/ios/Config/Base.xcconfig`:

| Bundle                 | Identifier                                  |
| ---------------------- | ------------------------------------------- |
| Watch app              | `$(TILECAST_BUNDLE_ID).watchkitapp`         |
| Watch widget extension | `$(TILECAST_BUNDLE_ID).watchkitapp.widgets` |
| iOS widget extension   | `$(TILECAST_BUNDLE_ID).widgets`             |
| Watch App Group        | `group.$(TILECAST_BUNDLE_ID).watch`         |

The iOS app embeds the Watch app in `Tilecast.app/Watch/`. The Watch app
embeds its widget extension. The App Group is on the Watch only. The app and
the widget extension read its name from the `TilecastAppGroup` key of their
`Info.plist`.

## Access to the Server

The Watch reaches the selected server in one of two ways.

1. **Through the iPhone.** The Watch sends each request to the iPhone as an
   immediate WatchConnectivity message. The iPhone sends it to the Server with
   its own native session, the same session that Studio uses, and returns the
   answer. This needs a reachable iPhone.
2. **Directly.** The Watch has its own delegated grant. It calls the Server
   itself, also when the iPhone is away.

When the Watch holds its own grant, it uses that grant first. A held grant does
not mean the Server is reachable. When a direct read cannot reach the Server,
the Watch tries the same read through the iPhone. **Servers** then says that
the Watch is connected through the iPhone because the direct connection did not
answer. The Watch does not send a mutation through the iPhone after a direct
attempt fails: a command, a Show Now, or a change of default content goes only
on the first path, and the person decides to send again. A request for a new
screenshot also does not change path, because it starts a capture.

When neither path is available, the Watch shows cached values with their age
and refuses every action. Every screen ends its load in a value, an error with
**Try Again**, or an empty state. No screen waits without an end.

### Installation scope

The Watch keeps values for one installation at a time: the server ID and the
installation ID that the iPhone context names.

- A change of server or installation ends navigation, cancels refreshes that
  are in progress, and drops their answers.
- Sign-out on the iPhone deletes the Watch grant, the operation history, and
  the cached projections of that server.
- An answer that names another installation counts as unauthenticated.
- A `403` answer clears the cached projections and the snapshot, because the
  authorization changed. A refused Watch grant is deleted, and the Watch tries
  the iPhone.
- The Watch saves a snapshot from the iPhone context only when the server is
  signed in, the installation ID matches, and the snapshot is newer than the
  saved one.
- Favorites, recent screens, and recent content are kept for each
  installation. They never move to another installation.

Refreshes are coalesced. One refresh runs at a time, a second request waits for
it, and an automatic refresh does not run again within ten seconds. Each
refresh has a generation number, and an answer from an earlier generation is
dropped.

### iPhone relay

A relay request names the server profile and its installation ID. The iPhone
answers only when the profile exists, is signed in, and has the same
installation ID. If the iPhone did not verify the installation in this process,
it reads the installation identity first. It sends the credential only after
the identity matches. See `StudioHost.nativeSession(forServer:installationID:)`.

The relay carries the operations projections and the actions that the Watch
offers. It never carries a credential.

### Delegated Watch grant

The person starts **Connect Directly** in **Servers** on the Watch:

1. The Watch makes a PKCE verifier and its S256 challenge.
2. The Watch sends only the challenge to the iPhone.
3. The iPhone calls `POST /api/v1/oauth/watch-delegations` with its own
   `tilecast-ios` bearer credential.
4. The Server returns a single-use code that expires after five minutes.
5. The iPhone sends the code to the Watch.
6. The Watch redeems the code at `POST /api/v1/oauth/token` with client
   `tilecast-watchos`, redirect URI `urn:tilecast:watch-delegation`, and the
   verifier.

The Server rules are in [API](api.md#first-party-oauth-clients). The Watch grant is a
child of the iPhone grant. When the iPhone grant ends, the Server revokes the
Watch grant. A new delegation revokes the previous Watch grant. The person can
revoke the Watch grant alone in Studio, in **My Account** > **Sign-in security**.

The Watch keeps only its refresh token, in its own Keychain. It never receives
the iPhone's refresh token. It rotates its own token at the general token
endpoint through `NativeAuthSession`, which allows one rotation at a time.

The Watch deletes its credential when:

- the iPhone context shows the server as signed out;
- the server is removed from the iPhone;
- the server answers as another installation;
- the Server refuses the credential;
- the person selects **Disconnect This Watch**. The Watch then also revokes
  the grant.

## WatchConnectivity

| Payload            | Direction      | Transfer                                   | Content                                              |
| ------------------ | -------------- | ------------------------------------------ | ---------------------------------------------------- |
| `WatchContext`     | iPhone → Watch | Application context; complication transfer | Servers, selected server, favorites, fleet snapshots |
| `RelayRequest`     | Watch → iPhone | Immediate message with reply               | One operational request                              |
| Delegation request | Watch → iPhone | Immediate message with reply               | PKCE challenge; the reply is the single-use code     |
| `FavoritesUpdate`  | Watch → iPhone | User info transfer                         | Favorite screens and groups of one installation      |

The iPhone sends `WatchContext` when it changed. When a complication is active,
the iPhone also sends it as a complication transfer, within the daily budget
of the system.

Only favorites use a deferred transfer. A command, a Quick Present, and every
other action go only as an immediate message or as a direct request. If the
iPhone is not reachable and the Watch has no grant, the action fails at once
and the Watch says that the iPhone is not reachable. The Watch never queues an action.

The watchOS 27.0 SDK has no WidgetKit or WatchConnectivity interface for
widget updates that watchOS 26 does not have. The app uses the watchOS 26
interfaces on both versions.

## Data and freshness

The Watch reads only the operations projections. It does not compute screen
status, playback health, attention, incidents, playback resolution, or
deployment state. See [Operational status for native clients](operations-status.md).

Every value shows the time the Server made it. The age thresholds are the
thresholds of screen status:

| Age                                    | Display                    |
| -------------------------------------- | -------------------------- |
| Two minutes or less                    | Current                    |
| More than two minutes, fifteen or less | Shows the age              |
| More than fifteen minutes              | Marked stale, with the age |

At launch the Watch shows the cached fleet snapshot of the selected server,
then refreshes.

## Screens

### Fleet

The fleet screen starts with a gauge: screens online out of the total, in the
tone of the fleet health. Below it are the screens that need attention, up to
five, with **All** for the rest. Then come open incidents and the work in
progress: the actions of this Watch, Player updates, Show Now presentations,
and Takeovers. The last part opens All Screens, Display Groups, Favorites,
Recent, and Activity. The numbers come from `GET /api/v1/operations/fleet`.
Incidents show only when the account can read Activity.

The summary has a different state for each of these conditions:

| Condition                                  | Display                                     |
| ------------------------------------------ | ------------------------------------------- |
| The installation has no screens            | **No screens yet**, with how to pair one    |
| The Server answers                         | The gauge and the age of the values         |
| The Server does not answer, cache is saved | **Saved summary** with its age and an error |
| The Server does not answer, no cache       | The server is not reachable, with Try Again |
| The server is signed out on the iPhone     | **Signed out**, with what to do             |

A screen that is offline is a value of the Server. It does not mean that the
Server is unreachable.

The servers button opens **Servers**. Selecting another server or installation
resets navigation. The Show Now button shows only when the account can assign
content and the installation has screens.

### Screen browser

The browser has the filters All, Favorites, Needs Attention, and Recent, a
location grouping, and search. The order is: screens that need attention,
favorites, then the rest. The order changes only when the list loads. It does
not change while the person reads or reorders it. The list holds up to 100
screens from the fleet projection, and the full list comes from
`GET /api/v1/operations/screens`.

The Favorites filter also lists favorite Display Groups. A swipe adds or
removes a favorite, and the change rebuilds the widget snapshot at once.

### Display Groups

`GET /api/v1/operations/groups` lists the groups, with favorites first.
`GET /api/v1/operations/groups/{id}` gives one group:

- the member count, the members online, and the count of each status. When the
  members do not have one status, the detail says **Mixed status** and lists
  each status with its count;
- the members that need attention;
- the Show Now presentations and Takeovers on the group, and the default
  content;
- the group actions, each with the number of members that can do it, or the
  reason that none can;
- the members.

A group action goes to `POST /api/v1/operations/groups/{id}/commands`. The
Server selects the members, applies screen scope, and returns the outcome of
each member: queued, or skipped with a reason. The Watch does not send one
command to each member. The request carries the membership fingerprint of the
detail. When the membership changed, the Server refuses the request with
`409`, and the Watch loads the group again. A disruptive group action asks
for confirmation with the group name and the number of screens.

The progress shows **Done**, **Partly done**, or **Failed**, and the outcome of
each member in **Your Actions**.

### Screen detail

The detail comes from `GET /api/v1/operations/screens/{id}`. The sections are
in this order:

1. The computed status, the playback health, the location, and the age.
2. Open incidents.
3. The latest screenshot.
4. **Playing**. When the content that the Player reports is the content that
   the Server expects, this is one line with its source. When they are
   different, the detail shows both and gives a reason: the Player is not
   connected, the Player is still changing content, or the Player cannot play
   it. Show Now presentations and Takeovers follow, then the Show Now button.
5. The available actions, or the reason that an action is not available.
6. **More**: Up Next, Recent Commands, and Player Details.

### Previews

The detail follows the Studio preview lease rules. See
[Live previews](live-previews.md#studio-and-native-clients).

- The Server says whether a capture is possible (`captureAvailable` and
  `captureReason`) and whether the screen shows protected content
  (`protected`). The Watch does not infer this from the connection.
- The Watch renews the lease only while the detail or the viewer is visible,
  the scene is active, and the display is not dimmed. Always On stops the
  renewal and hides the image.
- The card requests the image with `maxWidth=420`. The viewer requests
  `maxWidth=960`, the Server maximum. The image keeps the aspect ratio of the
  image, or of the capture metadata before the image loads.
- **New Screenshot** asks for a capture now and reads the detail every three
  seconds until a new capture time arrives, for up to 21 seconds. Closing the
  detail cancels it.
- A failure shows its reason: the Player cannot take screenshots, screenshots
  are off on this Player, protected content, or a failed capture.
- The viewer zooms with the Digital Crown, from 1 to 4 times, and pans with a
  drag. A double tap resets it. The capture time stays in view.
- The image is a still image with its capture time, not video. The image is
  marked private, so the system hides it when it redacts private content.
- Images stay in memory. The Watch writes no image to disk.

### Activity

The activity screen comes from `GET /api/v1/operations/activity`: incidents,
failed and expired commands, and finished Player updates. A person who can
manage incidents can acknowledge an open incident.

### Player updates

A Player update in the fleet opens its detail from
`GET /api/v1/operations/deployments/{id}`: the version, the status, the
target counts, and the state of each screen, failed screens first. The detail
reads again every 15 seconds until the deployment ends.

## Actions

The Watch offers only the actions that the detail lists as available. The
Server computes availability from the capability, the credential scope, the
screen state, and the Player and display support. Action names come from the
command type. The Watch shows no command ID.

| Action                 | Endpoint                                        | Confirmation    |
| ---------------------- | ----------------------------------------------- | --------------- |
| Identify               | `POST /api/v1/screens/{id}/commands`            | No              |
| Sync Content           | `POST /api/v1/screens/{id}/commands`            | No              |
| Reload Playback        | `POST /api/v1/screens/{id}/commands`            | Yes             |
| Restart Player         | `POST /api/v1/screens/{id}/commands`            | Yes             |
| Turn Display On        | `POST /api/v1/screens/{id}/commands`            | No              |
| Turn Display Off       | `POST /api/v1/screens/{id}/commands`            | Yes             |
| Group command          | `POST /api/v1/operations/groups/{id}/commands`  | When disruptive |
| New Screenshot         | `POST /api/v1/screens/{id}/preview-session`     | No              |
| Acknowledge incident   | `PATCH /api/v1/activity/incidents/{id}`         | No              |
| Show Now               | `POST /api/v1/presentation-overrides`           | Summary         |
| End Show Now           | `POST /api/v1/presentation-overrides/{id}/stop` | Yes             |
| End operator Takeover  | `POST /api/v1/takeovers/{id}/cancel`            | Yes             |
| Change default content | `PUT /api/v1/screens/{id}/playlist-assignment`  | Yes             |

An action without confirmation sends on the first tap. Its progress shows in
its row.

### Command progress

`OperationTracker` in `TilecastOperations` follows each action of this Watch.
The progress continues when the sheet or the detail closes, and **Your
Actions** lists it. The tracker keeps the last eight actions of the
installation.

Each command has a new idempotency key. While an action of the same kind on the
same target is in progress, the Watch does not send it again. After the Server
queues the command, the tracker reads the detail every three seconds and finds
the command by ID or by idempotency key. It shows each state that the Server
records: waiting for the Player, received, running, done, failed with its safe
result code, expired, or cancelled. It shows "Done" only when the Player
reports success. After 90 seconds without a final state, it shows "Not
confirmed yet". The haptic feedback follows the reported state: success only
for "Done", failure for a failure.

### Show Now and default content

**Show Now** opens from the fleet, from a screen, and from a Display Group.
The steps are: target (from the fleet only), content, duration, and a summary
before it starts.

- The content picker shows recent content of this installation, search, the
  content type, and whether the content has something to play. Each search
  answer carries a sequence number, and an earlier answer is dropped.
  Selecting content goes back to the flow at once.
- The durations are 5, 15, 30, and 60 minutes, or until it is ended. The
  summary says that Show Now does not change the default content and that a
  Takeover keeps its priority.
- The progress shows each step from the Server and the Player: accepted by the
  Server, held back by a Takeover, preparing on the Player, then playing when
  the Player reports the content. A Show Now on a group counts the screens
  that play it.
- An active Show Now shows its time to the end with a system timer.
  **End** is available only for an override that the Server marks `endable`.
  The Server marks an emergency or life-safety Takeover as not endable. The
  Watch shows it, but never ends it.
- **Change Default Content** changes the permanent assignment. The Watch
  explains that the default plays only when no schedule, Show Now, or
  Takeover applies, and asks for confirmation.

### Not in the Watch app

The Watch app does not start a Takeover, reboot a device, change Server
settings, edit content, or keep presets. It has no Watch Live video, no Siri
support, no Action button support, and no Control Center controls.

## Handoff

The Watch, the iPhone, and the iPad publish an `NSUserActivity` for the page
that the person views, so that another device can continue it. The activity
types are in `NSUserActivityTypes` of both `Info.plist` files:

| Type                               | Published by                                  |
| ---------------------------------- | --------------------------------------------- |
| `org.tilecast.activity.fleet`      | Watch fleet screen                            |
| `org.tilecast.activity.screen`     | Watch screen detail                           |
| `org.tilecast.activity.group`      | Watch Display Group detail                    |
| `org.tilecast.activity.incidents`  | Watch Activity                                |
| `org.tilecast.activity.deployment` | Watch Player update detail                    |
| `org.tilecast.activity.studio`     | Tilecast for iOS, for the current Studio page |

`StudioActivity` in `TilecastClient` makes each activity:

- `userInfo` holds only the installation ID and the Studio path. It holds no
  credential, cookie, token, screenshot, or operational value.
- The Studio path comes from the Server (`studioPath` in each projection, and
  `updatesStudioPath`). The Watch and iOS do not make Studio paths. The path
  must pass the deep-link path validation.
- `webpageURL` is the path on the configured server address, which the app
  verified. A Mac continues the activity in its browser. No associated domain
  is necessary.
- Only `isEligibleForHandoff` is true. Search, public indexing, and prediction
  are off.
- The activity ends when the person signs out, changes the installation, or
  leaves the page.

Tilecast for iOS continues each type with `onContinueUserActivity`. It makes a
deep link from the installation ID and the path, and opens it through the
deep-link resolver of `StudioHost`. The resolver applies the same rules as a
`tilecast://` link: the installation must be a configured server, and the
path must be a valid Studio path. A continued activity only opens a page. It
never starts an action.

The iPhone also publishes the Studio page that it shows, so a Mac with the same
Apple Account can open that page in its browser. watchOS does not continue an
activity from another device, so Handoff goes only from the Watch to the iPhone
or the Mac.

## Complications and Smart Stack widgets

The widget extension reads only the `FleetSnapshot` files in the App Group. It
holds no credential and makes no network request. A snapshot holds counts,
screen and group names, statuses, favorites, and IDs. It holds no screenshot
and no incident text.

| Widget               | Families                              | Content                                                  |
| -------------------- | ------------------------------------- | -------------------------------------------------------- |
| Fleet Health         | Circular, rectangular, inline, corner | Screens online of the total; screens that need attention |
| Needs Attention      | Rectangular, circular                 | Count and the first screens; open incidents              |
| Screen Health        | Rectangular, circular, inline, corner | One screen, chosen in the widget configuration           |
| Display Group Health | Rectangular, circular, inline         | One Display Group, chosen in the widget configuration    |

Each widget has an App Intent configuration. The person can select the
installation, and the screen or the group. A screen or group entity ID is
`<installation ID>/<ID>`, so two installations never share an entity. A widget
that names an installation shows that installation, also when the Watch app
selects another server. A widget without an installation follows the selected
server. Each tap opens the Watch app with a `tilecast-watch://` link that
names the installation.

Each timeline has an entry now and an entry at each freshness limit, so a
widget becomes stale on time without a new snapshot. A stale widget shows
**Stale** and the time of its snapshot in every family, including the circular
family. It never shows a stale count as healthy. The Smart Stack relevance
score is high for a critical incident and medium for attention. A stale or
healthy entry has a score of zero. The widgets use the full-color, accented,
and vibrant rendering modes; `widgetAccentable()` marks the title.

RelevanceKit contexts describe dates, places, and activities. Fleet attention
is none of these, so the widgets use `TimelineEntryRelevance`.

There is no countdown widget for Show Now. The fleet snapshot does not carry
end times, and a widget makes no network request to get them.

## Player update Live Activity

The iOS app shows one Live Activity for each running Player update deployment
of the connected server. It appears on the Lock Screen, in the Dynamic Island,
and in the Smart Stack of the paired Watch (`supplementalActivityFamilies`).

- The numbers are the target counts of the deployment: completed, in
  progress, failed, blocked, and cancelled. The activity shows no percentage.
- While the app is in the foreground, it reads `GET /api/v1/operations/fleet`
  once a minute. It starts an activity for a new deployment and updates the
  others. For a deployment that left the fleet list, it reads
  `GET /api/v1/operations/deployments/{id}`.
- Each update sets a stale date 15 minutes later. A stale activity shows its
  last check time.
- When the deployment ends, the activity shows the outcome: finished, finished
  with problems, or cancelled. It stays for 15 minutes.
- When the app signs out or connects to another installation, it ends the
  activities of the previous server.
- The app does not update an activity in the background, so the counts stop
  when the app leaves the foreground. The stale date then marks the activity.
  Remote updates through push are planned. See the ADR.

## Localization and accessibility

Each target has its own String Catalog in English, Spanish, and Russian.
`apps/ios/scripts/check-localization.py` checks all four targets. Counted
strings use plural variations.

The accent color is the Tilecast accent, `#3E6FE0`. Green is healthy, orange is
degraded, red is offline, critical, or destructive, the accent is work in
progress, and gray is unknown or stale. Every status pairs its color with a
symbol and text. Rows combine their
elements for VoiceOver. Actions report success and failure with semantic
haptics. The screens use system fonts and Dynamic Type, and lists scroll with
the Digital Crown.

## Verification

- `swift test` in `apps/ios/TilecastKit` runs the operations, relay,
  snapshot, command progress, delegation, and `StudioHost` session tests on
  macOS.
- The `Tilecast` scheme builds the iOS app with the embedded Watch app and
  both widget extensions.
- The `TilecastWatch` scheme builds the Watch app alone. In Debug builds, the
  launch argument `-TilecastWatchFixture` gives the app one server and canned
  Server answers, so the screens can be checked in a simulator without a
  paired iPhone. `-TilecastWatchFixtureState empty`, `unreachable`, or
  `takeover` selects another scenario. Commands, group commands, and Show Now
  move through their states as a Player reports them.
- The Server tests `TestOperationsProjections*` and `TestWatchDelegation*` run
  against PostgreSQL.

Simulator checks on a small watch and on Apple Watch Ultra, WatchConnectivity
between real devices, complication placement, Live Activities on a device,
and App Store signing need a person with the devices and the signing team.
