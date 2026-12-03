---
title: "Sharing playback decisions between Studio and Player"
description: "Why the preview and the display use one presentation model."
publishedAt: 2026-10-05T00:03:33Z
historical: true
category: project-update
---

_From the project archive. Written retrospectively; the date above is the date of the development milestone (UTC)._

A preview in Studio should follow the same presentation rules as the display. If each keeps its own rules for advancing a playlist zone or deciding what to show when content is missing, the two can disagree.

We've extracted a shared Presentation Model. It contains deterministic decisions about content availability, playback defaults, playlist advancement, native video loops, and zone fallback. Studio and the Player Runtime use those decisions while retaining their own rendering and host integration.

The [foundation change](https://github.com/gbyo/tilecast/pull/1196) moves availability and playback defaults into the shared package. The follow-up below brings zone playback policy into the same model. The aim is to fix a presentation rule once and have both the preview and the Player follow it.

[Original development record](https://github.com/gbyo/tilecast/pull/1198).
