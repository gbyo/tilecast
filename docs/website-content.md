# Website content

Website assets are configuration records. They are not uploaded or downloadable media.

Website content may play fullscreen as a timed playlist item or appear inside a Layout zone. Its playback follows assignment, group, schedule, and precedence rules. The shared Player Runtime owns presentation; each platform's remote-web host enforces its security boundary. Browser Player supports Website content with the limits in [Browser Player](#browser-player).

Website pages do not operate offline. Downloaded images and videos continue to play when a website is not available.

## URL and navigation policy

HTTPS is required by default. `TILECAST_WEBSITE_ALLOW_PRIVATE_HTTP=true` permits HTTP for these destinations:

- Literal private addresses
- Loopback addresses
- Link-local addresses
- `localhost`
- `.local` hosts

Tilecast does not change the configured URL scheme. Tilecast rejects credentials, invalid hosts, non-HTTP schemes, and nonstandard ports.

The original host is always permitted for top-level navigation. Additional entries must be exact hosts.

Tilecast does not support wildcards. Tilecast blocks invalid redirects and top-level navigation.

A target is invalid if it changes the scheme or uses an unapproved host. Credentials and nonstandard ports are also invalid.

This control does not intercept all requests. An approved page can load third-party resources through normal Android WebView behavior.

## WebView security and data

Tilecast Player disables these WebView functions:

- File and content access
- File URL privileges
- Mixed content
- Geolocation
- Popups and downloads
- File selectors
- External schemes
- Permission grants
- Native JavaScript bridges
- Certificate bypasses
- Release WebView debugging

Tilecast enables Safe Browsing when the installed WebView supports it. A TLS error always stops the load.

JavaScript and DOM storage settings apply to each asset. Cookies can be disabled, first-party, or first-party and third-party.

## Website data on each Player

Each Player keeps remote website data separate from the trusted presentation. The cookie policy means the same on each Player:

- `disabled`: the surface keeps no persistent data. The Player discards the data when the surface closes.
- `first_party`: the Player deletes cookies outside the approved hosts when the surface closes.
- `first_and_third_party`: the Player uses the normal engine rules. Data can persist.
- `domStorageEnabled: false`: DOM storage does not survive the surface. The Player clears it when the surface closes.

Android WebView shares cookies and DOM storage in the Tilecast Player application. Tilecast does not supply separate browser profiles for each asset.

The Edge Player shows remote pages in an isolated renderer process. See `tilecast-edge-remote-web-threat-review.md` for the isolation design.

Browser Player data rules are in [Browser Player](#browser-player).

The Windows Player shows remote pages in child views of a separate WebView2 environment. The remote environment never registers the `tilecast` or `tcmedia` schemes. Surfaces with `disabled` cookies use a private profile for each surface. Surfaces without DOM storage use a separate profile for each surface. Other surfaces share one profile for each policy.

The macOS Player shows remote pages in separate `WKWebView`s above the trusted Runtime view. These views have no `tilecast` or `tcmedia` handler and no script bridge. Surfaces with `disabled` cookies, and surfaces without DOM storage, use a private non-persistent store for each surface. Other surfaces use one of three persistent stores that Tilecast owns: one for `first_party`, one for `first_and_third_party`, and one for YouTube. A page cannot open windows, show JavaScript dialogs, select files, or use the camera or microphone, and a download is cancelled. A clear-data command removes the data of all three persistent stores and of every live private store.

WebView2 has no file-chooser event. The Windows Player cannot cancel a file dialog from a remote page. Do not assign pages with file inputs to Windows screens.

Do not use cookies as credential storage. Tilecast does not support website authentication or administrator-supplied cookies.

Tilecast also does not support OAuth imports, session imports, or JavaScript interfaces.

Owners and Administrators can send a clear-data command from the screen details. The command expires after ten minutes.

The command removes cookies, HTTP cache, DOM storage, history, and temporary WebView state. A complete player reset also removes website data.

## Browser Player

Browser Player shows each Website surface in a single-use container document at `/player/remote-web/<token>` on the Player origin. The Player page registers the container plan with its service worker. The worker serves the container one time and then refuses the path. The Server never serves this path. A Widget or Plugin frame that opens this path gets `404`.

The container response policy sets `frame-src` to the exact approved hosts with the configured scheme. The browser then refuses every navigation and redirect of the page to another host. The browser does not send the refused request. The container reports the refusal as `blocked_navigation`.

The page frame has these limits:

- The frame is sandboxed. The sandbox never contains `allow-popups`, `allow-modals`, `allow-downloads`, or a top-navigation token.
- `allow-scripts` is set only when JavaScript is enabled.
- `allow-same-origin` is set only when DOM storage is enabled. Without it, the page has an opaque origin and no cookies or storage.
- The frame has an empty permissions policy and sends no `Referer`.
- The page cannot read the container or the Player page.

The browser cannot enforce all native settings. Browser Player refuses these configurations. It does not show them with weaker rules:

| Configuration                                                                  | Failure code              |
| ------------------------------------------------------------------------------ | ------------------------- |
| A custom user agent                                                            | `unsupported_user_agent`  |
| A scroll position other than zero                                              | `unsupported_scroll`      |
| `disabled` or `first_party` cookies in a browser without credentialless frames | `unsupported_data_policy` |

Cookie policies on Browser Player:

- `disabled` and `first_party`: the page frame is credentialless. The page starts with no browser data. Its data does not go into the browser profile. The browser discards the data when the Player page closes. This is stricter than `first_party` on native Players.
- `first_and_third_party`: the browser uses its normal rules. Data persists in the browser profile, partitioned by the Player origin.

Browser Player does not run the clear-data command. Clear browser data from the browser settings.

Zoom is a CSS scale of the page frame.

A page that refuses framing with `X-Frame-Options` or `frame-ancestors` cannot be detected. The browser shows its own error document and fires a normal load event. Browser Player therefore reports every page load as unverifiable: the page was attempted, but nothing proves it rendered. Studio marks those plays **Unverified**, apart from failures. Test each page in the browser before assignment.

YouTube plays in the same container type. The container embeds `www.youtube-nocookie.com` with the IFrame Player API (`enablejsapi=1`) and the Player origin. The container sends the API messages itself. No YouTube script runs at the Player origin. The embed gets `autoplay` and `encrypted-media`, and sends the Player origin as its `Referer`. YouTube controls, attribution, and advertisements stay as YouTube shows them. When the browser blocks audible autoplay, the video continues muted.

Browser Player supports four remote web surfaces at the same time.

## Reliability and offline behavior

Each Website playlist item requires an explicit duration; Layout zones follow their Layout's duration and lifecycle. Tilecast reports a category for each load failure.

Every Player reports one of three outcomes for a page:

| Outcome      | Meaning                                                                                                                                                    | Who reports it                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Verified     | The host saw the main frame's navigation succeed: no network, TLS or HTTP error, and nothing refused. Runtime evidence `website-loaded`.                   | Edge, Windows and Android, from the engine's own navigation result. YouTube on every Player, from the player's own ready event. |
| Unverifiable | The frame loaded, but the host cannot tell a rendered page from an error page or a refused frame. Runtime evidence `website-unverifiable`. Never progress. | Browser Player pages.                                                                                                           |
| Failed       | A known failure, with its category.                                                                                                                        | Every Player.                                                                                                                   |

A frame load event alone never counts as verified presentation or as meaningful progress. The remote web contract carries the distinction on the `loaded` event as `presentation: "unverifiable"`; a host that omits it asserts that it verified the navigation. In Activity, a content session that only ever saw unverifiable loads ends with `presentationEvidence: "unverifiable"`, and proof-of-play records expose it as `presentationEvidence`.

Failure categories include DNS, connection, TLS, HTTP, redirect, timeout, and renderer errors. Reports do not contain raw URLs or page content.

Configure one of these failure responses:

- Keep the previous page.
- Show the Tilecast placeholder.
- Show a verified fallback image.
- Skip the item.

A failure cannot remove the playlist time limit.

Fallback images must have the ready state. Manifest v3 contains their playback variants.

The player downloads fallback images before activation. Normal cache rules protect them.

Tilecast does not use the WebView HTTP cache as offline content.

Fire TV devices can have older WebView versions than Google TV devices. Tilecast uses platform APIs that are available from API 23.

Tilecast shows a safe placeholder or fallback image when a WebView function is not available.

Test each target combination of Fire OS and WebView on a physical device.
