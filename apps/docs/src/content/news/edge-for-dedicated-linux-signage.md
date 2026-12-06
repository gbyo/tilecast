---
title: "Tilecast Edge for dedicated Linux signage"
description: "The Debian and Intel setup we tested for dedicated displays."
publishedAt: 2026-11-30T17:59:09Z
historical: true
category: project-update
---

Tilecast Edge is now the recommended Player for dedicated Linux signage. We tested it on our school displays with Debian 13, Intel i915 graphics, and HDMI. We checked that screens could move to Edge, resume playback after rebooting, and reconnect after a network outage.

At publication, the Legacy AppImage remained supported for installations that used a desktop session or needed features not yet available on Edge. Single-screen AirPlay remains opt-in beta; group AirPlay is not supported on Edge.

For current hardware recommendations, see the [hardware and setup guides](../../guides/).

[Migration and playback test results](https://github.com/gbyo/tilecast/pull/2060).

_Update: Starting with Tilecast 1.6, the Legacy Linux Player is retired. See [the retirement notice](../retiring-legacy-linux/)._
