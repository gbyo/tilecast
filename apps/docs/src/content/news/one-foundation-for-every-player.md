---
title: "Sharing code across Tilecast Players"
description: "Pairing, content, commands and recovery now come from one shared Player Core."
publishedAt: 2026-10-05T17:52:09Z
historical: true
category: project-update
topics: ["players", "reliability"]
cover:
  image: "../../assets/news/one-foundation-for-every-player.webp"
  alt: "Abstract artwork: pale blue and mint tiles of different proportions stand in one long cobalt base."
---

Each Tilecast Player used to carry its own copy of the same work. Pairing, talking to the Server, downloading content, running commands and recovering from failures were written separately for each platform. A fix in one Player had to be made again in the others, and over time they drifted apart.

Player Core is a shared Rust library for pairing, communication with the Server, playback and recovery. Each Player uses its own operating system and hardware integrations.

Edge was the first Player to use Player Core. [Windows](/news/introducing-tilecast-for-windows/) and ARM64 builds of Edge followed.

The Android Player now uses Player Core too, while keeping its native interface.

[How Player responsibilities are divided](/developers/player-ownership/)
