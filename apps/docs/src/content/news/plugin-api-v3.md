---
title: "Introducing Plugin Manifest API 3"
description: "Room Sign and Square Menu Board use shared plugin settings, connections, and permissions."
publishedAt: 2026-12-06T00:00:00Z
category: announcement
edition: "Tilecast 1.6"
topics: ["plugins", "extensions"]
cover:
  image: "../../assets/news/plugin-api-v3.webp"
  alt: "Abstract artwork: a coral tile set into the seam between four blue tiles, darkening where they overlap."
---

Put [Room Sign](/operations/plugins/room-sign/) outside a meeting room and it can show whether the room is free, what's on the calendar now, and when the next meeting starts. You can hide meeting titles on public displays. [Square Menu Board](/operations/plugins/menu-board/) uses your Square catalog to show prices, pictures, and availability for the location you choose.

Both ship with Tilecast 1.6. Each uses a read-only connection you configure. You can try either plugin with sample data first.

These plugins use Plugin Manifest API 3. Tilecast handles shared tasks such as showing settings in Studio, keeping credentials on your Server, and renewing access. Before installing a plugin, you can see which services it connects to and what permissions it needs.

Countdown Bar, Emergency Alerts, and Forms also use API 3. Upgrading keeps their existing data.

## Build a plugin

A plugin can declare its settings and connections in its manifest. Tilecast creates the Studio pages and API routes. For example, a Google Calendar plugin can use Tilecast to handle sign-in, renew access, and retry scheduled work.

Run `npm run plugins:new` in a Tilecast checkout to start a bundled plugin with the Apache-2.0 SDK. The command defaults to API 3. [Plugin API 2](/news/plugin-api-v2/) is still supported for plugins that can work without API 3 settings and connections. New plugins need API 2 or 3.

## Build an independent extension

The starter template can publish a package to a container registry. Packages can declare settings and HTTPS connections, or keep a playlist up to date while you assign it to a screen or Display Group in Studio. Packages run in a WebAssembly sandbox.

The Marketplace is awaiting its first listings. See the package guide for what each Player supports.

[Build a bundled plugin](/developers/plugins/) · [Build an external package](/developers/external-packages/) · [Manage plugins](/operations/plugins/)
