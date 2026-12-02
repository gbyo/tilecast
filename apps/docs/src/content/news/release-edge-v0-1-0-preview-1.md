---
title: "Introducing Tilecast Edge"
description: "A native Linux Player for dedicated signage."
publishedAt: 2026-09-26T07:18:39Z
historical: true
---

*From the release archive. Written retrospectively; the date above is the original GitHub release date (UTC). This is a historical record, not a recommendation to install an old version.*

Tilecast Edge is a new Linux Player built around a native service and a WPE WebKit renderer. It shares the Player Runtime with the existing Electron-based Linux Player.

The first downloadable preview includes offline playback, schedules, Takeovers, Quick Present, synchronized groups, proof of play, and signed updates with rollback. It ships as a signed x86_64 archive for an existing Linux host, not an operating system image.

The existing Linux Player remains in place unless an operator explicitly migrates it. At this point, physical display, hardware decoding, and long-running operation still needed qualification. The preview was for testing, not production deployment.

[Original release notes and downloads](https://github.com/gbyo/tilecast/releases/tag/edge-v0.1.0-preview.1).
