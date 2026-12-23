# Browser Companion architecture

The Tilecast Browser Companion (`apps/browser-companion`) is an
optional MV3 Chromium extension that contributes Player capabilities
to the Browser Player. It is not a plugin host: it never executes
Marketplace packages, and it holds no generic `chrome.*`, tabs,
fetch, or script capability.

## Trust boundaries

Three principals meet here, and only two trust each other partially.
The Browser Player page trusts the extension only after the user
grants its origin, and only for versioned capability messages. The
content bridge is an untrusted relay: the service worker revalidates
everything it forwards. The service worker trusts the bridge for
nothing except transport. Packages never touch this path directly:
they invoke versioned Player capabilities through the server, which
verifies the reported capability before queueing anything.

## Grant flow

The connection needs an explicit per-origin grant. The user opens the
Browser Player, invokes the extension action, and approves Chrome's
permission prompt for exactly that Tilecast origin. The request names
one origin pattern (`https://signage.example.org/*`): no wildcard
grant, no access to every site. On approval the worker persists the
origin in extension storage and registers the isolated content bridge
for `/player/*` on the granted origins only. One registration covers
all granted origins, and each connect or disconnect rewrites it from
the full list, so a change to one origin keeps the bridge on the
others. The registration applies only to documents that load after
it. The popup therefore also runs the bridge once in the open player
tab with `chrome.scripting.executeScript`. The page answers the first
hello it gets while it has no connection, so it handshakes without a
reload. If the page does not answer in 6 seconds, the popup offers to
reload the tab.

The extension never uses `externally_connectable` for arbitrary
self-hosted servers and adds no Native Messaging permission or
daemon. Disconnecting from the popup removes the origin grant,
removes that origin from the bridge registration, and drops the
connection. The Browser Player stays fully usable without a Companion,
and removing one never breaks playback.

A revoked grant or a disabled extension sends no bye. The Browser
Player therefore sends a describe request on each heartbeat. If no
described answer arrives within 10 seconds, the Player drops the
Companion provider. The next heartbeat then reports an empty
capability set. The Player marks a capability set as reported only
after the server accepts the heartbeat, so a failed report goes out
again.

## Protocol

Page and bridge speak `tilecast-companion` messages over
`window.postMessage` on the page's own origin
(`packages/companion-protocol`): hello, handshake, describe/described,
invoke/result, bye. Protocol version is 1. Both sides validate the
top-level frame, the same-origin sender, the player path, the
protocol version, the connection identity, the message shape, and the
payload bounds: 32 KiB per message, 4 KiB per invoke input, 128
characters per identifier. Anything unexpected is dropped silently.

A result can carry `data`: at most 8 string entries, each key 1 to 32
letters or digits that starts with a lowercase letter, each value at
most 512 characters.

The content script runs isolated, top-frame only, on a granted origin
under `/player/*`. It runs at `document_start`, before the Player page
listens, so it sends hello every 250 ms until the page answers, for at
most 20 seconds. The page answers only the first hello of a connection.
The content script relays validated page messages to the service
worker over `chrome.runtime` messaging and posts validated answers
back. The worker can also push a `described` message when its
capability set changes. The content script accepts a push only from
its own extension, not from a tab, and only for its current
connection. It touches no tabs, no fetch, and no script execution.

The service worker answers describe from its provider table and
invokes only described capabilities. It validates the granted origin,
the `/player/*` sender path, the live connection, the tab binding,
the operation membership, and the payload bounds before any provider
runs. Provider answers are bounded and typed; a failure becomes a
typed result, never a raw exception.

The service worker is ephemeral by design. Origin and connection
configuration persist in extension storage, listeners register
synchronously at module load, and state rebuilds from storage on
every wake. Nothing depends on a global variable surviving.

## Providers

Providers describe versioned Player capabilities and invoke typed
operations. They never see extension APIs. The worker gives each call
the connection, the tab, and the origin. The Companion ships one
provider, tab capture.

## Tab capture

The tab capture provider lets the Browser Player capture its own tab
for Studio previews and snapshots. The extension requests the
`tabCapture` permission. It does not request `<all_urls>`,
`desktopCapture`, or Native Messaging.

Capture is always on while a player tab is connected. Only
"Disconnect" turns it off.

Chrome gives a tab stream ID only after the user invokes the extension
on that tab. Opening the popup is that invocation. Chrome keeps it
through a same-origin navigation, which includes a reload. Chrome
removes it when the tab goes to another origin, when the tab closes,
and when the browser restarts.

The worker requests a stream ID for the tab, with the same tab as the
consumer, at these times:

- When a page completes the handshake. A new connection gets a new
  grant, so capture continues after a reload.
- When the page ends a capture with `expired`, `track_ended`, or
  `capture_failed`, or claims a grant after it expired. Each connection
  gets a maximum of 3 grants in this way.

If Chrome refuses, capture stays off. When the popup opens on a
connected tab with capture off, the popup requests the stream ID and
gives it to the worker. Ends that the page or the Server decides
(`binding_replaced`, `session_ended`) get no new grant until the popup
opens. A remote command cannot start capture in a tab where the user
did not invoke the extension.

The worker keeps one grant for each tab, in session storage, bound to
the live connection of that tab. It then pushes a `described` message
with `capture.tab` version 1 (provider `tab_capture`) to that
connection only. The page invokes `capture.tab`:

| Action   | Result                                                                                                                                                                |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claim`  | The stream ID in `data.streamId`, one time only. A second claim gets `capture_grant_used`. A claim more than 10 seconds after the grant gets `capture_grant_expired`. |
| `active` | The worker records that capture runs.                                                                                                                                 |
| `ended`  | The worker removes the grant and records the reason.                                                                                                                  |

With no grant the result is `capture_not_granted`. The page opens the
stream with `getUserMedia` and the tab media source. The stream shows
only the presented pixels of that tab, including cross-origin frames.
Frames never go through the Companion protocol. The page encodes stills
and uploads them through its own Browser session
([Browser Player capture](browser-player.md#capture)).

The worker withdraws `capture.tab` and removes the grant when:

- the user disconnects the origin;
- a document starts to load in the tab, which includes a reload and a
  navigation. Chrome can keep a tab capture across a navigation, and a page
  that is not the Player never makes a new connection. The popup reports
  `page_changed`;
- the page reloads or navigates, because the new connection replaces the old one;
- the page ends the capture because its binding changed (`binding_replaced`)
  or the Server ended its session (`session_ended`);
- the page says goodbye or ends the capture;
- the tab closes;
- the browser restarts, because session storage does not persist.

A withdrawn capability makes the page stop its tracks at once. The
worker can then grant a new stream as the list above shows. When a
capture does not start, the popup shows the reason. The worker keeps at most 32 ended records.
The capability does not go into the heartbeat capability report: the
Browser Player uses it for its own previews.

If native functionality ever needs a daemon, the path stays ordinary:
Browser Player to Companion provider to extension service worker to
Native Messaging adapter to Tilecast Companion daemon. Native
functionality still surfaces as versioned Tilecast Player
capabilities, and packages never receive raw Native Messaging access.
The Offscreen API is not part of the capability ABI; it may serve as
an internal provider detail if a future capability genuinely needs
DOM, media, WebRTC, or geolocation work.

## Distribution

The Companion is distributed through the Chrome Web Store. Microsoft
Edge can install it from that store. The Companion is not part of a
coordinated Tilecast release, and `release.yml` does not build it.

`npm run package --workspace @tilecast/browser-companion` builds the
extension and writes an archive with `manifest.json` at its root. The
Chrome Web Store refuses an upload that does not have a higher
`version` than the published one. A test fails when the manifest
changes its permissions, names an icon that is missing, or exceeds the
store limits for the name and the description. If you change a
permission, also change the justifications in
`apps/browser-companion/store/listing.md`, the README, and the privacy
page of the public docs.
