# Tilecast for iOS and iPadOS

**Reading guide:** Architecture and security rules below are normative. Milestone numbers explain when features were introduced; they are not a current implementation backlog. Confirm native API availability and current app behavior against `apps/ios/` and its architecture tests before changing platform boundaries.

The Tilecast iOS app is a native-first management app. SwiftUI owns application navigation, the everyday operational surfaces, and the system integrations. Embedded Studio, the React frontend loaded from the configured server, stays the interface for editors, advanced administration, plugin interfaces, and everything the app does not show natively. The Server stays the authority for state, permissions, and validation. Shared contracts connect the three. See [ADR: native-first Tilecast for iOS and iPadOS](adr/ios-native-studio.md).

The app is in `apps/ios`. It targets iOS 26 and iPadOS 26 and later, uses Swift 6 with complete concurrency checking. Its only package dependencies are Apple's Swift OpenAPI Generator, OpenAPI Runtime, OpenAPI URLSession transport, and HTTP Types.

## Architecture rules

These rules apply to every change to the app and to every Studio change that affects it. Review a native feature against them before you design it.

1. The Server owns business logic, resource state, permissions, and validation. Native surfaces and Studio show what the Server reports and act through its endpoints.
2. Adding a Studio route must not require a Swift change. Native navigation comes from the navigation catalog, which the Server and Studio build from Studio's route metadata. The app shows a destination natively only when `NativeDestinations` names it and the Server reports the feature that the native surface needs.
3. Plugin interfaces are always Studio interfaces. A plugin author never builds iOS UI.
4. Editors stay in Studio: Layout, Playlist, Widget, Data Source, and Schedule editors.
5. Native surfaces browse, inspect, and run simple supported actions through existing endpoints. Overview, Fleet, Screen detail, and Display Groups are native. Complex resource management, Campaigns, Activity, dependency tools, and administration stay in Studio. A native surface offers Open in Studio when the Server supplies a Studio path.
6. Native UI is for app navigation, everyday surfaces built on Server contracts, system integrations, and UI generated from a shared contract. A native resource uses system menus built from the shared action model, never Studio's action-menu presentation.
7. Do not copy a domain state machine into Swift only to change its appearance.
8. Never give a native OAuth token, refresh token, password, or other long-lived secret to page JavaScript.
9. Use generic bridge messages. Add a page-specific message only when a generic navigation or presentation message cannot express the task.
10. Detect features with capability negotiation, not with server or app version comparisons.
11. Browser Studio is a first-class client. Studio must work the same when no native host is present.
12. Studio cannot run on Apple Watch, in a widget, or in a Live Activity. These surfaces may have small native operational workflows: Glance, Inspect, and Act. They read the fleet only through the operations projections, take each action through its existing endpoint, and show only results that the Server reports. Rules 4, 5, and 7 still apply to them. See [Tilecast for Apple Watch](watchos-app.md) and [ADR: Apple platform notifications and operational integrations](adr/ios-m8b-push-and-quick-actions.md).

`apps/ios/scripts/check-architecture.sh` enforces the mechanical parts of these rules in CI. It fails when app sources:

- name a Studio route, or name a Studio navigation destination outside `Tilecast/Features/Navigation/NativeDestinations.swift`;
- use Studio's action-menu presentation, or a transport, credential, cookie, or page script of their own, in the native surfaces (`Features/Operations`, `Features/Actions`, `Features/Navigation`);
- use a WebKit script message handler, a user content controller, or `callJavaScript` outside `TilecastCore/Bridge/`;
- inject a user script, call `evaluateJavaScript`, or register a message handler that does not reply;
- run any script other than the static bridge receiver script;
- reach the Keychain, cookies, files, or the network from the bridge;
- add an App Transport Security exception other than `NSAllowsLocalNetworking`;
- bypass certificate evaluation;
- read the Photos library or ask for its permission;
- give native media intake an HTTP client of its own, or let it reach a web page, a cookie, the Keychain, or an authorization header;
- create a custom haptic pattern, or present a share sheet outside `SystemSharePresenter`;
- claim associated domains, because Tilecast installations use unrelated domains.

Tests can use Studio paths and destination identifiers as data.

## Components

| Part                     | Location                                                                                                   | Responsibility                                                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| App target               | `apps/ios/Tilecast/`                                                                                       | SwiftUI scenes, adaptive tab/sidebar navigation, server switching, add-server flow, connection states, localized text                                                          |
| `TilecastClient`         | `apps/ios/TilecastKit/Sources/TilecastClient/`                                                             | Server profiles, address policy, installation identity, and native authentication. It builds for iOS and watchOS                                                               |
| Native authentication    | `apps/ios/TilecastKit/Sources/TilecastClient/Auth/`                                                        | Sign-in callback checks, the iOS session client, the Watch token client, the credential store, `NativeAuthSession`, bearer transport                                           |
| `TilecastCore`           | `apps/ios/TilecastKit/Sources/TilecastCore/`                                                               | WebKit storage, navigation policy, and Studio hosting. It re-exports `TilecastClient` and is iOS only                                                                          |
| `TilecastOperations`     | `apps/ios/TilecastKit/Sources/TilecastOperations/`                                                         | The operations client, the Watch relay, command progress, fleet snapshots, and the Live Activity model. See [Tilecast for Apple Watch](watchos-app.md)                         |
| `TilecastAPI`            | `apps/ios/TilecastKit/Sources/TilecastAPI/`                                                                | The API client, generated at build time from `docs/openapi.yaml`. It contains no hand-written code. `TilecastAPIWatch` is the same client for watchOS                          |
| Native bridge            | `apps/ios/TilecastKit/Sources/TilecastCore/Bridge/`                                                        | The only code that handles page scripting: the message handler, protocol validation, and the receiver call                                                                     |
| Native navigation model  | `apps/ios/TilecastKit/Sources/TilecastCore/Navigation/`                                                    | The navigation catalog, the Server catalog reader, native selection and handoff, and icon tokens                                                                               |
| Native surfaces          | `apps/ios/Tilecast/Features/Overview/`, `Operations/`, `MediaLibrary/`, `Content/`, `Library/`, `Actions/` | Overview, Fleet, Screen detail, Display Groups, the Media library, the playlist, Layout, and schedule browsers, the operations and library stores, and the shared action model |
| Server navigation        | `apps/server/internal/studionav/`                                                                          | The generated navigation manifest and the `GET /api/v1/navigation` resolver                                                                                                    |
| Deep links               | `apps/ios/TilecastKit/Sources/TilecastCore/DeepLinks/`                                                     | The `tilecast-ios://open` URL, its path rules, and the resolver that `StudioHost` runs                                                                                         |
| Media intake             | `apps/ios/TilecastKit/Sources/TilecastCore/Media/`                                                         | Temporary staging, the resumable uploader, and the intake coordinator. It has no user interface                                                                                |
| System integrations      | `apps/ios/Tilecast/Features/System/`, `Features/Media/`                                                    | Semantic haptics, the share adapter, the deep-link notice, and the media pickers and progress sheet                                                                            |
| Watch companion          | `apps/ios/Tilecast/Features/Watch/`                                                                        | WatchConnectivity, the Watch relay and delegation, and the Player update Live Activities                                                                                       |
| Watch app and widgets    | `apps/ios/TilecastWatch/`, `TilecastWatchWidgets/`                                                         | Tilecast for Apple Watch, its complications, and its Smart Stack widgets                                                                                                       |
| iOS widgets              | `apps/ios/TilecastWidgets/`                                                                                | The Player update Live Activity on the Lock Screen, in the Dynamic Island, and on the Watch                                                                                    |
| Bridge contract          | `packages/native-bridge-schema/`                                                                           | The language-neutral protocol, icon tokens, and the shared fixtures that Studio and the app run                                                                                |
| Studio native host       | `apps/dashboard/src/native-host/`                                                                          | Studio's side of the bridge: detection, capability negotiation, catalog, state, and requests                                                                                   |
| Core tests               | `apps/ios/TilecastKit/Tests/`                                                                              | Swift Testing suites; run on macOS with `swift test` and on the iOS Simulator                                                                                                  |
| UI tests                 | `apps/ios/TilecastUITests/`                                                                                | Smoke tests against a loopback fixture server; no network access                                                                                                               |
| Build settings           | `apps/ios/Config/*.xcconfig`                                                                               | All build settings; the project file holds none                                                                                                                                |
| CI and repository checks | `apps/ios/scripts/`                                                                                        | Simulator selection, localization parity, architecture boundaries                                                                                                              |

`TilecastClient`, `TilecastCore`, and `TilecastOperations` hold no user-visible strings, so each app target maps their error values to localized text.

## Servers

A server profile (`ServerProfile`) records one Tilecast installation:

- a stable local UUID that is never sent to the server;
- a display name, which defaults to the organization name;
- the normalized server address;
- the installation ID and organization name from the server identity;
- the authentication mode;
- the identifier of the server's persistent WebKit data store;
- the last Studio path, for state restoration;
- creation and last-opened times.
- the search partition of the current sign-in, a random value that is never sent to the server. See [On-device search](#on-device-search).

Profiles contain no secrets. `ServerDirectory` stores them as JSON in Application Support, excluded from backups, because each profile refers to WebKit storage on this device only. One profile exists for each installation. The app refuses to add an installation a second time under another address.

### Address policy

`ServerAddressPolicy` applies the product-wide server address floor. It runs the shared corpus in `packages/player-contracts/fixtures/server-url-policy.json`, the same corpus the Linux, Android, and Edge Players run:

- a bare host means HTTPS, and explicit ports are kept;
- only HTTP and HTTPS are accepted, and HTTPS is never downgraded;
- plain HTTP is accepted only for private IPv4, IPv4 link-local, loopback, `localhost`, and `.local` hosts;
- user information, paths, queries, and fragments are refused.

The iOS policy also accepts `http://[::1]` for simulator development. It does not accept IPv6 link-local addresses, because their zone identifiers make a stored address specific to one network interface.

### Server update recommendations

Once the verified Studio page is ready, the app checks the connected server's
release version through the existing authenticated `systemStatus` operation.
The check runs again when another server opens or the app returns to the
foreground. Only an older, recognizable release produces a recommendation.
Unknown versions, unavailable diagnostics and insufficient permissions are
silent; this is not a compatibility gate and does not change capability
negotiation.

The notice is dismissible per configured installation and server/app version
pair. View Update opens the existing System > Updates page inside Studio,
where Managed uses its signed release, backup, installation and recovery
workflow, and Container describes the host-side upgrade process. Releases
before 1.6 instead open the public server upgrade guide. The app does not
perform a privileged update itself, request new permissions, or change the
server's release channel.

### Nearby servers

Find Nearby Servers starts a Network framework `NetworkBrowser` for
`_tilecast._tcp.local.` with TXT records. The app declares
`_tilecast._tcp` in `NSBonjourServices`. The search stops when the
app leaves the foreground, starts a scan or identity check, or closes
address entry. Local Network denial leaves manual entry available.

Each update replaces the list. The app checks up to 256 records per
update and rejects records larger than 1300 bytes. It requires the
[four discovery fields](mdns-discovery.md) and groups results by UUID.
It prefers an explicit HTTPS Studio origin, then an HTTPS base URL.
It never probes a record until the user selects it. The returned
installation ID must match the selected record, including on retry.

Add to Tilecast in Studio network settings encodes only the configured
Studio origin. Add Server uses the same camera adapter as Pair Screen.
It accepts only a server origin and never opens the scanned URL directly.
All three entry methods use `ServerSetup` and require confirmation before
`ServerDirectory` saves a new profile. Discovery cannot update a profile.

### Installation identity

Before the app adds a server, and again each time it opens one, it reads `GET /api/v1/system/identity` with an ephemeral `URLSession` that shares no cookies with Studio. It refuses redirects, uses no credential store and stops after 16 KiB. The document must report `product: tilecast` and API version `v1`.

The app binds each profile to the installation ID it reported when it was added. If the address later reports a different installation, the app does not load Studio, so the old installation's session cookie is not sent to it. The user can remove the profile, or accept the new installation. Acceptance deletes the old website data and gives the profile a new data store. This is the rule Players follow before they send a stored credential.

`InstallationIdentity` is the one hand-written API model in the app. It is the version-independent bootstrap document that every client reads before it knows anything else about a server. All other endpoints use the generated client. See [Generated API client](#generated-api-client).

## Studio hosting

The app uses the iOS 26 SwiftUI WebKit API, `WebPage` and `WebView`. It does not wrap `WKWebView` in a `UIViewRepresentable`.

### One main page

`StudioHost` owns exactly one main `StudioPage`, for the active server. Native navigation must not create a page for each tab. Switching servers closes the old page before the next one is built. Studio owns routing inside the page: React Router state, unsaved-change blockers, redirects, loaders, plugin routes, and URL state.

Native code loads a URL only to start the page, to restore the last path at launch, or to recover from a failure. Native navigation sends a navigation request to Studio through the bridge, and React Router performs it. Native code never changes the page URL for a routine route change, because that would bypass the unsaved-change blockers.

The same `StudioPage` and `WebPage` stay in use while the user moves between native tabs, More, and sidebar rows. A destination change does not reload the page.

A `WebPage` can have only one `WebView`. SwiftUI can build a new view before it removes an old view, for example when the selected tab changes. The app therefore creates one `WebView` for the page and never moves it. Each layout marks the area for Studio with a `StudioSlotView`: the fallback content area, the selected tab, or the More tab. `StudioOverlay` places the one web view over the active area. While the More list covers Studio, the web view stays in place but is hidden.

Native back and forward gestures are off, because React Router owns history. Link previews are off, because a preview loads outside the navigation policy.

### Website data isolation

Each server has its own persistent `WKWebsiteDataStore`, created with `WKWebsiteDataStore(forIdentifier:)`. Cookies, cache, local storage, IndexedDB, and service workers never cross between installations. Every page for one server uses that server's store: the main page, the auxiliary page, and the presentation page that Milestone 4 adds.

Removing a server deletes its data store. WebKit keeps the state of a live store object in memory, so the app first removes every data type from the store and then deletes the store identifier. At launch, the app deletes any store that no profile refers to, for example after the app ended between removing a profile and deleting its store.

### Navigation policy

The main frame shows only the configured server's origin (scheme, host, and port). The page holds the Studio session and, from Milestone 2, the native bridge, so a different site must never replace it.

| Request                                               | Result                                           |
| ----------------------------------------------------- | ------------------------------------------------ |
| Main frame, server origin                             | Load                                             |
| Main frame, other `http` or `https` origin            | Open in the system browser                       |
| New window (`target="_blank"`), server origin         | Open in the auxiliary page                       |
| New window, other `http` or `https` origin            | Open in the system browser                       |
| `mailto:`, `tel:`, `sms:`                             | Open with the system handler                     |
| Subframe `http`, `https`, `about`, `data`, `blob`     | Load; the Studio Content Security Policy decides |
| Download or attachment                                | Refuse and show a notice                         |
| Any other scheme, including `javascript:` and `file:` | Refuse                                           |

The auxiliary page shows a same-origin page that Studio opened in a new window, in a sheet, so the main page keeps its state. At most one auxiliary page exists. A new-window request from the auxiliary page loads in place. The auxiliary page has its own WebKit configuration, so it does not get the native bridge.

### File chooser

A `WebPage` with no dialog presenter cancels every file chooser, so a Studio upload button would do nothing. The app gives each Studio page a `StudioDialogPresenter` (`WebPage.DialogPresenting`) that answers `<input type="file">` only. WebKit exposes only whether the input allows multiple files, so the app cannot read the accepted types.

- Only a frame of the server's own origin can open a chooser.
- `SystemFileInputPicker` shows an action sheet with **Photo Library** and **Choose Files…**. The Photos picker (`PHPickerViewController`) runs out of process and needs no Photos permission. The document picker returns copies in temporary space.
- WebKit gives the page access to exactly the chosen files. Studio uploads them with its own uploader, as in a browser, so this path needs no native credential.
- JavaScript alerts, confirmations, and prompts keep WebKit's defaults.

Native media intake is a separate path. When the app has a native credential, Studio asks the app to upload, and no file goes through the page.

### Loading mark

During server verification and Studio page loading, the app shows the animated
Tilecast cast mark without the wordmark. Native presentation loading uses the
same mark. SwiftUI draws the paths from
`.github/logos/animated/tilecast-mark-cast-black.svg` with the same animation
timing. The mark uses the current foreground color. Reduce Motion shows the
static mark. The animation pauses while the scene is inactive.

### Recovery

If the web content process ends, for example while the app is in the background, the page reloads. If the process ends more than twice in 30 seconds, the app shows an error with a retry control.

## Native bridge

The native bridge is a small, versioned protocol between Studio and the app. `packages/native-bridge-schema` is the contract. It contains JSON only: `schema-v1.json`, `icon-tokens.json`, and `fixtures/messages-v1.json`. The TypeScript and Swift implementations both run the shared fixtures, so neither implementation is the normative protocol.

### Transport

- Studio calls the one script message handler, `tilecastNative`, with `window.webkit.messageHandlers.tilecastNative.postMessage(message)`. The handler is a `WKScriptMessageHandlerWithReply`, so every message gets one reply.
- The app registers the handler through `WebPage.Configuration.userContentController`. It injects no user script.
- The app sends a message to Studio with `WebPage.callJavaScript`. The function body is static. It calls `window.tilecastNativeReceiver(message)` and passes the message as an argument. The app never builds script source from message content.
- All of this code is in `TilecastCore/Bridge/`. The architecture check fails when page scripting occurs anywhere else.

### Security

The bridge is privileged. The app applies these rules:

- Only the main Studio page has the handler. The auxiliary page has a different configuration without it.
- The bridge refuses a message from a subframe, from a content world other than the page world, and from any origin other than the configured server origin. The refusal is a `forbidden` reply.
- The bridge validates the envelope and the payload before it dispatches a message. An unknown message type gets an `unknown_type` reply. A malformed message gets a `malformed` reply. Another protocol version gets an `unsupported_version` reply.
- The user content controller holds the handler. The handler holds the bridge weakly, so the page and the bridge do not keep each other alive. Closing the page removes the handler and clears the navigation state.
- The bridge carries presentation data, navigation data, credential-free sign-out coordination, and bounded system-integration requests and results. The explicit file export integration is the only stream of user-requested export bytes; it provides no native file-read or arbitrary path access. The bridge does not expose native credentials, passwords, OAuth or refresh tokens, session cookies, Keychain values, or CSRF tokens.

### Version 1 messages

| Type                            | Direction        | Purpose                                                                          |
| ------------------------------- | ---------------- | -------------------------------------------------------------------------------- |
| `config/get`                    | Studio to native | Studio asks for the protocol version and capabilities                            |
| `frontend/ready`                | Studio to native | Studio finished its host integration. The app accepts it more than one time      |
| `navigation/catalog`            | Studio to native | A complete snapshot of navigation destinations that replaces the previous one    |
| `navigation/state`              | Studio to native | The destination that Studio resolved for its current location, and the path      |
| `navigation/request`            | native to Studio | The app asks Studio to open a destination by its opaque identifier               |
| `navigation/chrome`             | Studio to native | Main page only. The page title and, for a drill-in page, the name of its parent  |
| `navigation/back`               | native to Studio | Main page only. The user tapped the native back button. The payload is empty     |
| `auth/sign-out-request`         | native to Studio | The app asks Studio to sign out with its normal logout                           |
| `auth/signed-out`               | Studio to native | Studio completed its logout. The payload is empty                                |
| `presentation/open`             | Studio to native | Main page only. Ask for a native presentation of a `/__native/modal` route       |
| `presentation/ready`            | Studio to native | Presentation page only. Its Studio is signed in and receives presentations       |
| `presentation/update`           | Studio to native | Presentation page only. A new header snapshot, size, or dismissibility           |
| `presentation/close`            | Studio to native | Presentation page only. Dismiss the presentation                                 |
| `presentation/navigate`         | Studio to native | Presentation page only. Dismiss, then navigate the main page to a Studio path    |
| `presentation/show`             | native to Studio | Presentation page only. Show this route for this presentation, without a load    |
| `presentation/action`           | native to Studio | Presentation page only. The user chose a header action                           |
| `presentation/dismissed`        | native to Studio | Presentation page only. The sheet went away                                      |
| `presentation/ended`            | native to Studio | Main page only. A presentation ended, so Studio refetches its active queries     |
| `navigation/open-path`          | native to Studio | Main page only. A presentation or a deep link asked Studio to navigate to a path |
| `alert/present`                 | Studio to native | Either page. Show a native alert with one to three buttons                       |
| `alert/cancel`                  | Studio to native | Either page. Withdraw an alert that the page presented                           |
| `alert/action`                  | native to Studio | Either page. The user chose a button of an alert that the page presented         |
| `system/haptic`                 | Studio to native | Either page. Standard system feedback for a semantic type                        |
| `system/share`                  | Studio to native | Either page. The system share sheet for user-visible content                     |
| `system/media-intake-status`    | Studio to native | Either attached page. Whether the app can start media intake now                 |
| `system/media-intake`           | Studio to native | Either attached page. Choose media with system pickers and upload it             |
| `system/media-intake-completed` | native to Studio | Either attached page. A small result: request identifier, outcome, and count     |
| `system/file-export`            | Studio to native | Either active page. Stage an explicit export and open the system share sheet     |
| `system/map-present`            | Studio to native | Main page only. Present or update bounded geographic points in the system map    |
| `system/map-dismiss`            | Studio to native | Main page only. Withdraw the matching native map                                 |
| `system/map-action`             | native to Studio | Main page only. The user chose an opaque action attached to a map point          |
| `system/map-dismissed`          | native to Studio | Main page only. The system map was dismissed                                     |

The `config/get` reply reports `protocolVersion: 1`, `capabilities.nativeNavigation: true`, and `capabilities.authLifecycle: true`. Studio reports its own capabilities in the `frontend/ready` payload, as `capabilities.authLifecycle: true`. The app sends `auth/sign-out-request` only to a Studio that reported this capability. Studio sends `auth/signed-out` only to an app that offered it. Studio detects the app by the exact `tilecastNative` handler and this reply. It does not read the user agent, and it does not compare server or app versions. A browser has no such handler, so Studio sends nothing in a browser.

Milestone 4 adds the presentation messages to version 1. They are additive, and both sides use them only after capability negotiation. See [Native presentations](#native-presentations).

Milestone 8A adds the `system/*` messages and four host capabilities. They are additive too: each one is negotiated on its own, so version 1 stays the only version. See [System integrations](#system-integrations).

### Document changes

Each document negotiates with `config/get`. When a main-frame navigation commits a new document that did not negotiate, the app clears the previous document's navigation. An older Studio without the bridge therefore gets the fallback chrome.

## Native navigation

Studio navigation metadata is the source of truth. Swift renders an opaque catalog and never owns Tilecast's route list. The catalog comes from the Server before Studio loads, and from Studio's live catalog after the page sends one.

### Server catalog

`GET /api/v1/navigation` returns the catalog for the caller. It requires a dashboard session or a user bearer credential with the read scope. The app reads it with the native credential after the installation identity check.

- `apps/server/internal/studionav/manifest.json` is generated. `npm run studio-navigation:generate` runs `apps/dashboard/src/navigation/navigationManifest.test.ts`, which writes the manifest from the Studio route tree, plugin secondary navigation, and the locale files of every supported language. The test fails when the committed manifest is different. `make generated-check` runs it. Do not edit the manifest.
- The Server keeps a destination when the caller's live capabilities meet every requirement group of the route. An empty group is met. This is Studio's own rule.
- The Server includes a plugin item only when the plugin is installed and the caller holds `plugins.use`. An item with a Studio visibility query is left out. Studio's live catalog adds it when the page loads.
- Labels use the account's stored language preference, then `Accept-Language`, then English.
- Each destination has its Studio path. The app keeps a path only when it passes the deep-link path rules.
- `features` lists the native contracts the Server supports. `operations` means the `/api/v1/operations/*` projections and their actions. `media` means the asset library routes, including the `media` type filter of `GET /api/v1/assets`. `content` means the playlist, Layout, and schedule list and detail routes, with publish, duplicate, and schedule enable and disable.
- The response has `Cache-Control: private, no-store`.

The app reads the document as untrusted input with the bridge's lexical rules. An unknown icon gets the generic icon. An unknown placement means More. An older Server answers `404` or `405`. The app then starts Studio at once, and Studio's live catalog drives navigation as before. The app reads the document again after sign-in and when it returns to the foreground. Sign-out, a lost credential, and a Server switch withdraw it.

### Native destinations

`Tilecast/Features/Navigation/NativeDestinations.swift` is the one Swift file that names destination identifiers. It maps `overview`, `screens`, and `groups` to native surfaces gated on the `operations` feature, `media` to the native Media library gated on the `media` feature, and `playlists`, `layouts`, and `schedules` to native browsers gated on the `content` feature. Every other destination is a Studio destination. The registry also makes Studio paths below a catalog destination, such as a playlist editor or a Media search, from the catalog's paths, and chooses between the native detail and the Studio page for a related item. No other Swift file names a Studio route.

- Selecting a native destination never sends `navigation/request`. Studio keeps its own location, and any unsaved work, behind the native view.
- Each native destination has its own `NavigationStack`. Routes are typed (`NativeRoute`): a screen, a Display Group, a media item, a playlist, a Layout, a schedule, or a Studio path. The shell is rebuilt for each page, so a stack never outlives its connection.
- When Studio, in front, reports a native destination as active, for example after a link inside a Studio page or a deep link, the model makes a `NativeHandoff` and selects the native destination. When Studio's authorized resource read names a `screen`, `screen-group`, `playlist`, `layout`, or `schedule`, the native detail opens. Another resource type opens in a Studio workspace.
- A Studio workspace is a Studio path inside a native stack. It sends the path with `navigation/open-path`, or starts the page at the path. Studio's router decides, so an unsaved-changes prompt still applies. While a workspace shows, Studio's navigation does not move the native selection.
- The Studio page starts only when a Studio destination, a workspace, a deep link, a presentation, or sign-in needs it.

### Native actions

`Tilecast/Features/Actions/ResourceAction.swift` defines the shared action model. A feature defines each action once: identifier, localized title, SF Symbol, role, section, an optional shallow submenu, selection rule, placement, an optional keyboard shortcut, an optional confirmation, availability, and a typed handler. Context menus (with and without selection), the visible overflow menu, swipe actions, and the iPad Actions menu (`FocusedValue` commands) render the same values. `ActionRunner` checks availability again, asks for confirmation, and calls the handler.

- A context menu shows only available actions. A visible overflow menu also shows disabled actions with the Server's reason.
- Destructive actions are always in the last section.
- `ActionRunner` ignores a request for an action whose handler has not returned, and any request while a confirmation shows. A double tap or a repeated shortcut submits once.
- `ResourcePrimaryActions` shows a few actions of a detail view as large buttons. An unavailable one stays visible and disabled, with the Server's reason as its accessibility hint. `ResourceActionMenuRow` shows the other actions as one SwiftUI `Menu` for each submenu. Both use the same actions as the overflow menu and the iPad Actions menu.
- A Server that reports the `screenManagement` feature describes screen commands in `commandActions`: title, group, icon token, role, confirmation, and parameters. The app builds one action for each command, groups the actions by the Server's group, and opens a parameter form for a command with parameters. An action with a kind or a parameter type that the app does not know opens the Studio path that the Server gives. Fleet uses `GET /api/v1/operations/commands` for one-tap commands and for commands on a selection. See [Native screen management](native-screen-management.md).
- An older Server gets the earlier behavior: command availability comes from its `actions` list, and the app offers a fixed short list of commands.
- Disruptive commands and every group command ask first. A group command sends the fingerprint the Server returned.
- While the tracker follows a command, the same command on the same screen or group is disabled with the reason "Waiting for the Player." The Server accepting a command is not success: the command is done when the Player reports it.
- A Screen detail shows its latest screenshot, then Show Now, Watch Live, and View Screenshot as buttons, then one menu for each command group of the Server, and Manage Screen (Player Settings, Change Default Content, Open in Studio). A Display Group detail shows Show Now and Identify, then the same command menus and Manage Group. Each detail lists the commands this app sent, with each member's outcome for a group, in an Activity section apart from the controls.
- Show Now and Watch Live open Studio presentations at the paths the Server gives. See [Native callers](#native-callers).
- Commands for a selection of screens use the fleet bulk API. The Server previews the change, the person confirms the counts, and apply sends `expectedChangeCount`. A `409` asks the person to check again. After any other failure, the app does not apply again by itself, because apply has no idempotency key.
- A row's context menu preview shows the row's own data and a screenshot that is already in memory. It never asks a Player for a screenshot.
- Media actions are open, rename, retry processing, archive, restore, and Open in Studio. The account's capabilities from `GET /api/v1/me/access` choose which ones show. Media and Widget items use their own capabilities, as the Server routes do. Archive asks first. The Server archives a selection atomically and refuses an item that a playlist or Layout still uses.

- Player Settings renders the Server's settings projection of a screen or a Display Group. It saves the whole document with the revision it read. A `409` asks the person to reload.
- Change Default Content picks from the paginated playlist and Layout lists. It reads the assignment scope first. For a screen whose Display Group owns its content, the confirmation names the group and its member count, and the change sends `expectedScope`.

### Operations data

`OperationsStore` holds the fleet summary and the screen list for one connection, in memory only. A surface reads again when it appears with an answer older than 15 seconds, every 30 seconds while it is visible, and on pull to refresh. Concurrent reads share one request. Detail views read their own screen or group and read again after a tracked command finishes. The store purges its data and its tracked commands on sign-out, on a lost credential, and when the Server document is withdrawn. A change made in a Studio workspace shows at the next read.

### Overview

The native Overview (`Tilecast/Features/Overview/`) shows the Server's Overview data. It computes no status, ranking, schedule, or recommendation. See [Operational status for native clients](operations-status.md#overview).

- The fleet summary leads: the recap sentence of the Server, then the online, healthy playback, and attention counts. Each count opens Fleet with the same filter.
- A life-safety or emergency Takeover in progress shows under the summary, before every section.
- The sections are Needs Attention, Quick Actions, Favorites, On Air, Coming Up, Availability, Player Updates, Recent Activity, Content Health, and Recommendations. A first-run checklist replaces the fleet sections when the Server sends `setup`.
- `OverviewStore` reads the fleet, `GET /api/v1/operations/overview`, and content health in parallel. Recent activity and the availability chart read after the fleet response, so history does not hold back the current state. Each section keeps its own answer and error. A failed section shows Try Again. A section that the account cannot read shows why and sends no request. A cancelled read keeps the last answer.
- Quick actions are Show Now, Upload Media, Pair Screen, and Open Fleet. Each one shows only when the account can do it and the Server offers it. They open the existing Show Now presentation, native media intake, and the `add_screen` presentation.
- Availability is a stacked bar chart of `GET /api/v1/activity/uptime` for 24 hours, 7 days, or 30 days. The scale is fixed at 0–100 percent. The chart has an accessibility chart descriptor and Audio Graphs. No screens, no measurement, no permission, a failed read, and loading are separate states. Loading shows no marks.
- Player Updates show the Server's counts as a progress bar and as text. The app calculates no percentage.
- Recommendations come from the Server. A person can dismiss one. The dismissal stores the recommendation and its `subject`, so the recommendation shows again when the affected set changes. Needs Attention and Content Health cannot be dismissed.
- Customize Overview reorders and hides sections, manages favorite screens and Display Groups, and restores the default layout. Favorites and dismissals stay when the layout is restored. Each change supports undo.
- Preferences stay on the device in `UserDefaults`, under a key made from the installation identifier and the `accountId` of the Server. They hold only identifiers. A different installation reads defaults.
- On a width of 720 points or more, and not at an accessibility text size, the sections use two columns. Each section has a fixed column.
- A favorite screen opens with a zoom transition. The VoiceOver rotor lists the screens that need attention and the open incidents.
- On iOS 27 the Customize toolbar button has high visibility priority, and Open in Studio moves to the toolbar overflow menu. Earlier systems show a More menu.

### Screen previews

`ScreenPreviewCoordinator` (`TilecastOperations`) keeps the screenshots of the screen previews that are on screen: Overview favorite cards, Fleet grid cards, and the Screen detail header. `OperationsStore` owns one for the connection.

- Each row of `GET /api/v1/operations/screens` has a `preview` object with the capture time and whether an image is available. The Screen detail has the same object. No card reads its screen's detail.
- A card reports when it scrolls into view and when it leaves. Two surfaces that show one screen keep it visible until both leave. The Screen detail reports its header screenshot as visible while the page shows, not from its `List` row, because a list reconfigures its rows during layout.
- An image stays for 10 seconds after its last surface leaves. A surface that comes back sooner keeps the image and reads nothing. The coordinator writes its image list only when the list changes, so a visibility report does not re-render the views that show images.
- A visible screen holds a 60-second lease, renewed every 30 seconds. The first lease, or a lease older than 60 seconds, asks for a capture. An ordinary renewal does not. The Server deduplicates capture requests. No lease is requested while the Server's `captureAvailable` is false.
- After a capture request, the screen list is read again in 6 seconds. Otherwise it is read every 10 seconds while a preview is visible.
- An image is read only for a visible screen whose capture time changed, at most 480 pixels wide. A failed read waits 15 seconds. At most 3 renewals and 3 image reads run at once.
- A screen that leaves the list, becomes protected, or whose image the Server withholds loses its image at once. `401`, `403`, and `404` also drop it. Images stay in memory.
- The loop runs only while Overview favorites, the Fleet grid, or a Screen detail shows and the app is active. Several surfaces share one loop. Sign-out, a lost credential, and a changed installation purge everything, and a read that finishes later is dropped.
- A card marks its image out of date when the Player cannot take a capture or the capture is older than 150 seconds.

### Media library

`MediaLibrary` (`TilecastCore`) reads the asset routes with the native credential through the generated client. `MediaLibraryStore` (app target) holds the items of the current query, the folders, the account's capabilities, and decoded thumbnails, in memory for one connection. `OperationsStore` owns it and purges it with the connection's other data.

- The query uses Studio's filters: search, type (`media` for images and videos, the default, or one type), folder, sort, and the archive. The Server filters every list by the account's content access.
- Pages hold 48 items. The next page loads when the last item appears. While an item processes, the loaded pages are read again every 3 seconds.
- A thumbnail is read through `GET /api/v1/assets/{id}/thumbnail` only for an item with a `thumbnailUrl`. The Server sends `image/jpeg`; the contract also accepts `application/octet-stream`. At most 4 requests run at once. The response is at most 4 MiB, downsampled with ImageIO, and kept in a memory cache of 400 entries keyed by the item and its update time. A new query keeps the cache; only a purge clears it.
- The thumbnail shows processing progress, a warning when processing failed, a lock for `401` or `403`, and the item's type symbol when it has no thumbnail. A failed read is tried again after 20 seconds, up to three times while the item is visible. An archived item has a badge.
- Upload starts `MediaIntakeCoordinator.beginNative(folderID:)`: the same system pickers, upload, and progress sheet as an intake Studio asks for, into the folder the library shows. The intake reports to Studio as well, so a loaded Studio refreshes its media lists.
- An item's detail shows its facts, its processing state and error, its availability window, and the playlists and Layouts that use it. A usage row opens that playlist or Layout in a Studio workspace. Studio has no page for one media item, so Open in Studio opens the Media page with a search for the item's name.
- Organizing (folders, tags, collections), availability dates, website settings, and permanent delete stay in Studio.

### Playlists, Layouts, and schedules

`ContentLibrary` (`TilecastCore`) reads the playlist, Layout, and schedule routes with the native credential through the generated client. `LibraryStores` (app target) holds a searchable list of each type, the account's capabilities from `GET /api/v1/me/access` (shared with the Media library), and Layout preview images, in memory for one connection. `OperationsStore` owns it and purges it with the connection's other data.

- Lists use the Server's search and pages of 50. The next page loads when the last row appears. A list reads again when it appears with an answer older than 15 seconds.
- A playlist detail shows its publish state, items, warnings, the screens, schedules, and campaigns that play it, and the Layouts that embed it. A Layout detail shows the preview image Studio captured, its canvas, its publish state, and its usage. A schedule detail shows what it presents, when it runs in its own time zone, its priority, and its screens, Display Groups, and locations. A related item opens its native detail when its destination is native, and its Studio page otherwise.
- A preview image is read through `GET /api/v1/layouts/{id}/preview-image`, at most 2 MiB, decoded at a small size, and kept in a memory cache of 100 entries keyed by the capture version.
- Edit in Studio is the editor transition: it pushes the Studio editor of the item as a workspace on the native stack. The detail reads again each time it appears, so a change made in the editor shows when the person comes back. Authoring stays in Studio.
- Publish shows only for an item with unpublished changes and only for an account with `playlist.publish` or `layout.publish`. It asks first and sends the draft revision the person saw as `expectedDraftRevision`. A `202` tells the person the draft was submitted for review. A `409` means the draft changed; the app reads again and does not publish again by itself.
- Duplicate opens the copy. Turn Off asks first; Turn On and Turn Off set a state, so they are safe to send again.
- Delete, revisions, review, and every editor stay in Studio.

### Studio's navigation model

A Studio route that is a navigation destination has a `navigation` entry in its route handle (`StudioNavigationMetadata` in `apps/dashboard/src/navigation/studioNavigation.tsx`):

- `id`: a stable, opaque destination identifier;
- `group`: one of Studio's semantic groups: `home`, `screens`, `content`, `presentations`, `operations`, or `secondary`;
- `labelKey`: the translation key of the label;
- `icon`: a semantic icon token;
- `order`: the position in the group;
- `mobilePlacement`: `primary` or `more`, with `more` as the default;
- `end` and `excludeActiveOn`: matching details that only Studio uses.

The destination path is the route's own path in the route tree. No other list of destinations exists. Studio resolves the model one time: core route metadata, plugin secondary navigation after each plugin's own visibility query, and localized labels. The browser sidebar and the native catalog both use this resolved model.

Studio also resolves the active destination. It uses the longest matching destination path and applies the exact-match and exclusion rules. For example, `/screens/<id>` belongs to the Screens destination, and `/screens/archive` belongs to no destination. The app receives only the destination identifier.

### Catalog and state

When the app negotiated `nativeNavigation`, Studio sends the catalog from its authenticated chrome. Labels and group titles are already localized. A language change sends a new catalog. When Studio leaves its authenticated chrome, for example after sign-out, it sends an empty catalog. An empty catalog means that native navigation is not available now.

Studio sends `navigation/state` when the location or the active destination changes. `activeDestinationId` is authoritative. It is `null` when the location belongs to no destination, for example My Account (`/account/preferences` or `/account/security`). `path` is the location path without its query string. The app never derives a selection from it. System integrations use it as the page's address after deep-link path validation, and with it the resource that the page shows. See [Resource context](#resource-context).

### Navigation requests

A native tap never loads a URL. The sequence is:

1. The app sends `navigation/request` with the destination identifier.
2. Studio finds the identifier in its current model. If the identifier is not there, Studio refuses the request and sends its catalog and state again.
3. Studio calls React Router's `navigate`.
4. An unsaved-changes blocker can stop the navigation. The user decides in Studio's own dialog.
5. In the adaptive tab UI, the native tab highlight changes immediately. The one Studio WebView stays associated with its last confirmed tab, and the newly selected tab masks that stale frame.
6. When the route changes, Studio waits across a browser paint boundary before sending `navigation/state`. It also sends the state when the location did not change.
7. The app settles the WebView onto the destination named by that state and removes the mask. If navigation was blocked, the unchanged state rolls the optimistic tab highlight back instead.

The optimistic selection is native feedback only; it never chooses a route. React Router remains authoritative, so cancelling an unsaved-changes dialog keeps the editor and its state on the current page.

Forms plugin editors use `useBlocker`. The Settings and Preferences leave warnings use `useNavigationWarning`, which also uses `useBlocker` for navigation that does not start from a link. The Layout and Playlist editors save automatically and do not block navigation.

### Drill-in pages

A page such as a screen's detail, or a Layout in the editor, is a drill-in from a list page. Studio already draws a breadcrumb trail for it. Studio sends that trail as `navigation/chrome`: the last item is the title, and the item before it is the page that back leads to. When the message has a `back`, the app shows a native navigation bar with a system back button that has the parent's name, and the title. A top-level page gets no bar.

The back button sends `navigation/back` with no path. Studio navigates to the previous item of its trail with React Router, so an unsaved-changes prompt still appears. The app never learns a path or a route name. While the app shows the trail, Studio leaves its own breadcrumbs out of the topbar. A host that answers `unknown_type` to `navigation/chrome` keeps them.

No page needs code for this. The trail comes from the route metadata that Studio already has, so a new page with a breadcrumb gets the bar. The bar has no swipe-back gesture yet: the web view has no back stack of its own, and the gesture would have to call `navigation/back`.

### Adaptive iPhone and iPad navigation

The app uses one SwiftUI `TabView` with the `sidebarAdaptable` style. Studio's catalog is the hierarchy; Tilecast does not maintain a second list of iPad destinations.

- The first destinations that Studio marks `primary` become top-level tabs, up to four. Studio marks Overview, Fleet, and Media as `primary`.
- In compact navigation — iPhone and horizontally compact iPad windows — the last tab is the app's More tab. It contains every other destination in Studio's groups plus server switching, Add Server, Manage Servers, Reload, and Sign Out. Opening one of those destinations keeps More selected.
- On regular-width iPad, there is no app-owned More tab. Every non-primary destination becomes a real SwiftUI `Tab` inside a `TabSection` built from Studio's group. Those tabs use `.tabPlacement(.sidebarOnly)`, so they stay out of the content-first top tab bar but appear directly in the system sidebar.
- iPhone and horizontally compact iPad windows use the compact bottom-tab representation. The compact bar excludes secondary `TabSection` items.
- Regular-width iPadOS defaults to the content-first top tab bar and can adapt it into the system sidebar as the person changes the representation or resizes the window. Tilecast does not force the sidebar open just because the horizontal size class is regular.
- The native selection model keeps the actual Studio destination separately from the compact More slot. A secondary route therefore highlights its own sidebar row on regular-width iPad while mapping to More in compact navigation, without changing the bridge contract.

This follows Apple's current iPadOS guidance: keep functionality stable as space changes, expose more UI when room is available, and prefer a tab bar first when a permanent sidebar would unnecessarily reduce content space.

Studio keeps its own topbar with breadcrumbs, search, notifications, and editor controls. It hides its sidebar and the sidebar button, and it shows the account menu in the topbar. In the native host, that shared topbar stays compact and keeps search/notification controls at touch-sized hit targets instead of expanding the desktop search field at tablet widths. When iPadOS expands the adaptable navigation into a sidebar, the sidebar header restores the active-server menu without forcing that sidebar to remain visible. The app shows no second navigation bar above Studio while native navigation is active.

Studio also keeps presentation width separate from workspace density. Phone-sized content areas (up to 639px) use bottom drawers for transient details and filters. Narrow workspaces below 1024px still simplify toolbars, editors, and dense tables, but iPad-sized medium widths use anchored popovers and tablet/desktop detail panels instead of inheriting phone modal behavior. Browser navigation stays off-canvas through 1279px; at 1280px the 16rem sidebar can appear while leaving roughly 1024px for the desktop workspace.

Input capability is a separate axis again. Shared media-query hooks distinguish any coarse pointer from any available fine pointer that can hover. On iPad, touch remains the primary pointer, so hover capability uses `any-hover: hover` together with `any-pointer: fine`; this preserves hover for Apple Pencil, mice, and trackpads. Coarse pointers keep interactive targets at least 44pt, keep form text at 16px where Safari could otherwise zoom, expose actions that desktop may reveal on hover, enlarge editor resize/drag hit regions, and present complex overflow actions as a touch drawer, or as a native sheet in the iOS app. Fine-hover inputs keep hover previews and pointer context-menu enhancements. An iPad can therefore retain touch-safe target sizes while Apple Pencil or an attached pointing device adds hover affordances.

#### The bounded Studio slot

The one Studio web view is a sibling of the shell in `StudioShell`, and it is not a child of any layout. It is always above the shell, and `StudioOverlay` fits it to the active `StudioSlotView`.

- A slot keeps to the safe area of its container. On iPhone the web view ends above the floating tab bar and below the navigation bar, so Studio menus, dialogs, and focused fields are never under native chrome. The native bars keep their own touches with no hit-testing adapter.
- On iPad, `TiledSidebarLayout` sets the system tab controller's public `sidebar.preferredLayout` to `.tile`. When the sidebar opens, the content slot becomes narrower instead of overlapping the sidebar. The system still controls when the sidebar opens and closes.
- In compact navigation, the More tab shows the More list, a secondary native destination, or Studio. Regular-width iPad secondary destinations each have their own system tab content slot.
- When no slot shows, the web view keeps its last size and is hidden, so Studio does not lay out again.
- Studio's bottom and side drawers reserve the CSS bottom safe area inside the drawer content.

Earlier versions drew Studio beneath the iPhone tab bar with a transparent tab container and a `hitTest` adapter. The bounded slot replaces both.

The app does not minimize the tab bar while the page scrolls. A `WebView` does not take part in the tab bar's scroll tracking.

### Fallback

Native navigation is progressive enhancement. The app keeps its fallback chrome from Milestone 1 when Studio sends no catalog: on the sign-in and setup pages, with an older Studio, and after a bridge failure. The fallback chrome has the server switcher above the page, and Studio shows its own sidebar.

Studio also falls back by itself. If negotiation fails, times out, or reports no `nativeNavigation`, or if the app refuses the catalog, Studio shows its sidebar exactly as a browser does.

### Icons

`icon` is advisory. The app shows the same Lucide icon for each token as the Studio sidebar. Any other token gets Studio's generic icon. A new Studio destination can use a new token without an app release.

`apps/ios/scripts/generate-navigation-icons.mjs` generates the icons from Studio. It reads the token mapping in `apps/dashboard/src/navigation/NavigationIcon.tsx` and the icon geometry from the `lucide-react` version in `package-lock.json`. It writes these files:

- one vector template image for each icon in `apps/ios/Tilecast/Resources/Assets.xcassets/Lucide/`;
- the token-to-asset map in `TilecastCore/Navigation/NavigationIconImages.gen.swift`;
- `Tilecast/App/AppIcon.gen.swift`, the icons for the app's own navigation controls, such as More, the server list, and Reload.

Do not edit these files. After you change the Studio mapping or update `lucide-react`, run `npm run ios:icons:generate`. `make generated-check` fails when the files are out of date. The Lucide ISC license ships in the app bundle in `Resources/Licenses/`.

Tabs, the compact More list, the adaptable iPad sidebar, and the server menus use these icons. Other native views, such as connection errors, keep SF Symbols.

### Plugins

Plugin pages are always Studio pages. A plugin page below `/plugins/` opens in the Studio page with no Swift change. A plugin secondary-navigation item appears in the native catalog after the same visibility rules that the browser sidebar uses. Its destination identifier is `plugin:<plugin id>:<item id>`. An item can name an `iconToken`; without one, the app shows its generic plugin icon. A plugin never writes Swift, and the app has no plugin API.

### Adding a destination

To add a destination, add a Studio route with `navigation` metadata and a localized label, then run `npm run studio-navigation:generate` to update the Server manifest. Do not change `apps/ios`. After the server updates, the installed app receives the new catalog. A `primary` destination can occupy one of the compact top-level tabs. Any other destination appears in More on iPhone or a horizontally compact iPad window, and directly in its Studio group in the regular-width iPad adaptable sidebar. A tap sends only its identifier, and Studio renders its React page in the same Studio page.

## Native presentations

Studio owns the content. SwiftUI owns the presentation. A supported Studio surface can show in a native SwiftUI sheet with native chrome, and Studio renders everything inside it. The surfaces include Live Stream, layout and playlist previews, media asset details, incident details, update deployment status, playlist creation, details, item inspection and revision history, display group editing and membership, AirPlay, media organization, plugin repository setup, marketplace install and update reviews, font management, role management, Quick Present, and Player release and deployment workflows. A browser keeps its own popup, Sheet, or Drawer. The Layout editor saves the draft first, then opens the sheet, as it does for the popup. The decision record is [ADR: two WebPages, one data store](adr/ios-native-presentations.md).

### Two pages, one data store

The app has two privileged pages for the active server. Both use the server's persistent `WKWebsiteDataStore`, so both have the same HttpOnly Studio session cookie:

- the main Studio page;
- one reusable presentation page, `PresentationPage`, with a new `WebPage.Configuration`, the same navigation policy, and its own bridge.

Each bridge has a context, which the `config/get` reply reports as `context`:

| Context        | Accepts                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main`         | Navigation catalog and state, the auth lifecycle, `presentation/open`, media intake, and the shared `system/haptic`, `system/share`, and `system/file-export`                                               |
| `presentation` | `presentation/ready`, `presentation/update`, `presentation/close`, `presentation/navigate`, `presentation/complete`, media intake, and the shared `system/haptic`, `system/share`, and `system/file-export` |

A message from the other context gets a `forbidden` reply. The presentation page cannot publish the navigation catalog, the app never asks it to sign out, and it never receives an OAuth token. The auxiliary page has no bridge. It shows any same-origin page that Studio opens in a new window, so it must not get a privileged bridge.

### Capability negotiation

The app reports `capabilities.nativePresentations: true`. Studio reports the same capability in `frontend/ready`. Studio sends `presentation/open` only to a main page whose host offers the capability. The app prewarms, shows, and relays only for a Studio that reported it. An older app does not offer the capability, so Studio shows its own dialogs. An older Studio does not report it, so the app makes no presentation page.

Result-bearing presentations need `capabilities.presentationWorkflows` on both sides. The app offers it in the `config/get` reply of both pages, and Studio reports it in `frontend/ready`. Without it on both sides:

- Studio sends no `input` or `result`, no `role: "primary"` action, and no `cancel` navigation.
- The app refuses `input` and `result` from Studio, and it sends no result value to the main page.
- A caller that needs a result shows its web dialog.

### The reserved route

Presentation routes are below `/__native/modal`, outside the Studio dashboard shell. They have no sidebar, topbar, breadcrumbs, or navigation catalog, but they have the normal providers and the signed-in session. They have no navigation or search metadata. Outside a presentation page, the root redirects to `/`.

The app knows only the root. Studio owns every child route, for example `/__native/modal/live-stream/:screenId`, so a new presentation needs no Swift change. `scripts/check-architecture.sh` fails when app sources name a child route.

Both sides validate paths. `presentation/open` and `presentation/show` accept only a relative same-origin path in the tree. `presentation/navigate` accepts only an ordinary same-origin Studio path outside `/__native`. Both refuse other origins, `//host`, schemes, backslashes, whitespace, control characters, and dot segments.

### Native callers

A native view can open a presentation at a path the Server names. The operations screen and group projections have a `presentations` list. Each entry has an `id` (`watch_live` or `show_now`), a `path` below `/__native/modal`, `available`, and a `reason`. The Server builds the paths from `packages/api-schema/operations/studio-paths.json`, and a Studio test checks that each one reaches a route. The app does not name a child route.

`StudioHost.openPresentation(path:title:)` checks the path with the same rule as `presentation/open`, and refuses while another presentation shows. The sheet opens at once with the loader. The app sends `presentation/show` when the main page has negotiated presentations, and shows the error state after 20 seconds otherwise. When a native-opened presentation ends, the app does not send `presentation/ended`, because Studio did not open it. The native caller reads its own data again.

Watch Live uses Studio's Live Stream presentation. A native decoder was evaluated and not adopted. It would need a second client for the Watch Live session lease, the TCLS version 2 record parser, conversion for `VTDecompressionSession` or `AVSampleBufferDisplayLayer`, the profile-change reconnect, the MJPEG fallback, and the protected states, all of which Studio's viewer already implements. Studio's viewer decodes H.264 with WebCodecs where WebKit offers it and uses MJPEG otherwise. No latency or energy comparison was measured.

### Lifecycle

1. After signed-in Studio in the main page negotiates presentations and sends its catalog, the app prewarms the presentation page at `/__native/modal`. App launch and the main page do not wait for it.
2. Studio sends `presentation/open` with a new opaque presentation id, the route, a localized title, and a size. The app accepts one presentation at a time. When the app refuses, Studio shows its web dialog. When another presentation shows or is leaving, the reply has `reason: "busy"`, and Studio shows nothing, because a sheet is in front of the page. When the last sheet is still animating away, the app keeps the new presentation until that sheet is gone. If the app does not see the end of the animation in 2 seconds, it continues.
3. The sheet opens immediately with the title and a native loader. When the page is ready, the app sends `presentation/show`. Studio routes to the child with React Router and keys it with the presentation id. The app never loads a presentation route. If the content is not ready in 20 seconds, the sheet shows the error state with Try Again.
4. The page sends `presentation/update` with complete header snapshots. The app ignores messages for an id that is not active.
5. When the sheet goes away for any reason, the app sends `presentation/dismissed`. Studio goes back to the empty root. This removes the content and stops transient work, for example a live stream lease.
6. The presentation page has its own query cache, so a change that a presentation saved is stale in the main page. When any presentation ends, the app sends `presentation/ended` to the main page, if that page negotiated presentations. Studio refetches its active queries. This is generic: the app does not know what the presentation changed. A caller that opened a read-only presentation, such as the playlist picker, tells Studio to skip the refetch for that presentation.

Studio permits only one pending `presentation/open` request per host. It consumes repeated open actions until the first reply arrives. Only the initiating action uses its browser fallback if the host refuses the request. 7. `presentation/navigate` dismisses the sheet. The app then relays the path with `navigation/open-path`, and the React Router of the main page navigates, so unsaved-change blockers apply. The app never loads a URL in the main page for it.

The app keeps the page for the next presentation. On a memory warning, the app discards the page when no sheet shows it. These also discard it: a server switch or removal, a changed installation, sign-out, and a new main document that did not negotiate. If its content process stops while the page is hidden, the app discards it. If the page is visible, the sheet shows an error with Try Again, which rebuilds only the presentation page.

### Results

A presentation can return a result to the main page that opened it. Use this for a choice that the main page applies, such as a picker. Do not use it to move a draft between the pages.

1. The main page calls `useOpenNativePresentationForResult()` with the route, a result type, and optional `input`. The input holds identifiers and options only, at most 16384 bytes of JSON.
2. The presentation page reads `input` and `resultType` from `useNativePresentation()`. It validates the input before use. A route that opens without the expected result type or valid input shows an error.
3. The presentation calls `complete(type, value)`. Studio validates the value against the schema for its type in `native-presentation/presentationResults.ts`, and sends `presentation/complete`. The value is at most 32768 bytes of JSON.
4. The app accepts one result, only for the active presentation that asked for one, and only after its content is ready. It then dismisses the sheet and sends `presentation/ended` with `outcome: "completed"`, `resultType`, and `value` to the main page. A refused result leaves the sheet open, and `complete` resolves `false`.
5. The main page resolves its request once. `completed` gives the validated value. `cancelled` and `failed` give no value. `unavailable` means the caller shows its web dialog. `busy` means another sheet is in front, and the caller shows nothing. A result for another presentation id, a result of another type, or a value that does not validate does not complete the request.
6. The main page loads what the result identifies from the Server again before it applies it. The result is a selection, not an authorization.

Set `readOnly` only for a presentation that changes nothing on the Server. The main page then does not refetch when it ends. The content picker can upload media, so it is not read-only. The [iOS presentation inventory](ios-presentation-inventory.md#result-pickers) lists each result type and its route.

A result never reaches a main document other than the one that opened the presentation. When the caller unmounts, or the host changes, its request resolves as `cancelled`.

Never use input or results for a password, a recovery code, a one-time link, a token, or any other secret. Keep those surfaces in the page that asked. See [iOS presentation inventory](ios-presentation-inventory.md#secrets).

### The sheet

`PresentationSheet` is a SwiftUI `.sheet` with a `NavigationStack`, a `WebView` of the presentation page, and a native toolbar: close, back, or cancel, the title and subtitle, a primary action, icon actions, and an overflow menu. All of it comes from the Studio descriptor. Action ids are opaque, and an unknown icon token shows the generic icon. Toolbar actions and menu items can declare optional `disabled` or `busy` flags; busy toolbar actions show a system progress indicator and both states refuse action dispatch on the host and in Studio. Omitted flags retain the original enabled state.

- An action with `role: "primary"` shows as a text button in the confirmation position, for example Save, Add, or Done. While it is busy, it shows a progress indicator. An action without a role, or with an unknown role, is an icon action.
- `navigation: "cancel"` shows a text Cancel button, or `navigationLabel`, in the leading position. It is never disabled. For a dismissible presentation it dismisses the sheet. Otherwise the app reports the action id `cancel`, and Studio decides. A workflow with unsaved changes sets `dismissible: false` and asks with `useConfirm` before it closes.

- `compact` uses the medium and large detents with a drag indicator, and `.form` sizing on iPad.
- `full` uses the large detent, and `.page` sizing on iPad. Any other size is `full`.
- `dismissible: false` disables interactive dismissal and the native close button while the presentation content is ready. A failed presentation remains closable.

A dialog, sheet, or modal drawer that Studio opens in a presentation shows in the presentation page. The Studio overlay primitives make the sheet grow to `full`, and it stays full. Milestone 4 has no stacked native presentations. A new-window request from the presentation page is refused.

### Adding a presentation

Add a child route to `presentationRoutes` in `apps/dashboard/src/App.tsx`. Open it with `useOpenNativePresentation()` from `apps/dashboard/src/native-presentation/`, and show the web dialog when it returns `false`. Describe the chrome with `usePresentationChrome()`. Use `useNativePresentation()` to close, to navigate, or to return a result. Do not change `apps/ios`. A new picker adds a result type to `presentationResults.ts` and a route. It needs no SwiftUI change.

For a shared form, use `AdaptiveWorkflow`. It gives a header, a body that scrolls, and a footer that stays in view, as a native presentation, a phone drawer, a dialog, or a side sheet. For a layout that the frame does not supply, use `WorkflowDialog` and its content, header, and footer components. Only the registered presentation route opts into embedded rendering. The browser uses its regular Shadcn dialog. Use `useOpenNativeWorkflow()` for a native-first action with a browser fallback, and set the presentation's `busy` state during a save. Prefer compact sheets for short forms and full sheets for multi-step workflows. A presentation must load and authorize its own data; the two WebViews do not share React state. Keep editor-local drafts in the owning page. A selection dialog can return a typed result, see [Results](#results). Playlist details can open a native sheet when the editor has no unsaved changes or pending writes. The sheet owns its own draft and saves it through the same model as the web editor. It uses the native back action and a discard confirmation when dirty. Usage links navigate the main Studio page after dismissal. Playlist revision history and compact item inspection use the same clean-editor handoff. The native item inspector serializes autosaves and does not close during a queued write. Add Screens shares its batch picker with the web drawer; AirPlay shares the session controls and reads the current capabilities for its target.

### Alerts

A confirmation must match the platform, so Studio can ask the app to show a native alert. The alert is not a presentation: it has no route, and it can show over the main page or over a presentation sheet.

1. Studio sends `alert/present` with a new opaque alert id, a localized title, an optional localized message, and one to three buttons. Each button has an opaque id, a localized label, and a role: `default`, `cancel`, or `destructive`. An unknown role is a default button.
2. The app accepts one alert at a time. It replies `unavailable` when another alert shows, when Studio did not report `nativeAlerts`, or for a page that has no bridge. Studio then shows its own dialog, as in a browser.
3. When the user chooses a button, the app sends `alert/action` with the alert id and the button id to the page that asked. Studio ignores an alert id that it does not know.
4. An alert belongs to its page. A new document withdraws the alert of the main page. A presentation that ends withdraws the alert of the presentation page. Studio can also send `alert/cancel`, for example when the component that asked went away.

`useConfirm` in Studio uses this path, so all its call sites, and the plugins that use it, get a native alert with no change. A request whose body is not plain text uses the web dialog. A confirmation written as its own `AlertDialog` is a web dialog on iOS until it moves to `useConfirm`. A dialog that stays open while its action runs and shows the action's error stays a web dialog. The [iOS presentation inventory](ios-presentation-inventory.md#native-alerts-and-confirmations-to-move) lists which confirmations moved. The app shows the text that Studio sends. It has no copy of its own for any confirmation.

Each `useConfirm` instance queues requests in arrival order across native alerts and web dialogs. A second request cannot replace the first request. Confirm resolves `true`. Cancel or dismissal resolves `false`. Component unmount resolves all active and queued requests as `false` and withdraws its native alert. Late responses cannot confirm another request.

### Which surfaces move to a sheet

A surface is a good fit when Studio can open it by an identifier, and when the page under it does not hold unsaved state that the surface must edit. A picker is a good fit when it returns a typed result that the main page applies. The sheet, the sizing, the lifecycle, the results, and the refetch when a sheet ends are all generic. Each surface adds only a Studio route and one call where it opens.

The [iOS presentation inventory](ios-presentation-inventory.md) lists every Studio popup surface and its iOS behavior. Update it with each change.

A surface that saves data needs no code for the main page. When any sheet ends, the app sends `presentation/ended`, and Studio refetches its active queries.

## System integrations

Milestone 8A adds four system integrations. Each one uses the system's own interface, and Studio decides when to use it. None of them moves a Tilecast product surface out of Studio.

Each integration is a separate capability in the `config/get` reply, so an older app and an older Studio keep working. A capability that is absent or not `true` is unavailable. A browser has no host: Studio sends nothing and keeps its web behavior.

| Capability          | Pages              | Studio reports in `frontend/ready` | Purpose                                                                |
| ------------------- | ------------------ | ---------------------------------- | ---------------------------------------------------------------------- |
| `systemHaptics`     | main, presentation | not needed                         | Standard system feedback for a semantic type                           |
| `systemShare`       | main, presentation | not needed                         | The system share sheet                                                 |
| `systemQrScanner`   | main, presentation | not needed                         | One QR scan with the system camera. Studio handles the result          |
| `systemMap`         | main               | `systemMap`                        | Present bounded geographic points with the platform map UI             |
| `nativeMediaIntake` | main               | `nativeMediaIntake`                | System pickers and a native upload. Studio handles the result          |
| `deepLinks`         | main               | `deepLinks`                        | The app delivers a validated path from a deep link                     |
| `resourceContext`   | main               | not needed                         | Studio names the resource a page shows, for system integrations        |
| `fullPageCapture`   | main               | `fullPageCapture`                  | Studio lays a qualified page out for a full-page screenshot            |
| `nativeMediaDrop`   | main, presentation | `nativeMediaIntake`                | Media dropped from other apps on a Studio drop zone, uploaded natively |

No credential, cookie, CSRF token, Keychain value, file byte, or OAuth token crosses the bridge in either direction.

### Semantic haptics

`system/haptic` carries one value, `feedback`. The vocabulary is `selection`, `success`, `warning`, `error`, `start`, and `stop`. Studio names the meaning of a state change that it already knows about. The app maps the meaning onto SwiftUI `SensoryFeedback` with `sensoryFeedback(trigger:_:)`, so the effect follows the device and the person's settings.

- There is no custom vibration pattern. There is no message for one page, for example a message for one publish action.
- Studio does not send feedback for every click. Studio sends it after a meaningful state change, for example when an upload finishes or fails.
- The app accepts a well-formed value that it does not know and performs nothing. A newer Studio can add a value without a failure in an older app. A malformed value gets a `malformed` reply.
- The main page and the presentation page use the same request.

`SystemFeedback` holds a counter and the last request. The counter is the trigger, so the same feedback can play twice in a row.

### System share

`system/share` asks the app to open the system share sheet for normal, user-visible content:

- `title`, at most 200 characters, for the preview;
- `text`, at most 2000 characters;
- `url`, at most 2048 characters.

At least `text` or `url` is required. The app refuses a request that is not valid:

- A `url` must be an absolute `http` or `https` URL without user information. The app refuses `javascript:`, `file:`, `data:`, and every other scheme, a relative URL, whitespace, and backslashes.
- The app refuses a URL whose query or fragment names a credential, for example `access_token`, `token`, `code`, `csrf`, `session`, `signature`, or `password`.
- The app refuses text, a title, or a URL that contains a Tilecast credential prefix: `tca_`, `tcr_`, `tc_device_`, or `tc_pair`.
- The app replies `unavailable` for a URL that points to the connected server's own `/api` or `/__native` tree. Those addresses authorize with the session, so they mean nothing to another person.

Studio applies the same rules before it sends a request, with the same shared fixtures.

SwiftUI has `ShareLink`, which is a view, and no imperative share API. A request that arrives from the bridge has no view to present from. `SystemSharePresenter` in `Tilecast/Features/System/` is the one isolated UIKit adapter. It presents `UIActivityViewController` from the top view controller, so a share from a presentation sheet appears above that sheet. It supplies the title as link metadata for the preview. It builds no share interface of its own. An iPad shows the sheet in a popover. One share sheet can be open at a time; a second request gets `unavailable`.

Studio uses the reply to choose. When the reply is not `ok`, Studio keeps its web behavior, for example `navigator.share` or a copy button. Use `useNativeShare()` and `useNativeShareAvailable()` in `apps/dashboard/src/native-host/useNativeSystem.ts`. No Studio surface shares content yet. The hooks and the native side are ready for the first one.

### QR scanner

`systemQrScanner` offers one QR scan with the system camera. The main page and the presentation page use the same request. Pair Screen is a React-owned workflow hosted in a native SwiftUI presentation. The app owns only camera scanning and presentation chrome. No pairing logic lives in Swift. Swift knows scan, cancel, and return text. Studio resolves the text, verifies the installation, and approves the screen.

Studio sends `system/scan-qr` with one opaque request id, at most 128 characters. The app replies `ok` when it begins the scan. The app replies `unavailable` when the hardware cannot scan, when another scan runs, or when the page has no scanner. Studio then keeps manual code entry.

The app sends `system/qr-scan-result` when the scan ends:

- `scanned` carries the QR text, at most 4096 characters.
- `cancelled` means the person dismissed the scanner.
- `unavailable` means the scan failed after acceptance, for example when permission changed.

No image data crosses the bridge. No camera frame crosses the bridge. No file URL crosses the bridge. No credential crosses the bridge.

One scan runs at a time. A scan belongs to the document that requested it. A new document withdraws the scan of the main page. A presentation that ends withdraws the scan of the presentation page. A server switch ends the scan. A sign-out ends the scan. A late result resolves nothing, and it never reaches another page.

Studio subscribes to the scan result before it sends the scan request. A second request from the same control does not start another scan. On refusal or unmount, Studio removes the subscription.

The scanner is VisionKit `DataScannerViewController`, configured for QR codes only. It recognizes one item. It completes automatically on the first non-empty QR payload. It shows Cancel and one instruction. It presents full-screen above the pair sheet. The sheet stays when the scanner leaves. VisionKit and camera authorization live only in `Tilecast/Features/System/QRScanner/`.

The app requests camera permission only when the person taps Scan QR code. The app never prompts at launch, sign-in, server connection, or Fleet load. When permission is denied or restricted, the app shows Camera Unavailable with an Open Settings path, and Studio keeps manual code entry.

The app advertises the scanner only when the hardware supports the Data Scanner and camera authorization still permits a scan. Data Scanner needs A12 Bionic or later. Manual code entry works on every device. Pairing never requires scanning.

A scanned QR is input, not authority. Scanning never changes the configured server. Scanning never bypasses installation verification. The app never loads the scanned URL. Studio extracts the pairing code and resolves it against the active Tilecast Server. The approval URL carries the installation ID as non-secret context: `/screens/pair/<code>?installation=<uuid>`. A QR from the same installation resolves even when its origin differs from the configured address, for example a LAN address against a public hostname. A QR from another installation cannot trigger a pairing lookup.

Use `useNativeQrScanner()` in `apps/dashboard/src/native-host/useNativeQrScanner.ts`. It generates the request id, ignores stale results, and resolves cleanly on unmount. QR parsing lives in the pairing feature, not in the hook.

### System maps

`systemMap` is a generic progressive enhancement for geographic visualizations. Studio remains the product interface and remains responsible for fetching, filtering, labeling, and navigating its resources. The app receives only one complete map snapshot:

- an opaque map id and localized title;
- at most 500 points, each with an opaque id, localized title and optional subtitle, latitude and longitude, a semantic tone, and an optional opaque action id;
- no route, screen model, location model, credential, or API response.

The main page sends `system/map-present`. A later snapshot with the same map id updates the native view. `system/map-dismiss` withdraws it. The app uses SwiftUI MapKit and asks for no location permission because it shows Studio-supplied coordinates rather than the device's position.

A point action sends `system/map-action`; Studio decides what it means and performs normal React Router navigation. Closing the native map sends `system/map-dismissed`. A main-frame navigation, server switch, or sign-out withdraws the old map and its actions, so an action can never escape the document that created it.

Browser Studio never depends on this capability. A host without `systemMap` keeps the web map, so adding or changing an ordinary Studio map requires no Swift work.

### Deep links

A deep link brings a person back into a configured Tilecast installation. The URL is `tilecast-ios://open?installation=<installation-id>&path=<studio-path>`. The path is percent-encoded. `DeepLink` in `TilecastCore/DeepLinks/` builds and reads it.

- The URL holds no secret. It names an installation, never an address. A Tilecast installation can use any domain. The app uses its own URL scheme.
- The OAuth callback `tilecast-ios://oauth/callback` uses the same scheme and a different host. `DeepLink.parse` ignores it, and the sign-in session keeps handling it.
- A link with a repeated parameter, user information, a port, a fragment, or a URL longer than 4096 characters is invalid. Unknown extra parameters are ignored.

The path is valid when it is an ordinary same-origin Studio path: it starts with a single `/`, it has at most 2048 characters, and it has no control character, whitespace, backslash, or dot segment (also percent-encoded). It must not be in `/__native`, `/login`, `/setup`, or `/oauth`. Sign-in, first-run setup, and OAuth approval have their own entry points. The rule is generic: the app does not list Studio routes. The shared fixture `deepLinkPaths` in `packages/native-bridge-schema/fixtures/messages-v1.json` holds the accepted and refused paths, and Studio and the app both run it.

`StudioHost.open(_:)` is the one resolver. A push notification or an App Intent later builds a `DeepLink` and calls it, so no second routing path exists:

1. The resolver finds a server profile with the installation ID. If none exists, it shows a notice that says the link cannot be opened, and it does nothing else. It contacts no host and it never adds a server from an incoming URL.
2. It queues the link, and it opens the profile's server when that server is not active. Opening a server verifies its installation identity first. A changed installation shows the identity-changed state, and the link ends.
3. The link waits until the main page is ready. The page is ready when its Studio finished the bridge handshake, reported `deepLinks`, and published its navigation catalog, which means that it is signed in. A link that arrives before launch finishes, during sign-in, or before Studio loads waits for that moment.
4. The app sends the path with `navigation/open-path`, and React Router navigates. Unsaved-change blockers apply. The app never loads the page URL for a link. Studio validates the path again and refuses the authentication paths.
5. A link expires after five minutes. Switching to another server, removing the server, and signing out also end it. Studio retries a delivery that its router did not accept for a short time, because Studio can report ready before its router listens.

### Resource context

Handoff, Quick Notes, and on-device search share one description of the visible page, `StudioResourceContext` in `TilecastClient`:

- the installation ID that the app verified for the page;
- the Studio path that Studio reported, which must pass the deep-link path validation. It is the canonical destination, and on the verified server address it is the browser continuation URL;
- a title: the resource's name, or the active destination's title;
- the resource the page shows, when Studio named one: its type, identifier, and name;
- a persistent identifier, `<installation>/<type>/<id>`, or `<installation>/path<path>` for a page without a resource. Resource identifiers are unique within one installation only, so every identifier the app publishes includes the installation.

Studio is the source of all of it. The app offers `resourceContext` in the main page's `config/get` reply. Studio then adds `resource` to `navigation/state`, from the same route metadata and the same authorized read that name its breadcrumb (`useCurrentResource` in `apps/dashboard/src/navigation/useBreadcrumbs.ts`). A plugin resource has no stable type and is reported as none. Studio sends a resource only after the Server returned it to this account. It sends `resource: null` when the page shows no resource to this account, including when the read fails, for example after access changed, and leaves `resource` out while the read is pending.

The app validates the resource as untrusted input before any system sees it: the type is a short lowercase token, the identifier is at most 128 characters of `[A-Za-z0-9._:-]` and is one whole segment of the path in the same message, the title is at most 200 characters and contains no Tilecast credential prefix, and the object has no other properties. A failure refuses the message as `malformed`. A provisional navigation clears the path and resource. Commit clears them again even if early bridge negotiation preserved the navigation catalog; the integrations wait for a fresh navigation state before publishing the context. `StudioHost.resourceContext` is nil unless that page is ready and signed in.

The context carries no credential, cookie, HTML, page content, screenshot, or URL that Studio supplied. An older Studio sends no resource, and the integrations fall back to the path and the destination title. An older app does not offer the capability, and Studio sends no resource.

### Handoff

The app publishes the Studio page that it shows as an `org.tilecast.activity.studio` user activity, so that a Mac with the same Apple Account can open the page in its browser. It also continues the activities of Tilecast for Apple Watch. `StudioHandoff` in `Tilecast/App/` does both, and `StudioActivity` in `TilecastClient` makes each activity. The full contract is in [Tilecast for Apple Watch](watchos-app.md#handoff).

- The app publishes an activity from `StudioHost.resourceContext`, only while the page is ready and signed in. The app does not make Studio paths. The activity's title is the resource's name when Studio named one.
- `webpageURL` is the path on the address of the active server, which the app verified. No associated domain is necessary. `userInfo` holds only the installation ID and the path, and both are required keys. `persistentIdentifier` is the context's persistent identifier. Search, public indexing, and prediction are off.
- A continued activity becomes a `DeepLink` with its installation ID and path, and goes to `StudioHost.open(_:)`. All deep-link rules apply. A continued activity opens a page and never starts an action.
- Sign-out, a server switch, and the end of the page end the activity.

### Quick Notes

The Studio page activity is also what Quick Note links to. Add Link in a Quick Note on iPad, or on iPhone where the system offers Quick Note, saves the current page. Opening the link later continues the activity like Handoff does.

- `StudioHandoff` makes a new activity for each page. The activity's element is the page's context, so SwiftUI does not reuse the activity of the page before.
- `persistentIdentifier` and `targetContentIdentifier` are the same value, the context's persistent identifier. Apple asks for a stable value that is unique across devices. A resource's identifier stays the same across renames, and it includes the installation. `webpageURL` is the fallback on a device without the app.
- The title is the resource's name or the destination's title. Quick Note shows it in the link.
- The activity carries no page content or screenshot. The app does not pass the selected text to Quick Note: no public API does that for a web view. Studio's text selection keeps WebKit's own behavior.
- Opening a link resolves through `StudioHost.open(_:)`. A link to an installation that this device does not have opens nothing. A link to a signed-out installation waits for sign-in. The Server decides whether the account can still see the page.
- On sign-out, a server switch, or a changed installation, the activity ends. The context is nil until a signed-in page reports a path again.

### On-device search

Resources that the person opens in Studio appear in system search on that device. `ResourceSearchIndex` in `TilecastCore` decides what to index and when to remove it. `SpotlightWriter` in `Tilecast/Features/System/Spotlight/` writes the entries to the named Core Spotlight index `org.tilecast.resources`.

What it indexes:

- Only a resource that Studio named in `navigation/state`, after Studio's own authorized read, at the path Studio reported. The app makes no request for the index, keeps no catalog of resources, and makes no Studio path.
- Only on the resource's own page, where its identifier is the last path segment. An editor or a tab below that page is the same resource.
- Screens, Display Groups, Playlists, Layouts, Schedules, Data Sources, and Widgets. Campaigns and plugin resources stay out.
- Each entry has the resource's name, its localized kind, and the server's display name, so results from two installations can be told apart. It has no contents, data-source values, diagnostics, screenshots, media, or credentials. Entries are never eligible for public indexing, and the Studio activity is not indexed a second time.

Partitions and removal:

- Each entry's domain is `<installation>.<partition>`. `ServerProfile.searchPartition` is a random value that each completed sign-in replaces. Sign-out and a changed installation clear it. It identifies nothing on the server. Core Spotlight deletes a domain with all of its entries.
- `reconcile()` runs at launch and whenever the server directory changes. It deletes every recorded domain that no longer belongs to a signed-in profile. A sign-out, a removed server, a replaced installation, and a new sign-in, which might be another account, therefore remove the earlier entries. The app records only the domains it wrote, in user defaults. A domain stays recorded until Core Spotlight confirms its deletion, so a failed deletion is tried again.
- When Studio reports `resource: null` at an indexed path, the entry goes. That happens when the resource was deleted or the account lost access to it, because Studio's read was refused. A pending read leaves the entry alone.
- Each entry expires 14 days after the last visit. The app cannot learn about a deletion or a permission change on the Server while the person does not open the page, so stale entries expire instead of staying.

Opening a result:

- The result continues as a `CSSearchableItemActionType` activity. `ResourceSearchIndex.deepLink(forIdentifier:)` reads the installation and the path from the entry's identifier. It opens nothing for an entry whose partition is no longer the profile's current one, and the app removes that entry.
- Otherwise the link goes to `StudioHost.open(_:)`, with all the deep-link rules. Studio reads the resource again, and the Server decides whether the account may see it. The indexed name is never an authorization.

The **Show in Spotlight** switch in the Servers sheet turns indexing off for the app. Turning it off deletes every entry the app wrote, and the app deletes them again at the next launch in case that deletion did not finish. UI tests that pass `-TilecastEphemeralServers` index nothing.

The app writes `CSSearchableItem` values directly, not App Intents entities. `indexAppEntities` has no domain identifier, so entries could not be removed per installation and sign-in. Associating an entity with each item would require an entity query that resolves identifiers from a local catalog, which would be a second resource index, and it would add a Shortcuts surface. Search therefore does not add Siri or Shortcuts actions.

### Find on Page

Find on Page is WebKit's own find navigator, shown with `findNavigator(isPresented:)` on the `WebView` that is on screen. It searches the page as it is drawn; no script runs for it, and it never creates a second `WebView`.

- **Command-F**, a **Find on Page** menu command, and a **Find on Page** button open it. The button is in the native back bar of a drill-in page, the sidebar header menu on iPad, and the fallback menu. Studio's own command search keeps Command-K, and no Studio editor uses Command-F.
- `FindOnPage` (`TilecastCore/Web/FindOnPage.swift`) records which surface the navigator is on: the main page, or the presented page once its content is ready (`StudioHost.findSurface`). It is on one surface at a time.
- The navigator closes when the main page moves to another path or the presentation changes or ends, so a search never stays open over a page it did not search. Studio acknowledging the same location again does not close it.

### Full-page screenshots

After a screenshot, the system's screenshot editor offers **Full Page** for the Studio pages that qualify: Fleet (`/screens`), a Screen, Activity, Diagnostics and repairs, and Player updates. Studio decides which pages qualify, in the route's `fullPageCapture` handle. Any other page, including any page that can show a secret, offers only the screen. So does a qualified page while anything covers it: a Studio presentation, a native sheet such as media upload progress or the screen preview viewer, Quick Look, or an alert.

Studio scrolls inside its own content container, not the document, so WebKit alone would draw only one screen of it. The capture is therefore a short exchange on the main page's bridge:

1. The scene's `UIScreenshotService` asks for a PDF. `FullPageScreenshotProvider` calls `StudioHost.captureFullPage()`, which answers nil unless the main page is on screen, ready, and signed in, with no presentation over it.
2. The app sends `capture/prepare` with a new capture id. Studio (`useNativeFullPageCapture`) refuses when the page does not qualify, is still loading, shows a dialog, or another capture is active. Otherwise it lays the shell out as one document: the content container and every nested scroll container that clips its content grow to full height, sticky and fixed parts take their place in the flow, and toasts hide. It scrolls the document so the part that was on screen stays on screen, so nothing that loads when it becomes visible starts loading.
3. Studio answers `capture/prepared` with the document's size and the part that was on screen, in CSS pixels. A document taller than 14,400 pixels, the largest PDF page that readers display reliably, is refused rather than cut off.
4. The app draws the existing page with `WebPage.exported(as: .pdf(region: .contents))`, then sends `capture/end`, and Studio restores its layout and scroll position. Studio also restores it after 10 seconds, when it navigates, or when the bridge goes away.
5. `FullPagePDF` checks that the PDF covers the whole document, within 2 percent, and converts the visible part to the page index and bottom-left PDF rect that the screenshot service expects. A PDF that does not cover the document, is larger than 48 MiB, or belongs to a page that navigated meanwhile is not offered.

The app waits at most 3 seconds for Studio's answer. A new screenshot cancels a capture still in progress. The PDF is the page as drawn, with selectable text. No page content, HTML, or script crosses the bridge, and nothing is stored.

### File exports

Studio can offer `systemFileExport`-aware download controls for settings JSON, backup archives, Activity CSV exports, and cached Android and Windows Player packages in Add screen. A browser keeps its normal download behavior. Older hosts without file export show instructions to sign in to the same Server in a browser to download Player packages. The page fetches the same-origin attachment using its existing web session (no redirects); settings JSON can be created directly within Studio. Only the explicitly requested file bytes cross the bridge. When a release manager opens Manage player downloads from Add screen, `presentation/navigate` closes the sheet and opens the release library in the main Studio page.

If an imported backup name does not meet the native filename requirements, Studio uses `tilecast-backup-<archive-id>.tar` for the exported copy. The Server archive and its download URL do not change.

The `system/file-export` protocol starts with an opaque request identifier and a safe filename, then appends acknowledged base64 chunks of at most 256 KiB decoded. Finish closes the staged file and shows it: in Quick Look when the system can preview it (PDF, images, CSV, JSON, and similar), whose share button includes Save to Files, and in the system share sheet otherwise. Cancel, an invalid transfer, an idle timeout, or document withdrawal removes incomplete staging. Native permits one export at a time with an 8 GiB maximum and never accepts a URL, directory, credential, or arbitrary path. Staged files use iOS file protection, stay until every consumer is done with them (see [Quick Look and Markup](#quick-look-and-markup)), and are swept at the next launch if interrupted. Keep the app open until the export finishes. Other attachments still use the existing unsupported-download notice.

### Quick Look and Markup

`FileExportCoordinator` stages two kinds of file: Studio exports, and images the app makes, such as a screen's preview. Each is a `StagedFile` in its own protected directory. Every consumer holds the file and releases it once: Quick Look, the share sheet, and the share sheet for a marked-up copy. The last release removes the directory and every copy in it, and the launch sweep skips anything still held.

`StagedFilePresenter` shows a file in `QLPreviewController` when the system can preview it, and in the share sheet otherwise. For images and PDFs, Quick Look offers Markup in its `.createCopy` mode: the original is never changed. When the person finishes, Quick Look hands the app an edited copy, which the app keeps beside the original as "<name> (Edited)". After Quick Look closes, the share sheet offers that copy, so the person decides where it goes. Nothing is uploaded, and an asset on the Server is never replaced from the app. SwiftUI's `quickLookPreview` has no editing mode, so this is a small UIKit adapter.

### Screen preview viewer

On a Screen's page, when the app holds a native credential for the server, a **Screenshot** button opens the latest still image of that screen in a native sheet. The button is in the native back bar, the sidebar header menu, and the fallback menu. Studio names the screen through the [resource context](#resource-context); the app knows no Studio route.

- `ScreenPreviewSession` (`TilecastOperations`) reads through the shared operations service with the native credential, which never reaches Studio. It follows Studio's lease policy: the first renewal asks for a capture, later renewals every 30 seconds only keep the session alive, and the Server deduplicates captures. It reads the preview metadata every 5 seconds and downloads an image only when a newer capture exists, at most 960 pixels wide. An expired session is renewed once and the image read again.
- The sheet shows the screen's name, the image with pinch and double-tap zoom, when it was captured, and **Out of date** after 45 seconds. **Refresh** asks the Player for a new capture. A screen whose content is protected shows no image.
- It reads `GET /api/v1/screens/{id}/preview` between detail reads, and the screen's detail every sixth read for the capture availability and the presentations. A Server without the metadata route answers from the detail.
- **Watch Live** closes the sheet and then opens Studio's Live Stream presentation at the path the screen's detail gives. It is disabled, with the Server's reason, when the Player cannot stream.
- **Live Text** is a toggle. Turning it on recognizes text in the current image with VisionKit's `ImageAnalyzer`, on the device, through an `ImageAnalysisInteraction` on the image view. A new image or turning it off cancels recognition still running. The interaction offers text selection only: data detectors, links, and QR codes are not offered, so nothing recognized opens on its own. Recognized text is never stored or uploaded. The toggle is hidden where `ImageAnalyzer.isSupported` is false.
- **Markup** and **Share…** stage the image the sheet shows, then open Quick Look or the share sheet. The person chooses explicitly; the app saves nothing on its own.
- Images stay in memory. The Watch keeps its own smaller viewer.

### Drag and drop

#### Dropping media into Studio

Dragging photos or videos from another app (Photos, Files, Safari, or a second app in Split View) onto Studio's **Upload media** zone uploads them natively, into the folder Studio chose, the same way **Choose files** does. There is no full-screen overlay: the rest of the page keeps WebKit's own drag and drop.

1. When a drag that carries files from outside the page enters the zone, Studio sends `system/media-drop-target` with the zone's visible rect, the media kinds, and the destination folder. Studio sends it only when the host offered `nativeMediaDrop` and reported intake available, and only when the zone has a destination: an account with restricted content access must have chosen a writable folder, so a drop never falls back to the library root.
2. The app places its own drop target exactly over that rect (`MediaDropTargetOverlay`, a SwiftUI `DropDelegate` on the page that asked). The drag lands on either the overlay or the page, never both. If the page actually receives a drop, it uses its browser uploader rather than suppressing it based on an earlier native acknowledgement.
3. On the drop, the app takes every image and movie item at once. Each item loads through the same `PickedMedia` `Transferable` the Photos picker uses, which copies the other app's file into a protected staging inbox immediately, because the other app promises it only for the length of the drop. `MediaIntakeCoordinator` then stages every item and uploads them as one intake, with the checkpoints and background continuation of any intake, and reports to Studio's request.
4. The target goes away when the drag leaves it or ends, after eight seconds without the drag reaching it, when a presentation closes, and on a server switch or sign-out. An abandoned target reports a cancelled intake with no uploads to the originating document while it is still current. Studio negotiates a new request on re-entry, even before the cancellation arrives.

Items of other types are not accepted by the app's target. When the host cannot take a drop (no native credential, or an older app), Studio keeps its own drop handling, which uploads through the browser path.

#### Dragging out of the app

On a page with the native navigation bar, the title is the page's `navigationDocument`: it drags out, and shares from the title menu, as the page's browser address on the verified server. The address comes from the [resource context](#resource-context) that Studio reported, so it carries no credential, cookie, token, or page content, and opening it elsewhere asks for that browser's own sign-in. WebKit's own drags of links and selected text from the page are unchanged.

### Native media intake

Native media intake does one job, for Studio's upload panel and for the native [Media library](#media-library):

```text
Choose media with Apple's system UI
        ↓
upload it with the native Tilecast API credential
        ↓
tell Studio how it ended
```

Studio keeps organizing, editing, assigning, and publishing media.

#### Entry point and fallback

Studio decides when "Upload media" is available. In `MediaUploadPanel`, the **Choose files** button uses native intake when the host can, and the browser file input everywhere else.

1. When the panel mounts, Studio sends `system/media-intake-status`. The reply `available` is `true` only when the app has a native credential for the connected server. A server released before native API access, an app that signed out, an inactive presentation, or an intake already in progress report `false`. Both active Studio pages use the same coordinator and credential; the picker and progress UI belong to the requesting sheet. An older host without presentation media intake retains the web uploader.
2. When `available` is `true`, a click sends `system/media-intake` with an opaque `requestId`, media kind hints (`image`, `video`), `multiple`, and an optional `folderId`. The request has no file data, no path, and no credential. `folderId` is the Media folder that Studio chose for the upload. An account with restricted content access must name one of its writable folders, because the Server refuses an upload without a folder (`upload_folder_required`). The app sends the folder in the upload session request and does not decide it. The Server checks the folder when the session starts and when the upload completes. The app maps a refusal to a message: `403` means the role cannot upload media, and `404` or `422` means the folder is not available to the account.
3. When the reply is `unavailable`, Studio stops offering native intake and uses its own uploader. The status answer arrives before the click, so the click that opens the browser file input still has its user gesture.

Studio disables **Choose files** while that control has an active native intake. A repeated request does not replace its request ID. A matching completion or a refused request enables the control again.

A presentation page cannot start intake. The app ignores the request from a page that is not the main page with `forbidden`.

#### Choosing

`MediaIntakeCoordinator` moves the flow to `choosing`, and the app shows a dialog with **Photo Library** and **Choose Files…**.

- **Photo Library** uses `PhotosPicker`. The app asks for the `.compatible` encoding, so the picker gives JPEG instead of HEIC and widely supported video. The app does not ask for the Photos library permission and does not read the library. `PhotosPickerItem.loadTransferable` copies the item to a file through `Transferable`.
- **Choose Files…** uses `fileImporter`. The URL is security scoped. `FileImportSource` opens access for the copy only, reads the file with file coordination (which also downloads an iCloud Drive file), and releases access when the copy ends.
- Multiple selection works where the picker supports it. There is no custom Photos or Files browser. A camera action is not part of Milestone 8A.

#### Upload transport

`MediaUploader` uses Tilecast's existing resumable upload protocol through the generated Swift client. There is no iOS-only upload API and no second REST client.

| Step     | Operation              | Notes                                                                                     |
| -------- | ---------------------- | ----------------------------------------------------------------------------------------- |
| Create   | `createUploadSession`  | Sends the file name, the MIME type, and the size                                          |
| Append   | `appendUploadBytes`    | `PATCH` with `Upload-Offset`. A chunk is 2 MiB. The server answers `204` when it saved it |
| Recover  | `inspectUploadSession` | `HEAD`. The `Upload-Offset` header tells the app how many bytes the server holds          |
| Finalize | `completeUpload`       | The server checks the size and starts processing. `409` means that bytes are missing      |
| Cancel   | `cancelUpload`         | Best effort, when an upload ends without an asset                                         |
| Follow   | `getAsset`             | Read for display only, until the server marks the asset ready or failed                   |

- The client sends `Authorization: Bearer` from `NativeAuthSession` and nothing else. `BearerAuthenticationMiddleware` removes any `Cookie` header, and the upload sets no `X-CSRF-Token`. The session has no cookie storage and refuses every redirect. Certificates are evaluated normally. Nothing in this code logs the header.
- After a lost answer, a network error, `408`, `429`, or a `5xx` status, the uploader asks the server for its offset with `HEAD` and continues from there. A chunk that arrived is not sent again, and a chunk that did not arrive is not skipped. After five consecutive failures of one step, the upload ends with a message that the server is not reachable.
- A `401` rotates the access token one time through the normal single-flight rotation. A second `401` ends the upload as unauthenticated.
- `413`, `415`, and `507` map to "larger than the server allows", "type not accepted", and "no space left". A `200` answer to `completeUpload` whose body the app does not understand still counts as a finished upload, because the server finalized it.

The generated client refuses enum values that the contract does not list. A newer server that adds an asset status could break `getAsset` in an installed app. The app treats an unreadable status as "uploaded", and the upload never fails because of it.

#### Staged files

`MediaStaging` keeps every copy below one directory, `TilecastMediaIntake` in Application Support, so iOS does not purge a file that an interrupted upload still needs. The directory is excluded from backups. Its files use `completeUntilFirstUserAuthentication` protection: an upload that continues in the background can read them while the device is locked, and nothing can before the first unlock after a restart. Each intake has a subdirectory. Names are generated: a picked file name is display text and upload metadata, and it never becomes a path. The app removes path components, control characters, and characters past 255 from a name.

- Every chosen file is copied before the first upload starts, so a provider's file is read while it is still available, and an interrupted upload can resume from the copies.
- A copy is removed as soon as its upload ends, unless iOS interrupted it.
- The intake directory is removed after success, after the person cancels or discards, after a definitive failure, when the person signs out, and when the person removes the server. A server switch removes an active intake, and keeps one that iOS already interrupted.
- At launch, the sweep keeps only interrupted intakes that can still resume (see below) and removes everything else, including the temporary directory earlier versions used.
- Media contents are not stored in app preferences, in the Keychain, in state restoration, or on the bridge.

#### Continuing in the background

When the person starts an upload, or resumes one, the app submits a `BGContinuedProcessingTaskRequest` (`<bundle id>.media-upload.<uuid>`, permitted in `Info.plist` as `<bundle id>.media-upload.*`) with the `.fail` strategy. iOS then lets the upload keep running for a while after the person leaves the app, and shows its progress in the system UI. The app reports bytes as the server holds them and "n of m uploaded" as each file settles, because iOS ends a task that looks stalled. If iOS declines the request, the upload runs only while the app is open, and the sheet says so.

The task runs in the app's own process, with the app's one `NativeAuthSession`. Refresh token rotation stays single-flight in that actor, so no second process can present the same refresh token.

When iOS ends the time, or the person stops the task from the system UI, the upload stops without cancelling the server's upload session, and each unfinished file shows **Paused**. The sheet then offers **Resume** and **Discard**. Studio receives the result it was waiting for (`cancelled`, or `partial` when some files arrived) and stays usable.

#### Checkpoints and resuming

Each intake directory has a `checkpoint.json`, written atomically and with the same protection as the files, after every step that matters: when files are staged, when the server opens a session, when every byte is sent, and when a file ends. It records the owner (server, verified installation, and account partition), Studio's request ID and folder, and for each file its display name, generated file name, size, MIME type, upload session ID, state, and asset ID. It holds no credential, no token, no path outside the intake directory, and no file contents.

**Resume** uploads each paused file from where the server says it stopped:

1. `HEAD` on the recorded session. `finalized` means the server already made the asset, so the file counts as uploaded and `completeUpload` is not called again. This prevents a duplicate asset when the app was ended after completing but before recording it.
2. An open session continues with `PATCH` from the server's `Upload-Offset`.
3. A session the server expired, cancelled, failed, or no longer has (`404`), or one with a different length, is cancelled and the file starts again in a new session.

Only the coordinator runs uploads, one intake at a time, so two runs never send or complete the same session.

After the app was ended, the next connection to the same server offers the interrupted intake in the same sheet. It is offered only to the same owner: the same server, the same verified installation, and the same account partition, which a sign-out clears and each sign-in makes anew. An intake from another account on that server is removed. Interrupted intakes expire after 24 hours, the server expires idle sessions on its own schedule, and a removed server takes its intakes with it. **Discard** cancels the recorded sessions on the server (best effort) and removes the files. When resumed files finish, the app sends `system/media-intake-completed` again for the original request ID, so Studio refreshes its media.

#### Background `URLSession`, evaluated

A background `URLSession` lets `nsurlsessiond` transfer files while the app is suspended or ended. The app does not use one for media uploads:

- Each `PATCH` would need the bearer access token in a request held by the system daemon, possibly after the token expires. The upload could not rotate it there, and rotating it when iOS relaunches the app for session events would add a second place that presents the refresh token.
- The resumable protocol needs a `HEAD` reconciliation and a decision after each lost answer. Background sessions retry on their own schedule, so the app would see the outcome only later, and could not stop a chunk after the server's offset moved.
- Background sessions upload from files only. Each 2 MiB chunk would have to become its own file.
- `BGContinuedProcessingTask` covers the case that matters, an upload the person just started, with honest progress in the system UI. The checkpoint covers the rest: the app ending, or iOS ending the time.

A later version can revisit this if the server accepts whole-file uploads with a short-lived, upload-scoped token.

#### Progress

While files transfer, the app shows a sheet with the file name, a progress bar, and one state for each file: preparing, uploading, processing on the server, uploaded, failed with a reason, cancelled, or paused. **Cancel** stops the transfer; files that already arrived stay on the server. **Done** closes the sheet, and swiping the sheet away is off while files transfer or wait to resume. A footer says whether the upload continues when the person leaves the app, or that the app must stay open.

A picker or the sheet never rebuilds or moves the Studio web view. Their presentations belong to the shell root, and the same `StudioPage` shows under them.

#### The result

When every upload ends, the app sends `system/media-intake-completed` with `requestId`, `outcome`, and `uploadedCount`:

| Outcome     | Meaning                                                            |
| ----------- | ------------------------------------------------------------------ |
| `completed` | Every chosen file uploaded                                         |
| `partial`   | Some files uploaded and some did not, or the person cancelled late |
| `failed`    | No file uploaded, for a reason other than cancellation             |
| `cancelled` | The person cancelled before any file uploaded                      |

The message has no file data, no token, and no asset model. Studio refetches its own `["assets"]` queries when `uploadedCount` is more than zero, through `NativeMediaIntakeRefresh`. The panel that asked shows a short status line. If the Studio page that asked no longer exists, the app does not deliver the result to a different presentation. When a secondary-page upload accepts files, the main page also receives a cache refresh result, including any already accepted files if the presentation closes during transfer.

A switch to another server or a sign-out ends the intake and sends nothing, because the page that asked belongs to a session that ended.

#### Testing

Automated tests use no Photos library and no iCloud. Fixtures replace the pickers:

- Swift tests run the uploader against a fake upload server, with fault injection for lost answers, dropped connections, `503`, `409`, redirects, and cancellation. They check the wire: the bearer token, no cookie, no CSRF token, and the offsets sent. Durability tests interrupt an upload mid-file through a stand-in for the system task, then check that the session is kept, that resuming continues at the server's offset, that a finalized session is never completed again, that a relaunch offers the intake to the same owner only, and what the launch sweep keeps.
- Debug builds accept `-TilecastFixtureMediaPicker`, which replaces the system pickers with two generated images, and `-TilecastFixtureNativeCredential`, which gives every server a stored refresh token. The UI tests use them with `FixtureStudioServer`, which speaks the upload protocol. Release builds contain none of this code.

For a real test with the Photos picker and the Files app, see `apps/ios/README.md`.

## Authentication

The app has two authentication channels for each server. They are kept separate:

| Credential                   | Where it is kept                                  | Who uses it            |
| ---------------------------- | ------------------------------------------------- | ---------------------- |
| HttpOnly Studio cookie       | The server's `WKWebsiteDataStore` only            | Studio in the web view |
| OAuth access token (`tca_`)  | Memory in `NativeAuthSession` only                | Native API calls       |
| OAuth refresh token (`tcr_`) | The Keychain only                                 | `NativeAuthSession`    |
| Password, passkey, MFA       | The server's own pages in the system browser only | The server             |

Page JavaScript and the native bridge never get an access token, a refresh token, the cookie, the CSRF token, or a Keychain value. The web view does not use bearer authentication. Native API requests do not use the Studio cookie.

### Sign-in

When Studio reaches `/login`, the app starts `ASWebAuthenticationSession` at the configured server's origin. The server's own sign-in page handles passwords, authenticator codes, recovery codes, passkeys, and the enrollment policy. The app does not show a native password, code, or passkey form.

1. `IOSSignInRequest` makes a PKCE S256 challenge and a random state. The fixed `tilecast-ios` client uses the exact callback `tilecast-ios://oauth/callback`.
2. The server records the approval and redirects to the callback with the code, the state, and `iss` (RFC 9207). `iss` is the origin of the approval page, as the browser reports it in the `Origin` header. The approval requires the session cookie and its CSRF token, so only a Studio page from that server can make the request. The server does not use forwarded headers for `iss`. When the request carries no usable `Origin`, the server refuses the ceremony instead of returning a callback without `iss`, so this server never looks like one released before `iss` existed.
3. The app refuses the callback if the state is wrong, or if `iss` is present and is not the origin of the server that started the attempt. The app refuses it before the code goes anywhere. This prevents a mix-up between the many unrelated servers that one app can connect to.
4. `NativeAuthSession` sends the code and the verifier to `POST /api/v1/oauth/ios-session`. The server sets the normal Studio cookie and returns the grant's native credential. The app asks for the `read`, `write`, and `admin` scopes, because a Studio session has the full authority of the user. The server refuses a grant with fewer scopes and revokes it.
5. If the sign-in ended while the code exchange was in flight, the app stores nothing and revokes the new grant. Sign-out, removal of the server, and closing the page end a sign-in this way. Otherwise the app writes the refresh token to the Keychain. Native API access starts only after this write succeeds. The app keeps the access token in memory.
6. The app puts the cookie into only this server's data store, and reloads Studio.

One authorization gives both channels, so the user authorizes one time. The grant is "Tilecast for iOS" in the user's account security. It stays active until the user signs out, removes the server, accepts a changed installation, or revokes the grant, or until the server invalidates it.

The server links the Studio session to the grant. Revoking the grant ends the Studio session. Signing out of that Studio session revokes the grant. When the server signs a user out everywhere (a password change, a factor reset, or deactivation), it also revokes each grant that backs a Studio session, because such a grant could start a new session.

### Credential storage

`NativeCredentialStore` keeps only refresh tokens. `KeychainCredentialStore` stores each one as a generic password in the data protection keychain:

- The account is the profile UUID and the installation ID. Two installations never share an item, also when the same user signs in to both. A profile that is rebound to a new installation cannot read the old item.
- The accessibility class is `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, so later background work can refresh. The item is not synchronized to iCloud Keychain and is not restored to another device.
- The app deletes the item when the user removes the server, and before a changed installation can use the profile. At launch, the app deletes items that no profile owns. Keychain items can stay after the app's files are gone, for example after a reinstall.

The refresh token is never in `UserDefaults`, `ServerDirectory`, JSON files, logs, bridge messages, or state restoration. `NativeCredential` descriptions do not show the tokens.

### Refresh

`NativeAuthSession` is an actor for one verified server. `StudioHost` makes it only after the installation identity check passes, and discards it when the page closes.

- The actor replaces the access token one minute before it expires.
- Refresh is single-flight. All callers that need a new token wait for the same rotation. Tilecast revokes the whole grant when a rotated refresh token is presented again, so two concurrent rotations would sign the app out.
- Refresh uses `POST /api/v1/oauth/ios-session` with `grant_type=refresh_token`. The server refuses a refresh token of another client before it consumes it, so a CLI or MCP token cannot start a Studio session. The general token endpoint does not rotate `tilecast-ios` tokens.
- The actor writes the new refresh token to the Keychain before it gives the new access token to a caller. If the write fails, the app deletes the credential and the user signs in again. The server already retired the old token, and the app does not keep a refresh token only in memory.
- A refused refresh (`invalid_grant`, reuse detection, a revoked grant, or an inactive account) deletes the credential. The app does not try again. A timeout, a DNS failure, an offline device, rate limiting, or a server error keeps the credential.
- A plain refresh does not change the Studio cookie, because a new cookie under a running page would strand Studio's CSRF token. When Studio's own session ends and Studio reaches `/login`, the app asks for `studio_session: true`. The server then starts a new session for the grant, and the app reloads Studio without the browser. If the server refuses, the app opens the system sign-in sheet.

### Sign-out and revocation

Sign-out means the whole app session for that server:

- **From Studio.** Studio does its normal cookie and CSRF logout. Before it shows the sign-in page, it sends `auth/signed-out`. The app revokes the grant (best effort), deletes the refresh token, and drops the access token.
- **From the app.** The Sign Out control is in the compact More list, the regular-width iPad server menu, and the fallback menu. The app deletes the credential first, then sends `auth/sign-out-request`, and Studio does its normal logout. The app does not need a CSRF token. Then the app deletes this server's cookies. Revoking the grant on the server is best effort. If the server cannot be reached, or the app ends while Studio is asked, the local deletion already occurred. Other website data, such as preferences and caches, stays.

After an explicit sign-out, the profile records `signedOutAt`. The app shows its Sign In control and does not open the browser by itself, also after a relaunch. A completed sign-in clears the record. A missing or expired session still opens the browser, as before.

If the grant is revoked remotely, the next refresh fails, and the app deletes the credential one time. If Studio still looks signed in, the app asks Studio to sign out. The linked Studio session has already ended on the server.

The app revokes a grant only through a connection whose installation identity was verified. When the user removes a server that is not connected, or accepts a changed installation, the app deletes the credential locally and sends it nowhere.

### Older servers and older apps

- A current app with a server released before native API access: the server returns only `{"authenticated": true}` and the cookie, and the callback has no `iss`. The app signs in to Studio and native API access is unavailable. The app accepts a callback without `iss`, because such a server cannot send it. State and PKCE still protect that callback.
- An older app with a current server: the older app imports the cookie and ignores the response body, as before. The grant stays active until Studio signs out, which revokes it.

### Generated API client

`TilecastAPI` is generated at build time by the Swift OpenAPI Generator package plugin. `Sources/TilecastAPI/openapi.yaml` is a symbolic link to the composed `docs/openapi.yaml`, so there is no second copy of the contract and no generated Swift in the repository. The configuration does not filter operations. Do not hand-write models for Tilecast endpoints; change the contract instead.

`NativeAuthSession.makeClient()` gives a client for the verified server's address. `BearerAuthenticationMiddleware` is the only code that adds authentication. It sends `Authorization: Bearer` and removes any `Cookie` header. After a 401 response, it rotates and tries one more time. The URLSession has no cookie storage, no cache, no credential storage, and refuses redirects, so the token and the authorization code go only to the server's origin.

The generated client refuses response properties and enum values that the contract does not list. Response schemas that the app decodes before it knows the server version (`IOSSession` and `OAuthTokens`) are open. A later native workflow must make its response schemas open, or must check the server's capabilities first, so that a newer server does not break an installed app.

## Transport security

The app follows App Transport Security with one exception, `NSAllowsLocalNetworking`. That key permits cleartext connections to IP addresses, unqualified host names, and `.local` hosts. `ServerAddressPolicy` narrows it to the private, link-local, and loopback addresses that the shared policy allows. Cleartext to a public host name stays blocked by the system, even if the application policy were bypassed.

- HTTPS certificates are evaluated by the system. The app has no option to accept an invalid or untrusted certificate.
- A server with a certificate from a private certificate authority works after the user installs that authority's profile on the device and turns on full trust for it in Settings > General > About > Certificate Trust Settings.
- Plain HTTP is for trusted local networks only. The add-server flow shows that the connection is not encrypted before the user confirms.
- A connection to a local network address requires the Local Network privacy permission. The app declares `NSLocalNetworkUsageDescription`. When a local server cannot be reached, the error text tells the user to check that permission and opens Settings.
- Loopback addresses need no permission. They are useful in the iOS Simulator only.

## Typography

Native chrome uses Geist, the Studio typeface, so that the app and the Studio page look like one interface. Studio uses monospaced text in the system monospaced font, so native monospaced text also stays in the system font.

- The app bundles the Geist variable fonts from the [Geist project](https://github.com/vercel/geist-font), version 1.7.2, in `apps/ios/Tilecast/Resources/Fonts/`. `Info.plist` registers them in `UIAppFonts`. The SIL Open Font License, `Resources/Licenses/Geist-OFL.txt`, ships in the bundle with the fonts.
- `Font.geist(_:)` in `apps/ios/Tilecast/App/Typography.swift` gives Geist at the size of a system text style. The size follows Dynamic Type. `.headline` is semibold, as in the system style.
- The app root sets `.geist(.body)` as the default font. A view that sets a font must use `Font.geist(_:)`, not a system text style such as `.footnote`.
- Section headers, section footers, and `ContentUnavailableView` titles set their own font, so each one sets `Font.geist(_:)` explicitly.
- `Typography.applyAppearance()` sets Geist on UIKit chrome that the SwiftUI font environment does not reach: navigation bar titles, bar buttons, tab bar items, segmented controls, and search fields. For navigation bars, it changes only the font attributes. The iOS 26 tab bar reads item fonts only from a `UITabBarAppearance`, so the app sets a default tab bar appearance with Geist item titles.
- Alerts, confirmation dialogs, menus, context menus, and swipe actions use the system font. iOS does not let an app change their font.

## Localization

App text is in `apps/ios/Tilecast/Resources/Localizable.xcstrings`, and the local network permission text is in `InfoPlist.xcstrings`. The Watch app, the Watch widget extension, and the iOS widget extension each have a `Localizable.xcstrings` of their own. English is the source language. Spanish and Russian ship with it, matching Studio. Translations follow the Studio terms in `apps/dashboard/src/locales/` and `docs/localization/ru-reference.json`.

`apps/ios/scripts/check-localization.py` compares the strings the compiler extracts for each target with the catalog of that target after a build. It fails when a key is missing a Spanish or Russian translation, or when the catalog contains an unused key.

## Milestones

| Milestone  | Scope                                                                                                                                                                                                                                                                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1          | Host foundation: server profiles, per-server WebKit storage, one main Studio page, navigation policy, server switching                                                                                                                                                                                                                                                 |
| 2          | Implemented: versioned native bridge (`packages/native-bridge-schema`), capability handshake, navigation catalog, adaptive iPhone/iPad navigation                                                                                                                                                                                                                      |
| 3          | Implemented: native API authentication, generated API client, Keychain refresh token, sign-out and revocation. It adds no native product pages                                                                                                                                                                                                                         |
| 4          | Implemented: native presentations, shell-less Studio route, SwiftUI sheets, one reusable presentation page, fallback to web dialogs                                                                                                                                                                                                                                    |
| 5          | Implemented: Pair Screen as a React workflow in a native presentation, with a generic native QR scanner and manual code entry                                                                                                                                                                                                                                          |
| 6          | Settings contract version 2 with semantic metadata, consumed by Studio first                                                                                                                                                                                                                                                                                           |
| 7          | Native generic settings renderer, with fallback to Studio for anything it cannot render                                                                                                                                                                                                                                                                                |
| 8A         | Implemented: system share, semantic haptics, deep links, native media intake, and Studio composition beneath the iPhone floating tab bar                                                                                                                                                                                                                               |
| 8B         | Replaced by the Apple platform operational integrations. See [ADR: Apple platform notifications and operational integrations](adr/ios-m8b-push-and-quick-actions.md)                                                                                                                                                                                                   |
| 9          | Apple Watch app, Watch complications and Smart Stack widgets, and Player update Live Activities. See [Tilecast for Apple Watch](watchos-app.md)                                                                                                                                                                                                                        |
| Native 1–5 | Implemented: Server navigation catalog, native routing, the shared action model, native Overview, Fleet, Screen detail, and Display Groups, the native Media library with integrated media intake, and native playlist, Layout, and schedule browsers with editor transitions to Studio. See [ADR: native-first Tilecast for iOS and iPadOS](adr/ios-native-studio.md) |

Everything not listed as native stays in Studio. The app has no native Media library, content browsers, Activity, Marketplace, or administration yet. Those are phases 4 to 7 of the ADR.

## Known limitations after Milestone 8A

- Studio opens the Layout and Playlist previews with `window.open`. `WebPage` has no new-window hook, so these previews do not open in the app. They can move to native presentations later.
- Arbitrary attachment navigations are refused with a notice. `WebPage` has no download delegate; the explicit settings, backup and Activity file exports use the system share sheet instead.
- The app has one window. iPad multiple windows will return when each scene can own a server safely.
- Passkey sign-in uses the system authentication browser. See [Authentication](#authentication).
- Native media intake, the screen preview viewer, the Watch companion, and the native operations surfaces call the native API. Every other workflow is in Studio.
- A change made in a Studio workspace appears in a native surface at its next read, not at once.
- A native upload continues in the background only while iOS grants continued processing, and pauses when it ends. See [Continuing in the background](#continuing-in-the-background).
- Live Text needs a device where VisionKit text recognition is supported. It has not been checked on a physical device.
- Drops from other apps have not been checked on a physical iPad. The drop target's position comes from Studio's viewport coordinates and assumes the web view's content is not inset.
- Continued background uploads depend on iOS accepting each `BGContinuedProcessingTask`, and have not been checked on a physical device. Package tests cover the checkpoint, resume, and expiry logic with a stand-in for the system task.
- A full-page screenshot draws images that were on screen or loaded. A Fleet preview thumbnail that was never scrolled into view shows its placeholder. Content in a horizontally scrolling table stays clipped at the page width.
- On-device search lists only resources that the person opened on this device. A resource that was deleted or whose access changed elsewhere stays in search until its entry expires or the person opens it.
- The Keychain tests need a signed test process. They are skipped by `swift test` on macOS and in the unsigned CI build, where the in-memory store tests cover the same logic.
- The Studio topbar stays a Studio component. This is intentional: breadcrumbs, search, notifications, and editor controls remain Studio features.

## Qualifying the Apple integrations

The deeper Apple integrations share one resource context, one operations service, one media coordinator, and the one main web view. Check them together, on an iPhone and an iPad, after any change to the bridge, the resource context, or media intake.

| Integration             | Automated coverage                                                                                     | Simulator                                                                               | Physical device still needed for                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Handoff and Quick Notes | Package tests of the resource context and activities                                                   | Activity published per page                                                             | Continuing on a Mac; a Quick Note's link back                                                              |
| On-device search        | `ResourceSearchIndexTests`                                                                             | Indexing and removal                                                                    | Spotlight results and opening one                                                                          |
| Find on Page            | `FindOnPageTests`                                                                                      | Command-F and the navigator on both pages                                               | A hardware keyboard on iPad                                                                                |
| Full-page screenshots   | `FullPagePDFTests`, `FullPageScreenshotProviderTests`, real `WebPage` round trips, Studio layout tests | Native presentation guard and capture after dismissal; screenshot editor needs a device | The Full Page tab on each qualified page                                                                   |
| Screen preview viewer   | `ScreenPreviewSessionTests`                                                                            | Viewer, refresh, Markup, share                                                          | Live Text (VisionKit is not supported in the Simulator)                                                    |
| Quick Look and Markup   | `FileExportTests`                                                                                      | Quick Look and the edited copy                                                          | Markup with Apple Pencil                                                                                   |
| Background uploads      | `ResumableUploadTests`, `DurableIntakeTests`, `StagingSweepTests`                                      | Uploads in the foreground                                                               | The system's continued processing UI, expiry, a locked device, relaunch                                    |
| Drag and drop           | `MediaDropTests`, Studio arming tests, shared fixtures                                                 | Not reachable: no drag from another app                                                 | Drops from Photos and Files in Split View, and the target's position over the zone; dragging the title out |

Cross-feature checks for a device pass:

1. Start a drop upload into a restricted account's folder, leave the app, lock the device, and come back: the upload continued or shows **Paused** with **Resume**, and the asset is in that folder, never the root.
2. With the progress sheet showing, take a screenshot: Full Page is not offered for the sheet, only for a qualified page.
3. Open a screen preview from a Screen page, then use Find on Page: find searches the Studio page, not the viewer.
4. Sign out while an upload is paused: the paused upload and its files are removed, and search entries for that sign-in are gone.
5. Switch servers with a paused upload, then switch back: the paused upload is offered again.

## Build and test

The simulator uses `TilecastHostTests`, an app-hosted unit-test target.
It compiles the same Core test sources as the Swift package.
Real WebKit pages thus receive the `UIApplication` lifecycle and events.
The scheme passes `-TilecastEphemeralServers` to keep host profiles and credentials in memory.
An iOS bridge test requires an application bundle as its process host.
CI keeps the bridge suite in a separate step with its existing time limits and retry policy.
The macOS `swift test` command still uses the package target.
CI runs the `TilecastOperationsTests` package suite with `swift test` on macOS, because it has no WebKit dependency.
The `TilecastWatch` scheme builds and runs the Watch app alone. See [Tilecast for Apple Watch](watchos-app.md#verification).

See `apps/ios/README.md` for commands. The `ios_ci` job in `.github/workflows/ci-ios.yml` runs in Extended validation on `macos-26`: nightly against `main` and on demand for a branch. Normal pull-request validation runs deterministic checks. The affected-area graph still records which contracts belong to iOS — `apps/ios/`, `packages/native-bridge-schema/`, the OpenAPI contract, Studio's navigation icon mapping, and the shared server-address corpus — so a full validation selects the app when any of those inputs change. A change to the bridge schema also runs the dashboard checks because Studio tests run the same fixtures. An ordinary Studio or server change does not build the app because the app loads Studio from the server at runtime. Add an affected-area edge when the app starts to compile or test against another contract, such as the settings schema.
