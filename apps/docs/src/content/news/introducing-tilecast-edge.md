---
title: "Introducing Tilecast Edge"
description: "A native Linux Player for dedicated signage."
publishedAt: 2026-09-26T07:18:39Z
historical: true
category: announcement
---

_From the project archive. Written retrospectively; the date above marks the original release or development milestone (UTC)._

Tilecast Edge is a new Linux Player built around a native service and a WPE WebKit renderer. It shares the Player Runtime with the existing Electron-based Linux Player, but handles system integration through Linux services.

The [first downloadable preview](https://github.com/gbyo/tilecast/releases/tag/edge-v0.1.0-preview.1) includes offline playback, schedules, Takeovers, Quick Present, synchronized groups, proof of play, and signed updates with rollback. It ships as a signed x86_64 archive for an existing Linux host rather than an operating system image.

At the time of this preview, physical display output, hardware decoding, and long-running operation still needed qualification. Existing Linux Players stayed in place unless an operator explicitly migrated them.

## Follow-up previews

On October 7, the [second downloadable preview](https://github.com/gbyo/tilecast/releases/tag/edge-v0.2.0-preview.2) added ARM64 builds, Watch Live, and an isolated helper for Websites, YouTube, and web Widgets. Shared native Player behavior moved into Player Core crates.

The [October 8 preview](https://github.com/gbyo/tilecast/releases/tag/edge-v0.2.1-preview.1) addressed problems found during Debian 13 migrations, including missing renderer libraries and system service configuration. The [October 10 bridge release](https://github.com/gbyo/tilecast/releases/tag/edge-v0.2.2-preview.1) allowed early Edge installations to accept the new coordinated Tilecast releases.

The project later recorded its [production qualification for dedicated Linux signage](../edge-for-dedicated-linux-signage/).
