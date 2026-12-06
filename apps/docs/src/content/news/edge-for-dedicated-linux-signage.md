---
title: "Tilecast Edge for dedicated Linux signage"
description: "The production qualification for a specific Linux hardware configuration."
publishedAt: 2026-11-30T17:59:09Z
historical: true
category: project-update
---

_From the project archive. Written retrospectively; the date above is the date of the development milestone (UTC)._

Tilecast Edge is now the recommended Player for dedicated Linux signage. This recommendation comes from field experience with the displays at our school and the recorded migration, physical playback, reconnection, and reboot recovery results.

The production reference configuration is Debian 13 with Intel i915 DRM/KMS and HDMI output.

At publication, the Legacy AppImage remained supported for installations that used a desktop session or needed features not yet available on Edge. Single-screen AirPlay remains opt-in beta; group AirPlay is not supported on Edge.

For current hardware recommendations, see the [hardware and setup guides](../../guides/).

[Original development record](https://github.com/gbyo/tilecast/pull/2060).

_Update: Starting with Tilecast 1.6, the Legacy Linux Player is retired. See [the retirement notice](../retiring-legacy-linux/)._
