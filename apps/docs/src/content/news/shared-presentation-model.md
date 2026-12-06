---
title: "Sharing playback decisions between Studio and Player"
description: "Why the preview and the display use one presentation model."
publishedAt: 2026-10-05T00:03:33Z
historical: true
category: project-update
---

If a playlist item is missing, the preview in Studio should skip it the same way the display does.

Studio and Player now use the same rules for missing content, what plays next, and what to show when a Layout zone has nothing to play. A fix to those rules applies in both places.

[Read about the first change](https://github.com/gbyo/tilecast/pull/1196) and the [follow-up for Layout zones](https://github.com/gbyo/tilecast/pull/1198).
