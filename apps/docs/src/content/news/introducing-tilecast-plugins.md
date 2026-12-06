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

Emergency Alerts, Forms, and Countdown Bar are now separate plugins you can install when you need them.

A plugin can add a page in Studio, run a task on the Server, or draw something on a Player. Its `tilecast.plugin.json` file tells Tilecast which parts it adds.

Brand Bug and Noise Meter are retired. Tilecast keeps their saved data until you remove it. Players ignore older references to either plugin.

Version 1 of the plugin API is now frozen, so plugins written against it keep working while we learn what the next version needs.

[Read about plugins](/operations/plugins/) · [Building plugins](/developers/plugins/)
