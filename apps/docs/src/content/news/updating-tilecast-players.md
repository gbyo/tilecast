---
title: "Updating your displays from Studio"
description: "Player Updates now starts with the screens you need to update."
publishedAt: 2026-12-06T00:00:00Z
category: announcement
edition: "Tilecast 1.6"
topics: ["players", "updates"]
cover:
  image: "../../assets/news/updating-tilecast-players.webp"
  alt: "Abstract artwork: three rows of identical slanted tiles, blue on the left, pale blue on the right, with a coral tile marking the change between them."
---

Until now, updating a Player in Studio meant finding a release, downloading its files to the Server, then creating a deployment and selecting the screens that could use it. That's still useful if you're managing a particular build, but most of the time you already know which screens you want to update.

We've changed **Player updates** in Tilecast 1.6 to start with the fleet. The Overview shows which version each Player has installed, the recommended compatible Stable release, and the status of its update. You can find a single screen, filter the list to screens with updates available, or select multiple screens at once.

## Review an update

Select **Update** beside a screen. Studio has already selected the screen and recommended release. You'll see the version, artifact preparation status, and the proposed targets before deciding when to install it. If a release isn't ready yet, Owners can download and verify it as part of the review. Administrators use artifacts that an Owner has already prepared.

You can still choose another compatible version, download without installing, set a maintenance window, or start with a canary group. Screens that need different Player builds or architectures have separate reviews. Tilecast checks targets again before submitting a deployment, since things may have changed while you had the review open.

## Follow the rollout

Studio keeps the progress and history of deployments. You can see which displays have downloaded an update, installed it, or need attention, and retry a failed screen without restarting the entire deployment. On Android, the update may still require approval on the TV. Edge confirms playback before accepting an update and can return to the previous version if the new release doesn't settle.

The release library remains available for advanced tasks like inspecting signatures, uploading signed artifacts, or preparing a specific build. It no longer has to be the starting point for a routine update.

1.6 is an important update for another reason: it introduces the verification key required for subsequent post-quantum-signed Player releases. Update your existing supported Players to the bridge first, and confirm playback before deploying a newer version to them.

[Update Tilecast Player](/administration/player-updates/)
