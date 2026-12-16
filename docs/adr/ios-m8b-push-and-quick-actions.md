# ADR: Apple platform notifications and operational integrations

Status: accepted for the operational integration architecture. Remote push
delivery is a planned feature. This record sets the rules that the feature
must follow.

This record replaces the Milestone 8B proposal for push notifications and
screen quick actions. The Milestone 8B options are kept in
[Push delivery options](#push-delivery-options).

## Context

Tilecast for iOS hosts Tilecast Studio. Its architecture rules keep product
features in Studio. See [Tilecast for iOS and iPadOS](../ios-app.md).

Operators also need a small view of the fleet away from a full Studio page:

- a glance at fleet health on a watch face or on the Smart Stack,
- a short inspection of one screen and its latest screenshot,
- a small set of safe actions, and confirmation that each action took effect,
- the progress of a Player update without an open app.

Studio cannot run in a watchOS app, a widget, a complication, or a Live
Activity. These surfaces need native UI. Three facts limit the design:

- **One APNs identity.** The official app has one bundle identifier and one
  Apple Push Notification service (APNs) identity. Only the holder of the APNs
  authentication key (a `.p8` key of the Apple developer team) can send a push
  notification to that app.
- **Self-hosting.** A self-hosted Tilecast Server must never receive the APNs
  provider key of the official app. With that key, every server operator could
  send a notification to every person who uses the app, and the project could
  not take the key back from one operator.
- **Rotating refresh tokens.** A `tilecast-ios` refresh token is single use.
  The Server revokes the whole grant when a rotated token is presented again.
  Two processes that rotate the same token sign the app out.

## Decision

### 1. Native operational surfaces

The app family gets these native surfaces:

| Surface                                                      | Process                          | Data source                                                      |
| ------------------------------------------------------------ | -------------------------------- | ---------------------------------------------------------------- |
| Apple Watch app: Glance, Inspect, Act                        | watchOS app                      | Operations projections, through the iPhone or its own credential |
| Watch complications and Smart Stack widgets                  | watchOS WidgetKit extension      | Snapshots that the Watch app writes to its App Group             |
| Player update Live Activity, including the Watch Smart Stack | iOS app and iOS widget extension | Deployment progress that the iOS app reads                       |

These surfaces show a compact view of state that the Server owns. They do not
copy Studio pages. Editors, administration, and full resource management stay
in Studio.

The surfaces read the fleet only through the operations projections
(`/api/v1/operations/*`). Each projection comes from the same authority as
Studio. See [Operational status for native clients](../operations-status.md).
The surfaces do not compute screen status, playback health, attention,
incident state, playback resolution, or deployment state themselves.

An action uses the existing endpoint of that action, for example a persistent
Player command, Quick Present, or an incident acknowledgement. The Server
checks each action. The client shows the result only after the Server reports
it. An accepted request is not a success.

### 2. Credentials

Each process that refreshes a credential has a grant of its own. Two processes
never share one rotating refresh token.

- **iOS app.** The app keeps its `tilecast-ios` grant, as before.
- **Apple Watch.** The Watch gets a separate `tilecast-watchos` grant. The
  iPhone delegates it. The Watch makes a PKCE verifier and sends only the
  challenge to the iPhone over WatchConnectivity. The iPhone asks the Server
  for a single-use delegation code with its own bearer credential. The Watch
  redeems the code with the verifier at the general token endpoint. The new
  grant is a child of the iPhone grant. Revocation of the iPhone grant,
  sign-out, and reuse detection on the parent revoke the child. The person can
  also revoke the Watch grant on its own in account security. The Watch keeps
  its refresh token in its own Keychain and refreshes on its own.
- **Widgets, complications, and Live Activities.** These extensions hold no
  credential. They read snapshots that their app writes to an App Group
  container. An interactive widget runs only a low-risk intent, such as a
  refresh of the snapshot, or opens the app.
- **A future Notification Service Extension.** If the extension must fetch
  incident details, it gets a delegated grant of its own, as the Watch does.
  It must never rotate the app's refresh token.

A Watch credential, a delegation code, a PKCE verifier, and a refresh token
never go into a WatchConnectivity application context, a complication
snapshot, a log, or a URL. The Watch connects only to a server address that
passes the shared address policy, with system TLS evaluation.

### 3. Local updates first

The first release uses no remote push:

- The Watch app refreshes when it is visible, and asks the iPhone for an
  immediate answer when the iPhone is reachable.
- The iPhone sends fleet snapshots to the Watch with WatchConnectivity. A
  snapshot is a summary, not a command. The Watch shows the age of every
  snapshot.
- Complications and widgets reload their timelines from the App Group
  snapshot after the Watch app or the iPhone writes a new one.
- A Player update Live Activity starts on the iPhone and updates while the app
  runs. When the app cannot update it, the Live Activity shows its last update
  time and becomes stale at a set time.

A time-sensitive command never goes through a deferred WatchConnectivity
transfer. The Watch sends a command only as an immediate message to a
reachable iPhone or as a direct request to the Server. When neither is
available, the Watch refuses the action and says why. It does not queue a
disruptive action for later.

### 4. Remote push is a general notification channel

Remote push is planned as a channel of the existing notification system. See
[Notifications](../notifications.md). It follows the incident model: one
message when an incident opens and one when it recovers. It is not a second
alerting system, and it is not a Watch feature.

The rules for the channel:

- **Token kinds.** An APNs device token addresses the app for alert
  notifications. An ActivityKit push token addresses one Live Activity. A
  push-to-start token lets the Server start a Live Activity. The Server stores
  each kind separately, for each native grant and each installation, and
  deletes them at sign-out, at grant revocation, at a changed installation,
  and when APNs reports a token as invalid.
- **Payload.** A payload carries no secret and no incident content that a
  relay must not see. It carries a category and identifiers. The app fetches
  details from the person's own Server.
- **Delivery.** The Server code for APNs is generic and ships no key. A
  custom-signed deployment can use its own APNs key (option B below). An
  optional relay for the official app (option A below) needs its own decision
  about operation, custody, cost, and privacy before the project builds it.
- **Fallback.** Email and webhooks continue when push is off or fails.
- **Key custody.** The official APNs key never leaves the custody of the
  project. It is never distributed to a self-hosted Server.

### 5. Out of scope for the first release

Siri, an extensive set of App Intents and Shortcuts, the Action button,
Control Center controls, Double Tap, Watch Live video, editors, server
administration, emergency Takeover initiation, and physical-device reboot are
not part of the first release. An ordinary Watch action never ends or
displaces an emergency or life-safety Takeover.

## Push delivery options

### A. An optional Tilecast-operated push relay

The project runs a relay that holds the APNs key of the official app. A Server
registers with the relay, and the relay sends the notification to APNs.

- The relay sees a device token, an opaque installation identifier, and a
  timestamp. It must not see incident content.
- The Server works without the relay. The operator turns push on.
- The project takes on uptime, key custody, abuse handling, rate limits, cost,
  and a privacy policy that a school or a government office can accept.
- The official relay is a proprietary-cloud dependency for the people who use
  it. The documentation must say so.

### B. Bring your own APNs credentials, for custom-signed deployments

An organization builds and signs its own copy of the app with its own bundle
identifier and its own Apple developer account. It puts its own APNs key in
the Server configuration. The Server sends to APNs directly.

- No third party sees data. Apple sees the device token and the payload size.
- The organization needs an Apple developer account, a signing pipeline, and a
  way to distribute the app. It cannot use the App Store build.
- The `.p8` key is a secret at rest. It needs the same care as the TOTP
  secret: no logs, no export, an environment variable or a file that the
  operator owns, and a backup note. See
  [Multi-factor authentication](../multi-factor-authentication.md).

### C. Local notifications only

The app schedules local notifications for times that it already knows. iOS
does not guarantee when a background refresh runs, so the app cannot report a
screen incident within a minute.

| Question                        | A. Relay                 | B. Own APNs key              | C. Local only |
| ------------------------------- | ------------------------ | ---------------------------- | ------------- |
| Works with the App Store app    | Yes                      | No                           | Yes           |
| Works without a project service | No, for the official app | Yes                          | Yes           |
| Prompt delivery of an incident  | Yes                      | Yes                          | No            |
| Setup for a small organization  | A switch                 | An Apple account and a build | None          |
| Third party sees a device token | The relay operator       | Apple only                   | Nobody        |
| New secret to protect           | Per-installation secret  | The `.p8` key                | None          |

The options are not exclusive. The channel can offer A for the App Store app
and B for custom builds, with C and the Watch snapshot updates as the fallback.

## Constraints for later work

- A tap on a notification on iOS builds a `DeepLink` and calls
  `StudioHost.open(_:)`. There is no second routing path on iOS.
- A notification action calls the Server through the generated client and the
  bearer transport. It never uses the Studio cookie.
- Detect each feature with capability negotiation or an open response schema,
  never with a version comparison.
- The Server, any relay, and the apps stay usable without a proprietary cloud
  service.

## Open questions

1. Does the project want to operate a relay? If it does, who holds the key,
   who pays, and what does the privacy policy say?
2. Which incident categories deserve a push notification, and how does a
   person choose them?
3. Which App Intents give a benefit that a Studio page and the Watch app do
   not give, and what confirmation does a destructive intent need?
