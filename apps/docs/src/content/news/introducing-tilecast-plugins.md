---
title: "Introducing Tilecast plugins"
description: "Optional features move out of the core of Tilecast and into self-contained plugins."
publishedAt: 2026-09-26
historical: true
category: announcement
topics: ["plugins", "extensions"]
cover:
  image: "../../assets/news/introducing-tilecast-plugins.webp"
  alt: "Abstract artwork: a large cobalt tile with small yellow and coral tiles set into three of its edges."
---

The core of Tilecast manages media, playlists, Layouts, schedules and screens. Around it, features such as Emergency Alerts, Forms and the Countdown Bar grew directly into the Server, Studio and Player code. Studio already listed them under Plugins, but each one still added tables, pages and Player behavior to code that everything else shared.

Those features are now real plugins. Each bundled plugin lives in its own directory, with a manifest, `tilecast.plugin.json`, that declares what it contributes. A plugin can add Server behavior through services the host provides, pages in Studio, and surfaces that the Player draws. The core loads a plugin without needing to know its name.

The Countdown Bar, Emergency Alerts and Forms have each moved out of the core and into their own plugin. Built-in plugins can be installed when you need them, so an installation that doesn't use Forms doesn't have to turn it on.

Moving to plugins also meant deciding what to keep. Brand Bug and Noise Meter are retired. Their data stays in place, Players that still have them in a cached manifest ignore them, and you can remove them from an existing installation.

Version 1 of the plugin API is now frozen, so plugins written against it keep working while we learn what the next version needs.

[Read about plugins](/operations/plugins/) · [Building plugins](/developers/plugins/)
