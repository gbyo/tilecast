#!/usr/bin/env bash
# Guards the native/Studio boundary described in docs/ios-app.md and
# docs/adr/ios-native-studio.md.
#
# The navigation catalog comes from the Server (and from Studio once its
# page loads), never a Swift list, so a new Studio page needs no iOS
# change. The app shows a few destinations natively. One registry,
# Tilecast/Features/Navigation/NativeDestinations.swift, names those
# destination ids; no other app source names a destination. Studio paths
# always come from the Server or from Studio, so no app source names a
# Studio route. Tests may use both as data.
set -euo pipefail
cd "$(dirname "$0")/.."

sources=(Tilecast TilecastKit/Sources)
bridge=TilecastKit/Sources/TilecastCore/Bridge
# Icon tokens are a visual vocabulary shared with Studio, not destinations.
icons=TilecastKit/Sources/TilecastCore/Navigation/NavigationIconImages.gen.swift
registry=Tilecast/Features/Navigation/NativeDestinations.swift
native=(Tilecast/Features/Operations Tilecast/Features/Overview Tilecast/Features/MediaLibrary Tilecast/Features/Library Tilecast/Features/Content Tilecast/Features/Actions Tilecast/Features/Navigation)

routes='screens|display-groups|media|widgets|data-sources|playlists|layouts|campaigns|schedules|plugins|activity|settings|users|preferences|overview|fleet|assets|groups|account'
if grep -rnE "\"/($routes)([/?\"]|$)" "${sources[@]}"; then
  echo "check-architecture: Swift sources name a Studio route. Use navigation metadata from Studio instead." >&2
  exit 1
fi

# "groups" is also a protocol field, so it is left out here.
destinations='overview|screens|display-groups|media|widgets|data-sources|playlists|layouts|campaigns|schedules|plugins|activity|settings|fleet'
if grep -rnE --include='*.swift' "\"($destinations)\"" "${sources[@]}" | grep -v "^$icons:" | grep -v "^$registry:"; then
  echo "check-architecture: Swift sources name a Studio destination. Only $registry may name the destinations the app shows natively." >&2
  exit 1
fi

# The app knows only the presentation root. Studio owns every child route,
# so a new presentation needs no Swift change.
if grep -rnE "__native/modal/[A-Za-z0-9]" "${sources[@]}"; then
  echo "check-architecture: Swift sources name a presentation route. Only the root /__native/modal is allowed." >&2
  exit 1
fi

# Native resources use native menus, built from the shared action model in
# Tilecast/Features/Actions. Studio's action-menu presentation is for web
# workflows only.
if grep -rnE "action-menu" "${native[@]}"; then
  echo "check-architecture: native resources use the shared action model and system menus, never Studio's action-menu presentation." >&2
  exit 1
fi

# Native surfaces call the Server through the generated client and the
# shared native session. They add no HTTP client, reach no credential or
# cookie, and never script or read the Studio page.
if grep -rnE "URLSession|URLRequest|SecItem|kSec[A-Z]|HTTPCookie|httpCookieStore|WKWebsiteDataStore|callJavaScript|refreshToken|accessToken" "${native[@]}"; then
  echo "check-architecture: native surfaces must use the generated client and the shared session, never their own transport, credentials, or page scripting." >&2
  exit 1
fi

# Page scripting belongs to the versioned native bridge alone.
if grep -rnE "WKUserContentController|WKScriptMessageHandler|addScriptMessageHandler|userContentController|callJavaScript" \
  "${sources[@]}" | grep -v "^$bridge/"; then
  echo "check-architecture: page scripting belongs to the native bridge in $bridge." >&2
  exit 1
fi

# The bridge answers messages; it never injects scripts, uses a handler
# without replies, or evaluates arbitrary source.
if grep -rnE "WKUserScript|evaluateJavaScript|WKScriptMessageHandler([^W]|$)" "${sources[@]}"; then
  echo "check-architecture: no user scripts, evaluateJavaScript, or reply-less message handlers. See docs/ios-app.md." >&2
  exit 1
fi

# Native code calls Studio through one static receiver script. Messages are
# arguments, never script source.
if grep -rnE "callJavaScript\(" "$bridge" | grep -v "callJavaScript(Self.receiverScript,"; then
  echo "check-architecture: callJavaScript may only run StudioBridge.receiverScript." >&2
  exit 1
fi

# The bridge carries presentation and navigation only: no credentials,
# cookies, or file access.
if grep -rnE "SecItem|kSec[A-Z]|HTTPCookie|httpCookieStore|FileManager|URLSession|UserDefaults|NativeAuthSession" "$bridge" TilecastKit/Sources/TilecastCore/Presentation TilecastKit/Sources/TilecastCore/Web/PresentationPage.swift; then
  echo "check-architecture: the native bridge must not reach credentials, cookies, or files." >&2
  exit 1
fi

# System integrations (Milestone 8A). Each one uses the system's own
# interface and stays inside the boundary the architecture rules draw.
media=TilecastKit/Sources/TilecastCore/Media

# Native media intake chooses media with the system pickers. It never
# reads the Photos library, so it never asks for that permission.
if grep -rnE "PHPhotoLibrary|PHAsset|PHFetch|PHAssetCollection|NSPhotoLibrary|requestAuthorization" "${sources[@]}" Tilecast/Info.plist; then
  echo "check-architecture: media intake must use the system pickers, never the Photos library or its permission." >&2
  exit 1
fi

# The intake uploads with the generated client, whose transport and
# middleware own authentication, cookies, and redirects. It adds no HTTP
# client of its own, keeps nothing outside temporary files, and reaches
# neither the web pages nor credentials directly.
if grep -rnE "URLSession|URLRequest|UserDefaults|SecItem|kSec[A-Z]|HTTPCookie|httpCookieStore|WKWebsiteDataStore|WebPage|callJavaScript|Authorization" "$media" Tilecast/Features/Media; then
  echo "check-architecture: native media intake must use the generated client, temporary files only, and no web page or credential." >&2
  exit 1
fi

# Haptics are semantic requests mapped onto SwiftUI's SensoryFeedback.
# There is no custom vibration pattern and no page-specific effect.
if grep -rnE "CHHapticEngine|CHHapticPattern|CoreHaptics|UIImpactFeedbackGenerator|UINotificationFeedbackGenerator|UISelectionFeedbackGenerator|AudioServicesPlaySystemSound" "${sources[@]}"; then
  echo "check-architecture: haptics must use SwiftUI SensoryFeedback, never a custom pattern." >&2
  exit 1
fi

# The system share sheet is presented by one isolated adapter. SwiftUI has
# no imperative share API, so the adapter is the only UIKit use.
if grep -rnE "UIActivityViewController" "${sources[@]}" | grep -v "^Tilecast/Features/System/SystemSharePresenter.swift:"; then
  echo "check-architecture: only SystemSharePresenter may present UIActivityViewController." >&2
  exit 1
fi

# The QR scanner is one isolated UIKit adapter. VisionKit and camera
# authorization live only in Features/System/QRScanner, so no pairing,
# Studio, or bridge code can reach the camera.
if grep -rnE "DataScannerViewController|AVCaptureDevice|AVAuthorizationStatus|NSCameraUsageDescription" "${sources[@]}" Tilecast/Info.plist Tilecast/Resources/InfoPlist.xcstrings | grep -v "^Tilecast/Features/System/QRScanner/" | grep -v "^Tilecast/Info.plist:" | grep -v "^Tilecast/Resources/InfoPlist.xcstrings:"; then
  echo "check-architecture: camera scanning belongs to Features/System/QRScanner." >&2
  exit 1
fi

# Tilecast installations live on unrelated domains, so the app claims no
# universal links. A deep link is the app's own URL scheme.
if grep -rnE "associated-domains|applinks:|webcredentials:" Tilecast Config; then
  echo "check-architecture: the app must not claim associated domains. Deep links use the tilecast-ios scheme." >&2
  exit 1
fi

# One ATS exception only; never arbitrary loads.
if grep -rnE "NSAllowsArbitraryLoads|NSExceptionAllowsInsecureHTTPLoads|NSExceptionDomains" Tilecast; then
  echo "check-architecture: only NSAllowsLocalNetworking is permitted. See docs/ios-app.md." >&2
  exit 1
fi

# Certificate validation is never bypassed.
if grep -rnE "\.useCredential|URLCredential\(trust|SecTrustSetExceptions|serverTrust.*performDefaultHandling" "${sources[@]}"; then
  echo "check-architecture: TLS trust must use default system evaluation." >&2
  exit 1
fi
echo "Architecture boundaries hold."
