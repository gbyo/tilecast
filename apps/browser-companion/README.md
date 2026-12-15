# Tilecast Browser Companion

An optional MV3 Chromium extension that contributes Player
capabilities to the Browser Player. Today it lets the player tab send
Studio previews of itself. It is a Companion, not a plugin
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

To send previews, select **Turn on capture** in the popup while the
player tab is in front. Chrome allows tab capture only after a person
invokes the extension, so Studio cannot turn it on. Capture stops when
the page reloads or navigates, the tab closes, the browser restarts,
or you select **Turn off capture** or **Disconnect**.

Disconnecting from the popup removes the origin grant, unregisters
the bridge, and drops the connection. The Browser Player stays fully
usable without a Companion.

## Permissions

| Permission               | Why                                                                                                                                    |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                | Keeps the granted Tilecast addresses and live connections. Capture grants are in session storage, which the browser clears on restart. |
| `scripting`              | Registers the bridge content script on granted addresses under `/player/*` only.                                                       |
| `activeTab`              | Reads the address of the tab in front when you open the popup, so it can offer that address.                                           |
| `tabCapture`             | Captures the player tab, and only that tab, after you select **Turn on capture**.                                                      |
| Optional host permission | Requested for one Tilecast address at a time when you select **Connect this player**.                                                  |

The extension does not request `<all_urls>`, `desktopCapture`,
`nativeMessaging`, or `externally_connectable`.

## Privacy

The extension collects no data and sends nothing to its developers or
to any service. It stores only the Tilecast addresses you connect and
the state of each connection, in the browser.

With capture on, the player page captures its own tab. It encodes a
still image at most 960 × 540 pixels and sends it to your own Tilecast
Server, through the player's existing session, when the Server asks for
one: while a Studio user has the Screen's preview open, or for scheduled
snapshots when snapshot history is on. Stills go nowhere else. The player
sends no image while it shows setup, a pairing code, safe mode, or the
identify overlay. While someone in Studio has Watch Live open, the player also streams
the tab to your Tilecast Server over the player's own connection, at up
to 1280 × 720. The Server relays the stream to that viewer and does not
store it. Image frames never pass through the extension.

## Layout

- `manifest.json`: MV3 manifest. Storage, scripting, activeTab, and
  tabCapture permissions; optional host permission for http/https; no
  static content scripts; no Native Messaging.
- `src/background.ts`: the ephemeral service worker. Origin and
  connection configuration persist in extension storage; listeners
  register synchronously; state rebuilds from storage on every wake.
  The worker revalidates everything the bridge relays.
- `src/content.ts`: the isolated bridge, registered only on a granted
  origin under `/player/*` and only in the top frame. It relays
  validated messages and holds no privilege of its own.
- `src/popup.ts` + `popup.html`: the per-origin grant flow and the
  capture control.
- `src/providers.ts`: the provider table.
- `src/capture.ts`: the tab capture provider and its grant records.
- `src/hello.ts`: repeats the bridge hello until the page answers.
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
