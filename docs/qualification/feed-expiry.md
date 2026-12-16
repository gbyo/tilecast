# Feed expiry qualification

`data.expiry@1` says that a Player removes the data of an installed package
feed at its expiry, also without a connection. See
[Offline expiry](../plugin-feeds.md#offline-expiry). The rule is in the shared
Player Runtime. No platform host has its own copy.

## Coverage

- Projection tests check the exact boundary, a claim that the Runtime cannot
  read, a clock that moved back, and a manual Data Source whose `staleAt`
  equals its last update.
- Surface tests check a mounted Widget, a Layout zone, a Widget that loops
  for more than the validity, and a renderer restart with the same manifest.
- The `data-expiry` conformance fixture shows values, passes the expiry, and
  checks that the values are not in the document.
- PostgreSQL tests check the capability through a direct Widget, a Layout, and
  a nested Playlist, a Display Group with old and new Players, and a manifest
  without the records.

## Hosts

| Host                          | Evidence                                                |
| ----------------------------- | ------------------------------------------------------- |
| Electron and Chromium         | `data-expiry` completed locally on 2026-12-07           |
| Edge (WPE WebKit)             | `data-expiry` in the WPE Runtime conformance CI job     |
| Windows (WebView2)            | `data-expiry` in the WebView2 conformance CI job        |
| Android (WebView)             | `data-expiry` in the Android runtime conformance CI job |
| Browser Player                | The same Runtime, not run on each browser               |
| macOS (WKWebView)             | Not run. This Player is not released                    |
| Retired Electron Linux Player | Does not report the capability                          |

Run `data-expiry` on each release host before hardware qualification.
