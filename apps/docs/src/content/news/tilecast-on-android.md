---
title: "Tilecast Player on Android"
description: "The first Android releases, native Layouts, and proof of play."
publishedAt: 2026-07-16T04:22:51Z
historical: true
category: project-update
---

_From the project archive. Written retrospectively; the date above marks the original release or development milestone (UTC)._

The first Tilecast Player runs on Android TV. The early July releases establish a way to pair a display with Tilecast Server, download its content, and check on it from Studio.

You can request a live screen preview from Studio and manage Player updates. The first versions play full-screen content; [Player 0.12.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.12.0) adds native Layout playback. A Layout can combine text, images, videos, shapes, playlist zones, and dynamic CSV or JSON fields on the same screen.

[Player 0.13.0](https://github.com/gbyo/tilecast/releases/tag/player-v0.13.0) adds Player-confirmed proof of play. A screen reports its playback intervals and context, so Studio has evidence of what played instead of relying only on the assigned schedule.

These changes build on the [first published Android Player release](https://github.com/gbyo/tilecast/releases/tag/player-v0.10.1).
