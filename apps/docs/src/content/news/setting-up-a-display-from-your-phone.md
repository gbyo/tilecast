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

Typing a server address on a television with a remote isn't a particularly good way to start setting up a display. With Tilecast 1.6, we've made the phone setup flow the first option on supported native Players.

On the Player's setup screen, scan the QR code with your phone camera. It'll open the Tilecast setup page, where you enter your Tilecast Studio address. Continue in Studio to connect the Player and approve the pairing request.

You can also do this from a laptop, desktop, or a phone without a camera. Open [setup.tilecast.org](https://setup.tilecast.org) and type the eight-character setup code shown on the display. When the display gets the address, confirm that it's the server you intend to connect to before continuing. This setup code is different from the six-character pairing code used to approve a Player in Studio.

## What the setup service does

The setup service helps a new Player receive its Server address before it knows where Studio is. Both your browser and the display make outbound connections, so they don't need to be able to reach each other directly. They do still need to reach the appropriate services, and the Player must be able to reach Tilecast Server.

Studio encrypts the setup envelope for the Player using a hybrid of ML-KEM-768 and X25519. The relay carries the encrypted message; it does not receive the display's permanent Tilecast credential or host your installation. The Player still checks the server's identity, and an Owner or Administrator still approves it in Studio. The typed-code path additionally requires confirmation of the exact HTTPS address on the display.

## Direct setup is still there

You don't need to use the relay to run Tilecast. Select **Set up directly on this display** to look for a Server on your local network or enter its address manually. Use this option if your Server is only reachable over local HTTP, or if the setup service is unavailable.

Phone setup is in early rollout on Edge, Android, and the native Windows host. The shared macOS host has the implementation but the macOS Player remains in development. The hybrid encryption protocol is based on draft standards and physical-device qualification is still in progress. The Browser Player uses its own pairing flow.

[Pair a display](/players/pair-a-display/)
