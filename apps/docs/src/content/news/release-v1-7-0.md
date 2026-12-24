---
title: "Tilecast 1.7.0"
description: "Make Layouts that respond to touch, start from templates, add eight new Widgets and three new plugins, and run Tilecast Player in a web browser."
publishedAt: 2026-12-24T00:00:00Z
category: release
version: "1.7.0"
edition: "Tilecast 1.7"
topics: ["releases", "layouts", "widgets", "plugins", "players"]
cover:
  image: "../../assets/news/release-v1-7-0.webp"
  alt: "Abstract artwork: three large slanted tiles in pale blue, cobalt and coral step to the right, darkening where each one overlaps the next."
---

Tilecast 1.7 adds touch Layouts, a template library, eight Widgets and three plugins. Browser Player is now a full Player, and Marketplace extensions play on Android, Edge, Windows and Browser Player.

## Layouts

Give an item in a Layout a tap action, and visitors can open other pages, browse a menu or search a directory on a touchscreen. **Activity** > **Visitors** shows what they use. [Read about touch Layouts](/news/layouts-that-respond-to-touch/).

Start a Layout from one of 46 templates, or save your own. In the editor you can crop, rotate and animate layers, and show a value from any Data Source in text. [See what's new in the Layout editor](/news/templates-and-canvas-tools-for-layouts/).

## Widgets, plugins and Forms

- New Widgets: Calendar, Departures, Opening Hours, Directory, Celebrations, Daily Quote, Wi-Fi and Word Clock. The Widgets that show your data have a new design that fits text to the zone. [See the new Widgets](/news/eight-new-widgets/).
- New plugins: Bell Schedule, Now Serving and Planning Center. Room Sign also reads Microsoft 365 calendars. [Read about the plugins](/news/bell-schedule-now-serving-and-planning-center/).
- Forms has templates, poll results, roles for each person and a faster way to review responses. [See what changed in Forms](/news/polls-and-templates-in-forms/).
- Plugins and installed packages publish their data as feeds. Select **Create Widget** on a plugin's page to show a feed in your own design. [Read about plugin feeds](/news/plugins-that-publish-data/).

## Browser Player and Marketplace extensions

Add a Browser Player from **Add screen** > **Web browser** and open its launch link in Chrome or Microsoft Edge. It plays Websites and YouTube, joins Display Groups and Span video walls, and follows up to 24 hours of prepared schedule changes during an outage. With the optional Browser Companion, Studio shows previews and Watch live of the player tab. [Read what Browser Player can do](/news/browser-player-for-every-screen/).

Marketplace Widgets and external Plugin surfaces now play on every Player in a sandboxed, verified frame. Review a package's network hosts and permissions before you install it. Fleet Monitor, the first Marketplace package, shows your screens on one wallboard. [Read about extensions on every Player](/news/marketplace-extensions-on-every-player/).

## Setup and Studio

- Guided setup on a new installation takes you from the network to a chosen screen that reports playback of its first content.
- On Tilecast Managed, **Automatic Cloudflare setup** creates the tunnel, its route and the DNS record with a temporary Cloudflare API token.
- The Media library, Playlists and Activity pages have a new design, and Studio's list pages now work the same way. Every Studio page has a better layout on phones.
- **Search Tilecast** finds screens, media, playlists, Layouts and schedules by name. The top bar stays in view as you scroll, and you can make the sidebar compact or hide it.
- The Data Source editor shows your data beside its settings, and a **Manual Table** accepts rows pasted from a spreadsheet.
- A screen's page shows its active Quick Present session, and you can end it there.
- Studio pages have their own browser tab titles, and the favicon works on light and dark tab bars.
- **Player updates** can connect to GitHub through Tilecast Updates for a higher API rate limit.
- Fixes for typed image durations in Playlists, bulk media deletes and schedule previews.

The iPhone and iPad app updates separately through the App Store. Its next version works with [Apple Watch](/studio/apple-watch/), finds servers on your local network and accepts photos and videos shared from other apps.

## Players

Android Players stream Watch live as H.264 when the device has an encoder that passes Tilecast's checks, at up to 1280 × 720 with a hardware encoder, and use MJPEG otherwise. A Player now skips a schedule it can't read instead of failing to resolve the others, and accepts configuration from a Server restored from backup.

On Edge, a Website that repeatedly crashes the renderer no longer keeps reloading the screen. Edge waits longer between attempts and changes how it transfers Website frames when the crashes continue. On Edge Players migrated from an early 0.2 preview, the update stops the desktop display manager from taking the display back from Tilecast.

## Security and reliability

- Finish a password sign-in with a passkey as the second factor. Adding a sign-in factor asks for your password.
- Second-factor checks hold under concurrent requests, and rate limits count each client behind a trusted proxy separately.
- Screen access applies to previews, incidents, proof of play and reports. An account can't manage another account with wider screen or content access.
- Enrollment tokens expire with the pairing window, and a revoked credential is checked again after the Player's connection registers.
- Backups keep the database and media snapshots consistent, and uploads no longer stall the Server.
- Cleaning up old Activity records no longer slows down Players and Studio on a large installation.
- A locked-out Owner can set a new password on the server host with `tilecast-server user set-password`.

## Updating to 1.7

Back up your installation before updating Tilecast Server. Tilecast 1.7 Player updates are signed with the ML-DSA-65 key that Tilecast 1.6 installed on your Players. Update any Player older than 1.6 to 1.6 first, then to 1.7. Start with a few screens and check that they resume playback.

Check these after the update:

- Published Layouts can look different on an updated Player, because text now follows its vertical alignment, border and corner radius. [See what changes](/news/templates-and-canvas-tools-for-layouts/#update-your-screens-first).
- Bar and area charts start at zero unless you set a minimum.
- A Forms response shows on screens only between its **Display from** and **Expires at** dates.

[Release notes and downloads](https://github.com/gbyo/tilecast/releases/tag/v1.7.0) · [Update Tilecast Server](/administration/server-updates/) · [Update Tilecast Player](/administration/player-updates/) · [Detailed changelog](/changelog/1.7.0/)
