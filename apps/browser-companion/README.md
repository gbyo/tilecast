# Tilecast Browser Companion

An optional MV3 Chromium extension that contributes Player
capabilities to the Browser Player. It is a Companion, not a plugin
host: it never executes Marketplace packages, and it holds no generic
`chrome.*`, tabs, fetch, or script capability.

## Setup

1. Open the Browser Player at its `/player/*` page.
2. Invoke the extension. The popup offers to connect exactly the
   visible player origin.
3. Approve Chrome's permission prompt for that origin. The grant
   persists for that origin only — never for every site.
4. Reload the player page. The bridge handshakes and the Companion's
   providers appear in the capability report.

Disconnecting from the popup removes the origin grant, unregisters
the bridge, and drops the connection. The Browser Player stays fully
usable without a Companion.

## Layout

- `manifest.json`: MV3 manifest. Storage, scripting, and activeTab
  permissions; optional host permission for http/https; no static
  content scripts; no Native Messaging.
- `src/background.ts`: the ephemeral service worker. Origin and
  connection configuration persist in extension storage; listeners
  register synchronously; state rebuilds from storage on every wake.
  The worker revalidates everything the bridge relays.
- `src/content.ts`: the isolated bridge, registered only on a granted
  origin under `/player/*` and only in the top frame. It relays
  validated messages and holds no privilege of its own.
- `src/popup.ts` + `popup.html`: the per-origin grant flow.
- `src/providers.ts`: the provider table. Empty in this foundation:
  package-invokable capabilities are intentionally absent; screenshot readiness
  is reported separately and only the preview path requests its data.
- `packages/companion-protocol`: the versioned, bounded, data-only
  page protocol both sides validate.

## Protocol

Page and bridge speak `tilecast-companion` messages over
`window.postMessage` on the page's own origin: hello, handshake,
describe/described, invoke/result, bye. The worker answers describe
from its provider table and invokes only described capabilities. Every
field is bounded; anything unexpected is dropped silently.

## Future shape

If a future capability needs native functionality, the path is
Browser Player → Companion provider → extension service worker →
Native Messaging adapter → Tilecast Companion daemon. Native
functionality still surfaces as ordinary versioned Tilecast Player
capabilities; packages never receive raw Native Messaging access. No
Native Messaging permission or daemon ships in this foundation.

## Build and test

```sh
npm run build --workspace @tilecast/browser-companion
npm run test --workspace @tilecast/browser-companion
```

Load `apps/browser-companion/dist/` as an unpacked extension.

### Screenshot capture

The user connects a Player origin, reloads the Player, and explicitly enables
screenshots in the extension popup. Chrome's optional `tabCapture` and
`offscreen` permissions are used only for the authorized Player tab. The local
video-only source stays open to allow subsequent snapshots; no audio or live
video is sent. Navigation, tab closure/replacement, or permission revocation
closes the source. Re-enable after a reload or browser restart.

The Browser Host checks the existing Server preview lease and presentation
state before requesting a JPEG and again before uploading it. The extension
never receives Player credentials. Screenshot readiness is a report-only
`capture.screenshot@1` capability, not a package-invokable operation. No Watch
Live, recording, or generic capture RPC ships.

### Real-browser qualification (not a unit-test substitute)

Build the production extension and use a fresh Chrome/Edge profile on a real
HTTPS Tilecast Server. Load `dist/` unpacked through the browser's extension
manager. Pair a Browser Player and assign a distinctive moving test pattern.

1. Connect the origin, reload the Player, and verify it remains usable before
   enabling screenshots. Studio must not offer Watch Live.
2. Invoke the extension from the Player tab and enable screenshots. Confirm
   Chrome's capture indicator and the versioned screenshot capability in Studio.
3. Request a screenshot from Studio; verify the actual pattern, orientation,
   dimensions, capture time, screen identity and optional snapshot history.
4. Repeat with portrait output and changing content; verify separate fresh JPEGs
   and no audio or live video uploads. Test protected, resting, unpaired and
   empty presentations; none may yield protected pixels.
5. Switch tabs, navigate/reload, replace the binding, revoke permissions, close
   the tab, disable the extension, and restart the browser. Verify stale capture
   grants cannot produce a new frame, readiness is withdrawn, and re-enablement
   is local. Repeat with multiple Player tabs on the same origin and a different
   origin. Never capture the second tab as a substitute for the first.
6. Let the extension service worker suspend while the offscreen context remains
   alive, then request another screenshot. Verify the grant and exact document
   are rechecked on wake. Stop the offscreen context and verify fail-closed
   behavior. Repeat in both Chrome and Edge; record versions and evidence.

A browser automation test that merely opens `popup.html` as a tab does not grant
Chrome's real extension-action authorization and is not a positive capture
qualification. Do not publish the extension until the native popup and actual
Server-to-Studio screenshot flow have passed these checks.
