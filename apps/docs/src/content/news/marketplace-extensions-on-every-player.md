---
title: "Marketplace extensions on every Player"
description: "Marketplace Widgets and Plugin surfaces now play on Android, Edge, Windows and Browser Player."
publishedAt: 2026-12-24T00:00:00Z
category: announcement
edition: "Tilecast 1.7"
topics: ["plugins", "marketplace", "players", "security"]
cover:
  image: "../../assets/news/marketplace-extensions-on-every-player.webp"
  alt: "Abstract artwork: four cobalt tiles rise in a row, each holding a smaller coral tile in the same place, darkened where they overlap."
---

In Tilecast 1.7, Marketplace Widgets and external Plugin surfaces play on all four Players: Android, Edge, Windows and Browser Player. They are on by default, so a package you install reaches every Player in your fleet.

## The same rules on each Player

Every Player shows a Marketplace Widget or Plugin surface in a sandboxed frame. It downloads the frame from your Server with its own credential, verifies it, and shows only the verified copy. The frame can't read the Player page, call the Player's native features or reach the network. Browser Player needs its service worker to serve these frames, and sets it up automatically.

The same set of hostile test Widgets and Plugins now runs against the Browser Player in Chromium, the Windows Player in WebView2 and the Android Player on phone and TV emulators. Studio previews of Widgets follow the same rules: they show media from verified bytes and load nothing from the network.

## Review a package before you install it

Select **Review & install** on a Marketplace package to see what it can do before anything installs. The review lists the network hosts it connects to, whether it stores data, runs background jobs or adds settings pages, and which Tilecast services it uses. **Review update** shows any permission that an update adds.

A Marketplace Widget can also take taps on a touchscreen in a [touch Layout](/news/layouts-that-respond-to-touch/). It can answer only a tap that it received, and your Layout decides what the answer does.

Fleet Monitor is the first package in the Marketplace. It shows every screen on one wallboard: what is playing, what needs attention and the last 24 hours. Install it from **Plugins** in Studio or [read its listing](/plugins/gbyo.fleet-monitor/).

[Install and manage plugins](/operations/plugins/) · [What runs on which Player](/developers/package-reference/#what-runs-on-which-player)
