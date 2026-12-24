# Tilecast for iOS and iPadOS

A native host for Tilecast Studio, with its Apple Watch companion. Read [`docs/ios-app.md`](../../docs/ios-app.md) before you change the app: it contains the architecture rules, the hosting model, and the transport security policy. Read [`docs/watchos-app.md`](../../docs/watchos-app.md) before you change the Watch app, its widgets, or the Player update Live Activity.

## Requirements

- Xcode 26 or later
- an iOS 26 or later simulator, or a device
- for the Watch app, a watchOS 26 or later simulator, or a paired Apple Watch

The app's only packages are Apple's [Swift OpenAPI Generator](https://github.com/apple/swift-openapi-generator), OpenAPI Runtime, OpenAPI URLSession, and HTTP Types. `TilecastKit/Package.resolved` pins them; Xcode and `swift test` both use it. You do not need other tools.

## Build and run

Open `Tilecast.xcodeproj` and run the **Tilecast** scheme. The project uses synchronized folders, so a new file below `Tilecast/`, `TilecastWatch/`, `TilecastWatchWidgets/`, `TilecastWidgets/`, `TilecastShare/`, `TilecastUITests/`, or `TilecastKit/` does not change the project file. Put build settings in `Config/*.xcconfig`, not in the project file.

To run on a device, copy `Config/Local.xcconfig.example` to `Config/Local.xcconfig` and set your team and a bundle identifier that your team can register. Git ignores `Local.xcconfig`.

To connect to a local development server from the simulator, add `http://127.0.0.1:8080`, or the port your server uses.

The **Tilecast** scheme embeds the Watch app, both widget extensions and the Share Extension. For signed builds, register the Share Extension bundle ID (`$(TILECAST_BUNDLE_ID).share`) and the App Group (`group.$(TILECAST_BUNDLE_ID).share`); enable the group on both the iOS app and Share Extension App IDs, including their provisioning profiles. For production these are `org.tilecast.app.share` and `group.org.tilecast.app.share`. The **TilecastWatch** scheme builds and runs the Watch app alone. In a Debug build, the launch argument `-TilecastWatchFixture` gives the Watch app one server and sample Server answers, so you can check its screens without a paired iPhone.

## Test

Core and operations logic tests run on the Mac without a simulator:

```sh
cd apps/ios/TilecastKit
swift test
```

The full suite runs on the iOS Simulator, as in CI. `TilecastHostTests` compiles the same Core test sources inside `Tilecast.app`, so real WebKit pages receive the application lifecycle and events. Use this app-hosted target for simulator Core tests. The scheme passes `-TilecastEphemeralServers` so the host starts with in-memory server profiles and credentials.

The UI tests start a loopback fixture server (`TilecastUITests/FixtureStudioServer.swift`), so they need no Tilecast server and no network access. Run the native navigation and presentation UI tests a second time with `scripts/simulator-destination.py --ipad` to exercise the regular-width `sidebarAdaptable` iPad hierarchy and iPad-specific presentations. Extended validation does this on its dedicated iPad simulator pass.

```sh
cd apps/ios
scripts/check-architecture.sh
DESTINATION=$(scripts/simulator-destination.py)
xcodebuild build-for-testing -project Tilecast.xcodeproj -scheme Tilecast -destination "$DESTINATION" -derivedDataPath build/DerivedData -skipPackagePluginValidation
scripts/check-localization.py build/DerivedData
xcodebuild test-without-building -project Tilecast.xcodeproj -scheme Tilecast -destination "$DESTINATION" -derivedDataPath build/DerivedData -only-testing:TilecastHostTests
xcodebuild test-without-building -project Tilecast.xcodeproj -scheme Tilecast -destination "$DESTINATION" -derivedDataPath build/DerivedData -only-testing:TilecastUITests
```

## Generated API client

`TilecastKit/Sources/TilecastAPI` is generated at build time from the composed contract. `TilecastAPIWatch` generates the same client for watchOS from the same files, because Xcode cannot run one package build plugin for the iOS app and its embedded Watch app. Its `openapi.yaml` is a symbolic link to `docs/openapi.yaml`. Change the contract in `docs/openapi/core.yaml` or a plugin's `api/openapi.yaml`, run `npm run plugins:generate`, and rebuild. Do not copy the contract or check in generated Swift.

The generator runs as a package build plugin. Xcode asks you to trust it the first time. From the command line, pass `-skipPackagePluginValidation` to `xcodebuild`, as the commands above do. To update a dependency, run `swift package update` in `TilecastKit` and commit `Package.resolved`. CI resolves with `-disableAutomaticPackageResolution`, so a stale `Package.resolved` fails the build.

Native API code lives in `TilecastClient/Auth/`. Read [Authentication](../../docs/ios-app.md#authentication) before you change it: the access token stays in memory, the refresh token stays in the Keychain, and neither may reach page JavaScript or the bridge.

## Native bridge and navigation

Studio sends the app its navigation catalog through the native bridge. The app renders the catalog and never names a Studio route or destination. Read [Native bridge](../../docs/ios-app.md#native-bridge) and [Native navigation](../../docs/ios-app.md#native-navigation) before you change `TilecastKit/Sources/TilecastCore/Bridge/` or `TilecastKit/Sources/TilecastCore/Navigation/`. The protocol contract is [`packages/native-bridge-schema`](../../packages/native-bridge-schema/README.md). Its fixtures run in the Core tests and in the Studio tests.

The app shows the one Studio web view through `StudioOverlay`. A `WebPage` can have only one `WebView`, so a layout marks where Studio goes with `StudioSlotView` and never creates a `WebView` itself.

## System integrations

Read [System integrations](../../docs/ios-app.md#system-integrations) before you change haptics, share, deep links, or media intake. The code is in `TilecastKit/Sources/TilecastCore/{Bridge,DeepLinks,Media}/` and `Tilecast/Features/{System,Media}/`.

### Test media intake by hand

Automated tests replace the system pickers with generated files, so a real check with the pickers is a manual step.

1. Start a Tilecast server and add it to the app in the simulator (`http://127.0.0.1:8080`, or your port). Sign in with the system sign-in sheet. Native intake needs the native credential that this sign-in gives. An older server, or an app that signed out, uses Studio's own uploader.
2. Add photos and videos to the simulator: drag files onto the simulator window, or run `xcrun simctl addmedia booted <file>`. Put other files in the Files app the same way, in **On My iPhone**.
3. Open the media library or the **Upload media** command in Studio, and tap **Choose files**. The app asks for **Photo Library** or **Choose Files…**. Each opens the system picker. The app never asks for Photos library access.
4. Choose one or more items. A progress sheet shows each file. When the upload ends, Studio refetches the library. Tap **Done**.

Photos gives JPEG for a photo and a compatible video encoding, not HEIC. A file type that the server does not accept ends with a message on its row.

### Test a deep link by hand

With the simulator open and a server added, replace the installation ID with the value from `/api/v1/system/identity` of that server:

```sh
xcrun simctl openurl booted 'tilecast-ios://open?installation=<installation-id>&path=%2Fscreens'
```

The path must be percent-encoded. A link for an installation that is not configured on the device shows a notice and contacts no host.

### UI test launch arguments

Debug builds accept two arguments that only the UI tests use. Release builds do not contain them.

- `-TilecastFixtureMediaPicker` replaces the system pickers with two generated images.
- `-TilecastFixtureNativeCredential` gives each server a stored refresh token, so native intake is available against `FixtureStudioServer`.

## Typography

Native text uses Geist, the Studio typeface. Use `Font.geist(.body)`, `Font.geist(.footnote)`, and so on, not a system text style. Read [Typography](../../docs/ios-app.md#typography) for the parts of UIKit chrome that `Typography.applyAppearance()` covers and the system surfaces that keep the system font.

## Navigation icons

Tabs, the compact More list, and the adaptable iPad sidebar use Studio's Lucide icons. The icon assets and their Swift maps are generated from Studio. Do not edit them. Run `npm run ios:icons:generate` from the repository root after you change `apps/dashboard/src/navigation/NavigationIcon.tsx` or update `lucide-react`. Read [Icons](../../docs/ios-app.md#icons).

## Localization

Add user-visible text as a SwiftUI literal or with `String(localized:)`. Then add the key, with Spanish and Russian translations, to the `Localizable.xcstrings` of the target: `Tilecast/Resources/`, `TilecastWatch/Resources/`, `TilecastWatchWidgets/`, `TilecastWidgets/`, or `TilecastShare/`. `scripts/check-localization.py` fails when a translation is missing.
