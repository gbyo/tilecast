---
title: "Introducing Tilecast Studio for iPhone and iPad"
description: "The first development milestones of the native Studio app."
publishedAt: 2026-09-29T20:36:56Z
historical: true
category: announcement
---

_From the project archive. Written retrospectively; the date above is the date of the development milestone (UTC)._

We're building an iPhone and iPad app for the people who manage Tilecast installations. Rather than rebuilding every part of Studio in SwiftUI, the app connects to your Server and uses the Studio interface it already provides.

You can add server profiles and switch between them. The host uses separate web storage for each installation, and Studio supplies the navigation catalog. On iPhone, the app uses native tabs. On iPad, it uses a native sidebar.

This development milestone establishes the app's host and navigation ahead of an App Store release. The [next pairing milestone](https://github.com/gbyo/tilecast/pull/1225) adds a native QR scanner while keeping the pairing workflow shared with browser Studio.

[Original development record](https://github.com/gbyo/tilecast/pull/897).
