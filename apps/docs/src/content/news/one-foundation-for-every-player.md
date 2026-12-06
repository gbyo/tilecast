---
title: "One foundation for every Player"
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

Player Core is a shared Rust library that now does that work once. It owns pairing, Server communication, commands, content preparation and offline activation, Activity, telemetry and recovery. Each platform keeps what is specific to it: the operating system integration, storage and credentials, the renderer and the hardware.

Edge was the first Player to use Player Core. [Windows](/news/introducing-tilecast-for-windows/) and ARM64 builds of Edge followed.

The Android Player has now switched its production builds to Player Core as well. Android keeps its Kotlin and Compose interface and its system integration, and calls into the shared core for everything else.

A fix to shared playback or recovery code can now reach every Player that uses Player Core.

[How Player responsibilities are divided](/developers/player-ownership/)
