---
title: "Setting up a display from your phone"
description: "Scan a QR code or enter a setup code to connect a new Tilecast Player to your Server."
publishedAt: 2026-12-06T00:00:00Z
category: announcement
edition: "Tilecast 1.6"
topics: ["players", "pairing", "security"]
cover:
  image: "../../assets/news/setting-up-a-display-from-your-phone.webp"
  alt: "Abstract artwork: slanted tiles grow from a small coral tile to a large blue tile that runs off the edge."
---

Typing a server address with a TV remote is slow. In Tilecast 1.6, the setup screen on supported Players starts with a QR code. Scan it, enter your Studio address, then approve the display in Studio.

On a computer, open [setup.tilecast.org](https://setup.tilecast.org) and enter the eight-character code on the display. Check the HTTPS address shown on the display before continuing. Use the six-character pairing code when you approve the display in Studio.

The setup service passes the address to the display in an encrypted message. The Player connects to your Server, and an Owner or Administrator approves it in Studio. [Read how Tilecast encrypts phone setup](/news/preparing-for-post-quantum-cryptography/).

## Set up directly on the display

Choose **Set up directly on this display** to find a local Server or type its address. Use direct setup if your Server uses local HTTP or the setup service is unavailable.

Phone setup is rolling out on Edge, Android, and Windows. Browser Player has its own pairing steps.

[Pair a display](/players/pair-a-display/)
