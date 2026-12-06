---
title: "Keeping screens playing when the network goes down"
description: "How the early Android Player distinguishes a lost connection from failed playback."
publishedAt: 2026-07-16T20:34:25Z
historical: true
category: project-update
---

A screen can lose its connection to Tilecast Server and still have everything it needs to play downloaded content. Restarting playback every time the network drops would interrupt content that was working.

The Android Player checks its connection and its playback separately. After a stable connection drops, it starts with a short retry delay again.

To tell whether playback has stalled, the Player checks for progress, like a video moving forward or a playlist moving to the next item.

[Read about offline recovery](https://github.com/gbyo/tilecast/pull/83) and the [playback checks](https://github.com/gbyo/tilecast/pull/84).
