---
title: "Retiring the Legacy Linux Player"
description: "Tilecast Edge replaces the Electron-based Linux Player in Tilecast 1.6."
publishedAt: 2026-12-04T04:08:00Z
category: announcement
edition: "Tilecast 1.6"
topics: ["players", "linux"]
cover:
  image: "../../assets/news/retiring-legacy-linux.webp"
  alt: "Abstract artwork: a solid coral tile followed by copies that thin into fine lines as they move away."
---

Starting with Tilecast 1.6, we're retiring the original Linux Player. The Electron-based AppImage was how Tilecast first ran on the computers we repurposed for school signage. Tilecast Edge now replaces it as our Linux Player.

Edge runs directly on a Linux display, without requiring a desktop session. It has signed updates with rollback, local playback during network outages, and a renderer that can restart independently of the Player.

## If you already use the AppImage

Updating Tilecast Server won't disconnect your screens or migrate them automatically. Your assignments and screen history remain in place, and past signed releases remain available for recovery. We won't publish new Legacy releases or security updates.

When you're ready, check the [Edge requirements](/edge/requirements/) and [migration guide](/edge/migrate/). The migration keeps your existing screen and restores the old Player if Edge fails to settle.

Our production reference configuration is Debian 13 with Intel i915 graphics and HDMI. Test Edge on your own hardware before moving an entire fleet. Edge's Wayland desktop profile is experimental, X11 isn't supported, and Display Group AirPlay isn't available on Edge. If you rely on those features, plan a replacement before migrating.

For new Linux screens, use [Tilecast Edge](/edge/install/). The [Legacy recovery guide](/players/install-linux/) remains available for existing installations.
