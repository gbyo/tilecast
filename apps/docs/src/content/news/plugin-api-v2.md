---
title: "Introducing Plugin API v2"
description: "Independent contributions and versioned services for Tilecast plugins."
publishedAt: 2026-10-15T16:44:26Z
historical: true
category: announcement
---

_From the project archive. Written retrospectively; the date above is the date of the development milestone (UTC)._

Plugin API v2 changes how extensions describe their work. A plugin can contribute to the Server, Studio, and Player independently. Its Player contribution asks for the specific versioned services it needs.

A surface is one optional Player service, not the definition of a plugin. This leaves room for extensions that do not draw anything on screen, as well as extensions that need a presentation surface or native integration.

Plugin API v1 remains frozen and existing bundled plugins retain their behavior at this milestone. Moving a plugin to v2 is separate work. The [Plugin API v2 contract](https://github.com/gbyo/tilecast/blob/main/docs/plugin-api-v2.md) describes the contribution model and its boundaries.

[Original development record](https://github.com/gbyo/tilecast/pull/1685).
