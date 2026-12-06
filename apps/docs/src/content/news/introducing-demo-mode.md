---
title: "Introducing Demo Mode"
description: "A complete Tilecast installation with sample content and simulated screens."
publishedAt: 2026-09-25T11:58:54Z
historical: true
category: announcement
topics: ["development", "installation"]
cover:
  image: "../../assets/news/introducing-demo-mode.webp"
  alt: "Abstract artwork: four groups of small outlined blue tiles, with one solid coral tile in the third group."
---

Evaluating Tilecast properly takes screens. Without them, Studio shows an empty fleet, and you can't see how pairing, status or scheduling behave. Setting up several displays just to try the software is a lot to ask.

Demo Mode runs a real Tilecast Server and Studio with sample data and simulated Players. Start it with `make demo`, or set `TILECAST_ENV=demo`. The kitchen-sink scenario creates 13 screens across four locations, a mix of Fire TV, Android TV and Linux Players, and a pairing request waiting for approval.

The simulated Players use the public Player protocol, the same one real devices use. They connect, report their status and receive content through the Server's normal API. What you see in Studio is Tilecast's real behavior, not a mock-up.

Demo Mode is useful for development too. Contributors can work on Studio against a realistic fleet without a shelf of devices, and a reset endpoint returns the installation to its starting state.

To protect real data, Demo Mode refuses to start with a database that isn't marked as a demo database.

Demo Mode runs on your own computer. It isn't a hosted demo.

[Read about Demo Mode](/developers/demo-mode/)
