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

- watchOS 26 or later. The app has no feature that needs watchOS 27.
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

When the Watch holds its own grant, it uses that grant. Otherwise it uses the
iPhone when the iPhone is reachable. When neither is available, the Watch shows
cached values with their age and refuses every action.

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
| `FavoritesUpdate`  | Watch → iPhone | User info transfer                         | Favorite screen IDs of one server                    |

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

The fleet screen shows the installation name, screens online out of the total,
the screens that need attention, open incidents, favorites, and active
operations: Player updates, temporary presentations, and Takeovers. The numbers
come from `GET /api/v1/operations/fleet`. Incidents show only when the account
can read Activity.

**Servers** lists the servers of the iPhone. Selecting a server clears the
values of the previous server.

### Screen list

The list comes from `GET /api/v1/operations/screens`. Screens that need
attention come first. A swipe adds or removes a favorite.

### Screen detail

The detail comes from `GET /api/v1/operations/screens/{id}`. It shows:

- the computed status and the playback health;
- what the Player reports it plays, what the Server expects, and the source of
  that expectation;
- temporary content and Takeovers on the screen;
- the next scheduled changes;
- the latest screenshot and its capture time;
- open incidents;
- the available actions, or the reason that none is available;
- recent commands and their states;
- the platform, Player version, last heartbeat, and Display Group.

### Previews

The detail follows the Studio preview lease rules. See
[Live previews](live-previews.md#studio-and-native-clients).

- While the detail is visible and the scene is active, the Watch renews the
  lease and reads the detail every 30 seconds.
- The task ends when the detail closes, when the wrist goes down, or when the
  app goes to the background. The lease then expires.
- The Watch requests the image with `maxWidth=420`. It fetches a new image only
  when the capture time changed.
- **New Screenshot** asks for a capture now and reads the detail until a new
  capture time arrives, for up to 18 seconds.
- The image shows with its capture time. It is a still image, not video.
- When Always On dims the display, the Watch hides the screenshot.
- Images stay in memory. The Watch writes no image to disk.

### Activity

The activity screen comes from `GET /api/v1/operations/activity`: incidents,
failed and expired commands, and finished Player updates. A person who can
manage incidents can acknowledge an open incident.

## Actions

The Watch offers only the actions that the detail lists as available. The
Server computes availability from the capability, the credential scope, the
screen state, and the Player and display support.

| Action                 | Endpoint                                        | Confirmation |
| ---------------------- | ----------------------------------------------- | ------------ |
| Identify               | `POST /api/v1/screens/{id}/commands`            | No           |
| Sync Content           | `POST /api/v1/screens/{id}/commands`            | No           |
| Reload Playback        | `POST /api/v1/screens/{id}/commands`            | Yes          |
| Restart Player         | `POST /api/v1/screens/{id}/commands`            | Yes          |
| Turn Display On        | `POST /api/v1/screens/{id}/commands`            | No           |
| Turn Display Off       | `POST /api/v1/screens/{id}/commands`            | Yes          |
| New Screenshot         | `POST /api/v1/screens/{id}/preview-session`     | No           |
| Acknowledge incident   | `PATCH /api/v1/activity/incidents/{id}`         | No           |
| Show Now               | `POST /api/v1/presentation-overrides`           | Summary      |
| End Show Now           | `POST /api/v1/presentation-overrides/{id}/stop` | Yes          |
| End operator Takeover  | `POST /api/v1/takeovers/{id}/cancel`            | Yes          |
| Change default content | `PUT /api/v1/screens/{id}/playlist-assignment`  | Yes          |

### Command progress

Each command has a new idempotency key. After the Server queues the command,
the Watch reads the screen detail every three seconds and finds the command by
ID or by idempotency key. It shows each state that the Server records: waiting
for the Player, received, running, done, failed with its safe result code,
expired, or cancelled. It shows "Done" only when the Player reports success.
After 90 seconds without a final state, it shows "Not confirmed yet".

### Temporary and default content

- **Show Now** starts a Quick Present on the screen with content from
  `GET /api/v1/operations/content`. Durations are 5, 15, 30, and 60 minutes,
  or until it is ended. The Watch shows the content, target, and duration
  before it starts, and the screen detail after. The Server applies Takeover
  precedence: a Takeover still wins.
- **End** is available only for an override that the Server marks
  `endable`. The Server marks an emergency or life-safety Takeover as not
  endable. The Watch shows it, but never ends it.
- **Change Default Content** changes the permanent assignment. The Watch
  explains that the default plays only when no schedule, Show Now, or
  Takeover applies, and asks for confirmation.

### Not in the Watch app

The Watch app does not start a Takeover, reboot a device, change Server
settings, or edit content. It has no Watch Live video, no Siri support, and no
Control Center controls.

## Complications and Smart Stack widgets

The widget extension reads only the `FleetSnapshot` files in the App Group. It
holds no credential and makes no network request. A snapshot holds counts,
screen names, statuses, and screen IDs. It holds no screenshot and no
incident text.

| Widget          | Families                              | Content                                                  |
| --------------- | ------------------------------------- | -------------------------------------------------------- |
| Fleet Health    | Circular, rectangular, inline, corner | Screens online of the total; screens that need attention |
| Needs Attention | Rectangular, circular                 | Count and the first screens; open incidents              |
| Screen Health   | Rectangular, circular, inline         | One favorite screen, chosen with an App Intent           |

Each timeline has an entry now and an entry at each freshness limit, so a
widget becomes stale on time without a new snapshot. A stale widget shows the
time of its snapshot. The Smart Stack relevance score is high for a critical
incident, medium for attention, and low otherwise. A tap opens the Watch app at
the screen list or at the screen. The widgets use the system rendering modes;
`widgetAccentable()` marks the title.

RelevanceKit contexts describe dates, places, and activities. Fleet attention
is none of these, so the widgets use `TimelineEntryRelevance`.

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
- The app does not update an activity in the background. Remote updates
  through push are planned. See the ADR.

## Localization and accessibility

Each target has its own String Catalog in English, Spanish, and Russian.
`apps/ios/scripts/check-localization.py` checks all four targets. Counted
strings use plural variations.

Every status pairs its color with a symbol and text. Rows combine their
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
  paired iPhone.
- The Server tests `TestOperationsProjections*` and `TestWatchDelegation*` run
  against PostgreSQL.

Simulator checks on a small watch and on Apple Watch Ultra, WatchConnectivity
between real devices, complication placement, Live Activities on a device,
and App Store signing need a person with the devices and the signing team.
