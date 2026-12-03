---
title: "Tilecast moves to coordinated releases"
description: "One release version across the Server and Players."
publishedAt: 2026-10-10T18:41:50Z
historical: true
category: project-update
---

_From the project archive. Written retrospectively; the date above marks the original release or development milestone (UTC)._

Tilecast now publishes coordinated releases. Previously, Android and Linux Player releases had separate version numbers. The [first coordinated beta](https://github.com/gbyo/tilecast/releases/tag/v0.26.0-beta.3) brings the Server, Browser Player, Edge, Windows, and Android together under one version built from one commit.

The release includes Edge archives for x86_64 and ARM64, Windows packages for x64 and ARM64, and an Android APK. Signed update envelopes and a machine-readable inventory accompany the downloads. The iPhone and iPad Studio app follows a separate App Store distribution process.

## Preparing for 1.0

In the October 10–12 betas, the project improved Edge migration checks, added the Event Scroller Widget, rebuilt the Player Updates deployment console, and corrected crossfades and synchronized playback. Edge gained Watch Live capture from the rendered display buffer.

The [0.26 beta series](https://github.com/gbyo/tilecast/releases/tag/v0.26.0-beta.6) and [0.27 beta series](https://github.com/gbyo/tilecast/releases/tag/v0.27.0-beta.3) document that work. The [first Stable release](../release-v1-0-0/) followed on November 5. Another [0.27 beta](https://github.com/gbyo/tilecast/releases/tag/v0.27.0-beta.6) was also published that day.

The full [release archive on GitHub](https://github.com/gbyo/tilecast/releases) preserves the individual builds and their change lists.
