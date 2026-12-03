---
title: "Introducing Tilecast Player for Windows"
description: "A native Windows Player built on the same playback system as Edge."
publishedAt: 2026-10-05T17:12:20Z
historical: true
category: announcement
---

_From the project archive. Written retrospectively; the date above is the date of the development milestone (UTC)._

Tilecast has a native Windows Player host for x64 and ARM64. It uses the same Player Core and Player Runtime as Edge instead of maintaining a separate implementation of playback and scheduling.

Windows supplies the operating system integration and the renderer host. Pairing, content preparation, updates, commands, telemetry, and recovery remain shared. This also means Studio and the release system can manage Windows as another Player platform.

This is the implementation milestone ahead of the first coordinated beta. Windows download packages are included in [Tilecast 0.26.0-beta.3](https://github.com/gbyo/tilecast/releases/tag/v0.26.0-beta.3).

[Original development record](https://github.com/gbyo/tilecast/pull/1305).
