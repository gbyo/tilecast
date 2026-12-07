---
title: "Introducing Plugin API v2"
description: "Independent contributions and versioned services for Tilecast plugins."
publishedAt: 2026-10-15T16:44:26Z
historical: true
category: announcement
---

Plugin API v2 changes how extensions describe their work. A plugin can contribute to the Server, Studio, and Player independently. Its Player contribution asks for the specific versioned services it needs.

A plugin can request a Player surface to draw on screen. Plugins that run only on the Server or in Studio can leave it out.

At release, existing API v1 plugins kept working. See the [Plugin API v2 reference](https://github.com/gbyo/tilecast/blob/main/docs/plugin-api-v2.md) for what a plugin can add.

[Plugin API v2 pull request](https://github.com/gbyo/tilecast/pull/1685).
