---
title: "Tilecast 1.6.0"
description: "Set up displays with your phone, update them from Studio, and try two new plugins."
publishedAt: 2026-12-06T00:00:00Z
category: release
version: "1.6.0"
edition: "Tilecast 1.6"
topics: ["releases", "managed", "security", "plugins", "players"]
cover:
  image: "../../assets/news/release-v1-6-0.webp"
  alt: "Abstract artwork: four slanted tiles in yellow, coral, blue and pale blue step upward, mixing into new colours where they overlap."
---

Tilecast 1.6 puts the setup QR code first on supported Players. In Studio, select a screen to start an update. If you already run Tilecast, [install 1.6 before moving to a later Player release](#updating-to-16) so your Players can verify newer updates.

## Tilecast Managed

Tilecast Managed lets you handle network settings, updates, backups, and recovery from Studio on a dedicated Debian or Ubuntu computer. It checks update signatures and takes a backup before installing an update.

Keep using Tilecast Container if you already run Tilecast in Docker Compose or share the server with other apps. Existing installations stay on Container unless you move them.

See the [installation methods](/setup/installation-methods/) for current availability and [the Managed announcement](/news/introducing-tilecast-managed/) for how it works.

## From a new screen to its first presentation

Scan the QR code on a supported Player or enter the displayed code at [setup.tilecast.org](https://setup.tilecast.org). Enter your Studio address, then approve the display in Studio. [See how phone setup works](/news/setting-up-a-display-from-your-phone/).

Studio guides you through setting up a new installation and adding the first screen. For a Linux display, it can give you a command to install a signed Edge release stored on your Server.

We're [retiring the original Electron-based Linux Player](/news/retiring-legacy-linux/). Existing AppImage screens keep playing after the Server update. Check the Edge requirements before migrating.

## Managing screens and content in Studio

In **Player updates**, start by selecting the screens you want to update. Studio recommends a compatible release for each screen. [See how to review and track an update](/news/updating-tilecast-players/).

Other Studio improvements:

- Schedule a Playlist or published Layout from its own page. You can apply a schedule to all screens at a location.
- Add published Layouts from the Playlist editor and check for problems before publishing.
- See what's playing on a screen, why it was selected, and where to set its default content.
- Request previews for several screens at once and review which screens will restart before you confirm.

Studio on iPhone and iPad handles media imports and lets you export files with an up-to-date app. On iPad, you can open the sidebar in portrait.

## Plugins and extensions

All bundled plugins now use Plugin Manifest API 3. Tilecast supplies the settings and connection pages, and keeps existing Countdown Bar, Emergency Alerts, and Forms data when you upgrade.

Use [Room Sign](/operations/plugins/room-sign/) to show when a meeting room is free. [Square Menu Board](/operations/plugins/menu-board/) shows items, prices, and pictures from your Square catalog. Both plugins have sample data you can try before connecting your account.

Independent developers can use a starter template, add settings and connections, and build packages that keep a playlist up to date. The Marketplace has no listings yet. [Read about Plugin Manifest API 3](/news/plugin-api-v3/).

## Security and reliability

Tilecast 1.6 starts using post-quantum cryptography for supported connections, phone setup, and Managed update signatures. It also gives Players the verification key they need for newer updates. [Read what changed](/news/preparing-for-post-quantum-cryptography/).

Optional [Mosaic reports](/news/mosaic-release-health/) can now show which Player versions had playback problems.

This release also fixes stalled videos, incomplete media downloads, and problems getting playback to resume after an update. See the changelog for the full list.

## Updating to 1.6

Back up your installation before updating Tilecast Server. Update your existing Players to 1.6 before installing a newer Player release that requires the new signing key. Start with a few screens and check that they resume playback. For Legacy Linux AppImage screens, use the [Edge migration guide](/edge/migrate/).

[Release notes and downloads](https://github.com/gbyo/tilecast/releases/tag/v1.6.0) · [Update Tilecast Server](/administration/server-updates/) · [Update Tilecast Player](/administration/player-updates/) · [Detailed changelog](https://github.com/gbyo/tilecast/blob/main/CHANGELOG.md)
