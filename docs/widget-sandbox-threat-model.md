# External Widget sandbox threat model

External Widget JavaScript is untrusted third-party code. It executes
only inside the sandboxed frame: an opaque-origin `allow-scripts`
document with no credentials, no network voice, and no host handle.
This document names the threats, the controls that answer them, and
the residual risks an operator accepts.

## Assets

The frame must never reach Tilecast credentials, cookies, database
handles, filesystem paths, the Player host object, server auth tokens,
package-management APIs, other Widgets' data, or the top-level page.
The bridge carries only the Widget contract: bounded config, prepared
data documents, host-authorized media URIs, and a serializable context
snapshot. Frames report lifecycle states through bounded codes. A frame
that a visitor can use can also send three visitor messages.

## Controls

Isolation starts with the document. The response policy sandboxes the
frame to an opaque origin with `allow-scripts` only: no
`allow-same-origin`, no forms, no popups, no top navigation, no
downloads, no modals. `connect-src`, `worker-src`, `object-src`,
`base-uri`, and `form-action` are all `none`. The iframe element
repeats the sandbox flags as defense in depth. Image, media, and font
loads stay possible only through host-authorized URIs granted over
the bridge; the grant list is the real boundary because an opaque
origin cannot use `self`.

Attachment binds the frame to its placement. The parent mints a
cryptographically random per-attach hello token and appends it to the
frame URL as a fragment, outside the resource request and the cached
frame identity. The bootstrap echoes the token in `frame-hello`. The
parent accepts the hello only from the placement's own frame window,
from the opaque origin `null`, with the exact protocol version and
token, once per attach. It then transfers a fresh `MessagePort`;
every later message uses only that port plus the per-attach nonce.
Reload or navigation kills the connection permanently and never
receives a new port. Blob and srcdoc embedding exist only as negative
fixtures proving why they are unsuitable; production code cannot reach
them.

Input revisions stop stale reports. Every input carries a revision;
the frame drops element events from older revisions and echoes the
current one on every report, and the parent drops reports for a
superseded revision. A slow Widget can never settle a previous input
after an update. Message sizes stay strictly bounded on both sides.

The host keeps the visitor. The frame is `inert`, and the host takes the
focus back when a script in the frame moves it. The frame therefore gets no
pointer event and no key event, and it cannot stop the keys of a remote
control. The host sends input as `input` messages of bridge protocol 2, and
only to a placement that a visitor can use. The frame can answer with an
event name and a record ID, with its view, or with a request for the
keyboard. The parent parses each answer into a bounded shape. The frame
bytes are hostile and hold the port, so the parent expects forged messages:

- The Runtime accepts one action or keyboard request for each tap that it
  sent, for one second. A frame cannot act without a visitor.
- An action can only be one that the author of the Layout set. The frame
  cannot name a target. An unknown record opens nothing.
- No message from a frame starts a session, extends it, or changes its
  maximum time.
- The frame gets the text that a visitor enters for its own field only. The
  Runtime draws the keyboard and shows the label from the Layout.

`apps/player-web/e2e/frames/input.spec.ts` runs a hostile frame against the
production executor in Chromium. Other engines have no such run.

Verification precedes execution. Players verify the assembled frame
against the package digest and cache only verified bytes. A Player
that cannot fully isolate, verify, cache, and execute an external
Widget must not advertise external Widget runtime support, and server
compatibility projection stays authoritative. Manifest v18 keeps its
meaning: verified raw bundle retrieval that explicitly does not
execute those bytes. Only manifest v19 marks executable Widgets.

Media stays authorized. Frame media requests carry opaque
per-activation tokens from an authorized table, never digests or
paths. Tokens are single-claim: a second claim with the same token
fails. Whole documents only: range requests are refused.

## Residual risks

### Passive-resource exfiltration

`connect-src 'none'` blocks `fetch`, XHR, and WebSocket, but not passive
loads. A Widget that is allowed to load any `https:` or `http:` image,
media, or font could encode its declared configuration or prepared data
into an attacker-owned URL. The frame document's own `<meta>` policy cannot
prevent this: the untrusted bytes choose it, and it must stay broad enough
for every host's media route, which only the serving host can name.

Each Player host therefore serves frame bytes with a response policy built
from the shared contract (`packages/player-contracts/fixtures/widget-frames.json`).
Content-Security-Policies intersect, so the header narrows the meta policy:

| Host                         | Passive sources (`img-src`, `media-src`, `font-src`) | Enforcement                                     |
| ---------------------------- | ---------------------------------------------------- | ----------------------------------------------- |
| Browser Player               | `data:` and `blob:`                                  | Service-worker response header                  |
| Android                      | `data:` and `tcmedia:`                               | `TcWidgetBridge` response header                |
| Windows                      | `data:` and `tcmedia:`                               | `tcwidget` scheme response header               |
| Edge (WPE)                   | `data:` and `http://127.0.0.1:*/media/`              | `tcwidget` scheme response header               |
| Server player frame endpoint | `data:` and `tcmedia:`                               | Response header (hosts re-serve with their own) |
| Studio preview               | `data:` and `blob:`                                  | Server preview frame response header            |

Every other fetch directive stays `'none'`, including `connect-src`,
`worker-src`, `object-src`, `frame-src` (through `default-src`), `base-uri`,
and `form-action`. Unit tests pin each header to the contract, and a
fixture check rejects any passive source outside the allowed set.

Evidence by engine:

- **Chromium (Browser Player): proven by the shared corpus.**
  `apps/player-web/e2e/frames/security.spec.ts` runs the shared security
  Widget (see [Shared security corpus](#shared-security-corpus)) through the
  production service worker and the production sandbox executor, under the
  production shell policy. A reachable canary on the Player origin, outside
  `/player/`, must receive no request. The frame must report ready, which it
  does only when no in-frame vector escaped and its granted image loaded. The
  same frame bytes behind a test-only weakened header must then leak to the
  canary. Two defects found by this run are fixed:
  - A service worker never controls a sandboxed document, so a frame's own
    request for `/player/media/` reached the network and failed. The Runtime
    now reads each granted media URI in its own document and sends the bytes
    over the bridge (`externalFrameMedia: "blob"`). The frame loads them from
    an object URL of its own document. The frame policy allows only `data:`
    and `blob:` passive sources, so no network source remains.
  - CSP fetch directives do not govern navigation. A frame could navigate
    itself (location or meta refresh) to any `https:` URL, because the shell
    allowed `frame-src https: 'self'`. The shell policy now allows only
    `<host>/player/widget-frame/` in `frame-src`.
- **Chromium (Studio preview): proven by the shared corpus.**
  `apps/player-web/e2e/frames/studio-preview.spec.ts` serves the shared
  security Widget with the Server preview frame policy, inside a page under
  the Studio policy, and mounts it with the production sandbox executor and
  Studio's media reader (`apps/dashboard/src/content/previewMedia.ts`). The
  granted image is readable only with a `SameSite=Strict` session cookie, as
  on the Server. The canary is on a different origin, as an attacker's
  would be. The same evidence rules apply as for the Browser Player.
  The preview policy previously allowed `https:` and `http:` passive
  sources, so a previewed package could send its preview data to any host.
- **WPE (Edge): proven on WPE WebKit 2.54.** The headless widget scenario
  (`apps/edge/renderer-wpe/tests/e2e_headless.py`) runs the hostile Widget
  with the same passive vectors plus `sendBeacon`, aimed at a reachable
  loopback canary outside the `/media/` route, and requires that the
  canary sees no request while the granted media still loads over the
  loopback route. A control run with `http:` restored to the header leaks
  the image, `srcset`, poster, CSS, preload, font, video, and audio
  requests, so the test detects the weakness. WPE rejects custom-scheme
  loads inside opaque-origin frames, so frames receive loopback media URLs
  (`widgetMedia`), never `tcmedia:`. WebKit writes no page console messages
  for the renderer's ephemeral session, so the proof is the canary, not a
  violation log.
- **WebView2 (Windows): proven by the shared corpus.**
  `packages/player-runtime/conformance/security.mjs --engine webview2`
  imports both corpus frames through the verified content store, mints the
  production frame and media grants, and serves them through the production
  `tcwidget` handler and navigation guard. It passed 114 cases on Windows
  Server 2025 (build 26100) and Windows 11 on ARM (build 26200) with WebView2
  158.0.4370.61. The weakened controls leaked, so the run detects the weakness.
- **Android WebView: shared corpus on emulators.**
  `security.mjs --engine android` runs `ExtensionSecurityCorpusTest` through
  the production `TrustedRuntimeWebView` and the `TcWidgetBridge` response
  headers. The device reaches the canary through `adb reverse`. Extended
  validation runs it on an API 34 phone emulator and an API 34 Android TV
  emulator. WebView does not report a child frame's own `http(s)`
  navigation to the host, so `TrustedRuntimeWebView` sends
  `frame-src tcwidget:` as a response header with the Runtime document.
  Android shows Websites in a separate native view and needs no other frames.
  Android reports `widget.external-runtime@2` where its WebView
  proves the component runtime. A physical TV device run remains a hardware
  qualification step.
  The first emulator runs proved nothing: the device could not reach the
  canary. The `rustls-platform-verifier` AAR's network security config refuses
  cleartext, and it overrode the manifest's `usesCleartextTraffic`. Debug
  builds, which every device test uses, now permit loopback cleartext in
  addition to that config. The canary therefore tests the frame sandbox and
  the bridge, not the platform's refusal of cleartext. Release builds keep
  the library's config unchanged.

Remaining limits:

- **Studio preview navigation** is governed by the Studio policy
  `frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com`.
  A previewed frame can navigate itself to a Studio path or a YouTube URL.
  A Studio path gets no session cookie from the opaque frame. A YouTube URL
  can carry a few bytes to YouTube, not to a party the package controls.
- **DNS prefetch** and similar resolver hints are not governed by CSP. A
  Widget could leak a few bits through name lookups. Hosts do not block
  them.
- **Edge loopback** allows any local port under `127.0.0.1`. Only a process
  on the device itself could receive a request, but the policy does not pin
  the daemon's port.

## Shared security corpus

`packages/player-contracts/fixtures/extension-security/` is the one
definition of hostile external extension behavior for every host:

- `vectors.json` names each vector, its group, the frame kinds it applies
  to, and how a host detects it (in the frame, or at the canary).
- `probe.js` makes one attempt for each vector. `widget.js` and `plugin.js`
  wrap it as an external Widget and an external Plugin surface.
- `frames.mjs build` assembles both frames from the generated Server
  templates, so the bytes equal the frames the Server serves.
- `frames.mjs evaluate` turns one host run into evidence. A frame that did
  not run fails every case, so zero canary hits alone never passes. A run
  without a reachable canary fails. A weakened-policy control that does not
  leak fails.

Each host adapter runs the production delivery path of that host and
records the engine name and version, the commit, the frame digests, and the
result of each case. See the corpus README for the adapter list.

**Release evidence for untrusted external packages:** each host runs the
shared corpus through its own production delivery path: WPE, WebView2, Android
WebView, and the Browser Player. A host that fails a case has a containment
defect. Fix the host. Do not remove the capability.
A malicious Widget may also consume CPU/memory or render misleading content
inside its own tile. Physical DRM/KMS, Windows 10, and physical Android TV,
Google TV, and Fire TV runs remain hardware qualification steps.
