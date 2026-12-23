---
title: "Tilecast 1.7.0"
description: "Run Tilecast Player in a web browser, show Marketplace extensions on every Player, and build Widgets from plugin data."
publishedAt: 2026-12-16T00:00:00Z
draft: true
category: release
version: "1.7.0"
edition: "Tilecast 1.7"
topics: ["releases", "players", "browser", "plugins", "security"]
cover:
  image: "../../assets/news/release-v1-7-0.webp"
  alt: "Abstract artwork: three large slanted tiles in pale blue, cobalt and coral step to the right, darkening where each one overlaps the next."
---

Tilecast 1.7 makes Browser Player a full Player and enables Marketplace extensions on Android, Edge, Windows and Browser Player. Plugins now publish data that you show in your own Widgets, and Android Players stream Watch live as H.264.

## Browser Player

Add a Browser Player from **Add screen** > **Web browser** and open its launch link in Chrome or Microsoft Edge. It plays Websites and YouTube, joins Display Groups and Span video walls, and follows up to 24 hours of prepared schedule changes during an outage. With the optional Browser Companion, Studio shows previews and Watch live of the player tab. [Read what Browser Player can do](/news/browser-player-for-every-screen/).

## Extensions and plugin data

Marketplace Widgets and external Plugin surfaces now play on every Player in a sandboxed, verified frame. Review a package's network hosts and permissions before you install it. Fleet Monitor, the first Marketplace package, shows your screens on one wallboard. [Read about extensions on every Player](/news/marketplace-extensions-on-every-player/).

Room Sign, Square Menu Board and installed packages publish their data as feeds. Select **Create Widget** on a plugin's page to show a feed in your own design. [Read about plugin feeds](/news/plugins-that-publish-data/).

## Setup and Studio

- Guided setup on a new installation takes you from the network to a chosen screen that reports playback of its first content.
- On Tilecast Managed, **Automatic Cloudflare setup** creates the tunnel, its route and the DNS record with a temporary Cloudflare API token.
- Studio pages have their own browser tab titles, and the favicon works on light and dark tab bars.
- The Widget Explorer shows each Widget as a real render and links to more Widgets in the Plugin Store.
- **Player updates** can connect to GitHub through Tilecast Updates for a higher API rate limit.
- Studio on iPhone and iPad shows confirmations, Playlist pickers and content pickers as native sheets and alerts.
- Fixes for Layout editor moves with several items selected, typed image durations in Playlists, bulk media deletes and schedule previews.

## Players

Android Players stream Watch live as H.264 when the device has an encoder that passes Tilecast's checks, at up to 1280 × 720 with a hardware encoder, and use MJPEG otherwise. A Player now skips a schedule it can't read instead of failing to resolve the others, and accepts configuration from a Server restored from backup. On Edge Players migrated from an early 0.2 preview, the update stops the desktop display manager from taking the display back from Tilecast.

## Security and reliability

- Finish a password sign-in with a passkey as the second factor. Adding a sign-in factor asks for your password.
- Second-factor checks hold under concurrent requests, and rate limits count each client behind a trusted proxy separately.
- Screen access applies to previews, incidents, proof of play and reports. An account can't manage another account with wider screen or content access.
- Enrollment tokens expire with the pairing window, and a revoked credential is checked again after the Player's connection registers.
- Backups keep the database and media snapshots consistent, and uploads no longer stall the Server.
- A locked-out Owner can set a new password on the server host with `tilecast-server user set-password`.

## Updating to 1.7

Back up your installation before updating Tilecast Server. Tilecast 1.7 Player updates are signed with the ML-DSA-65 key that Tilecast 1.6 installed on your Players. Update any Player older than 1.6 to 1.6 first, then to 1.7. Start with a few screens and check that they resume playback.

[Release notes and downloads](https://github.com/gbyo/tilecast/releases/tag/v1.7.0) · [Update Tilecast Server](/administration/server-updates/) · [Update Tilecast Player](/administration/player-updates/) · [Detailed changelog](/changelog/1.7.0/)
