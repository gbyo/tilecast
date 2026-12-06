---
title: "Introducing Plugin Manifest API 3"
description: "Shared settings, connections, feeds, and permissions for Tilecast plugins, and a new starting point for independent extensions."
publishedAt: 2026-12-06T00:00:00Z
category: announcement
edition: "Tilecast 1.6"
topics: ["plugins", "extensions"]
cover:
  image: "../../assets/news/plugin-api-v3.webp"
  alt: "Abstract artwork: a coral tile set into the seam between four blue tiles, darkening where they overlap."
---

When we [introduced Plugin API v2](/news/plugin-api-v2/), we separated a plugin's Server, Studio, and Player contributions. A plugin could ask for the specific services it needed rather than being built around a particular type of content on screen. Plugin Manifest API 3 builds on that work.

Many plugins need the same things: a settings page, a way to connect to another system, somewhere to keep credentials, a way to refresh a Data Source when a service changes. Rather than having each plugin implement those things itself, Tilecast now owns more of that infrastructure. Plugins describe what they need, while Tilecast handles the common parts.

## For people using plugins

Settings and connection pages follow a consistent pattern. Before installing a plugin that accesses another system, you can see where it needs to connect, the permissions it requests, and the Data Sources it publishes. Credentials stay on the Server. Tilecast can renew OAuth access, enforce the network permissions, and tell you when a connection needs attention.

Two new plugins show what this looks like in practice:

- [Room Sign](/operations/plugins/room-sign/) reads Google Calendar and shows whether a meeting room is available, the current meeting, and what comes next. You can hide meeting titles on public displays.
- [Square Menu Board](/operations/plugins/menu-board/) reads your Square item library to create a menu with prices, pictures, and availability. You can choose a Square location and change how the menu looks without editing the catalog.

Both use read-only access and create Data Sources for playlists or Layouts. You'll need to configure your own provider application for each. Both have sample data so you can try the presentation first.

Countdown Bar, Emergency Alerts, and Forms have moved onto Manifest API 3 as well. Tilecast's upgrade migrations preserve existing plugin data. Automated tests cover compatibility with older Players; physical-device testing continues.

## For plugin developers

The manifest can declare organization settings, per-instance configuration, connections, and plugin-specific capabilities that an operator can grant through Tilecast roles. The host generates the common Studio pages and API routes. A plugin can have several instance kinds, or none at all.

Server-side services cover bounded network requests, encrypted secret handling, OAuth connections, durable timers and state, feed publishing, shared reads, events, inbound webhooks, and providers for notifications and other host features. The shared delivery engine manages retries so each plugin doesn't need its own queue. A plugin can still provide its own Studio interface and Player behavior where it needs them.

Use the Apache-2.0 SDK and run `npm run plugins:new` in a Tilecast checkout to start a new bundled plugin. Manifest API 3 is now the default for that command; Plugin API v2 remains supported for contributions that don't need the new hosted configuration. New API v1 manifests are no longer accepted.

## Independent extensions

Tilecast 1.6 also improves the way you can develop a package outside the main repository. The package template includes a guest SDK, a packing tool, an install-and-remove integration test, and a release workflow that publishes an OCI artifact with build provenance. Manifest version 5 brings organization settings and HTTPS connections into installed packages. A package can name a credential in a request without ever receiving its value.

An independent package can maintain a playlist and let operators assign it to a screen or Display Group in Studio. Tilecast owns the playlist's assignment and playback rules; the package owns the contents. Installed packages still run inside the Wasm service boundary rather than as unrestricted Server plugins.

Independent developers can now begin building packages for the Marketplace, which is awaiting its first published listings. External Player plugin surfaces are awaiting qualification on Windows and Android and aren't supported in Browser Player. Kiosks, public link management, and additional Player services are not part of this release.

[Build a bundled plugin](/developers/plugins/) · [Build an external package](/developers/external-packages/) · [Manage plugins](/operations/plugins/)
