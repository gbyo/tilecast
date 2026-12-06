---
title: "Tilecast 1.6.0"
description: "A new way to run Tilecast, a shorter path from setup to playback, and a new foundation for extensions and secure updates."
publishedAt: 2026-12-06T00:00:00Z
category: release
version: "1.6.0"
edition: "Tilecast 1.6"
topics: ["releases", "managed", "security", "plugins", "players"]
cover:
  image: "../../assets/news/release-v1-6-0.webp"
  alt: "Abstract artwork: four slanted tiles in yellow, coral, blue and pale blue step upward, mixing into new colours where they overlap."
---

Tilecast 1.6 brings a new way to run a self-hosted installation, makes displays easier to set up and maintain, and expands the tools available to extension developers.

## Tilecast Managed

Tilecast Managed is a second way to run Tilecast on your own hardware. A local Supervisor service manages Tilecast Server and PostgreSQL on a dedicated Debian or Ubuntu computer. Instead of changing a Compose file for routine maintenance, you can manage network settings, updates, backups, and system health from Studio. Server updates verify signed release information and take a backup before installation, with recovery if the update fails.

Tilecast Container, the existing Docker Compose installation, remains the right choice if you manage your own infrastructure or run other applications on the same server. Nothing changes automatically for existing installations.

1.6 includes the Managed packages and installer. The public installer is offered once the exact release and its supported hosts have passed launch qualification. See [installation methods](/setup/installation-methods/) for current availability. [Introducing Tilecast Managed](/news/introducing-tilecast-managed/) explains why we're doing this.

## From a new screen to its first presentation

The setup screen on supported native Players now puts the QR code first. Scan it with your phone, or go to [setup.tilecast.org](https://setup.tilecast.org) on another device and enter the code on the display. Once you've entered your Studio address, approve the Player just as you would with direct pairing. You can still find a local server or type its address on the display itself. [Read about phone setup](/news/setting-up-a-display-from-your-phone/).

Studio now has a first-run guide for new installations, an updated **Add screen** experience, compatibility guidance, and contextual recommendations. For Linux screens, Studio can provide an installation command for a signed Edge release stored on your own Server, with a preliminary host check before you give Edge control of the display.

We're also [retiring the original Electron-based Linux Player](/news/retiring-legacy-linux/). Existing AppImage screens aren't disconnected by the Server update, but Edge is the Linux Player receiving new releases. Check your hardware and migrate deliberately. The experimental Wayland desktop profile is available for testing; dedicated display mode is still the recommended configuration.

## Managing screens and content in Studio

**Player updates** now begins with your screens instead of the release library. See the installed and recommended compatible versions, select the screens you want to update, and review the rollout. Owners can prepare a missing release as part of that review. A separate release library and deployment history remain available when you need them. [See how the new workflow works](/news/updating-tilecast-players/).

Other Studio improvements:

- Create a schedule from a Playlist or published Layout, or target a location so the schedule follows the screens at that site.
- Add published Layouts with a dedicated picker in the Playlist editor. Check publication readiness before publishing a Playlist.
- Assign default content from the screen's playback context, with clearer explanations of what is playing and why.
- Review the selected screens before restarting Players, and request previews across a selected fleet.
- Use more consistent dialogs, menus, and touch controls. The sign-in page, responsive Layout editor, and search layout have also been refined.

For Studio on iPhone and iPad, 1.6 adds support for native file exports (with a current app), improves media intake and native sheets for common workflows, and fixes sidebar access in portrait on iPad.

## Plugins and extensions

Plugin Manifest API 3 is now used by all bundled plugins. Shared settings, connections, secret handling, timers, feeds, events, and permissions let plugins concentrate on the work they perform. Countdown Bar, Emergency Alerts, and Forms move onto this foundation.

Two new bundled plugins put those services to use: [Room Sign](/operations/plugins/room-sign/) uses Google Calendar to show room availability, and [Square Menu Board](/operations/plugins/menu-board/) uses Square to show menu items, prices, and pictures. Both use connections you configure on your own Server.

Independent extension packages also gain shared settings and connections, a starter template, and more of the host services. A package can maintain a playlist that you assign to a screen or Display Group while the package owns its contents. The Marketplace is awaiting its first package listings. [Read about Plugin Manifest API 3](/news/plugin-api-v3/).

## Security and reliability

We've begun moving Tilecast's cryptography to algorithms designed to withstand future quantum attacks. Native HTTPS and WebSocket connections prefer hybrid key agreement when the other endpoint supports it. Phone setup uses a new hybrid encrypted envelope, and Managed release metadata uses ML-DSA-65 signatures. The 1.6 Player release is the bridge to ML-DSA-65 Player signing: its update metadata is still signed with Ed25519 and it contains the new verification key for subsequent releases. [Read about our post-quantum work](/news/preparing-for-post-quantum-cryptography/).

If you share optional Mosaic reliability reports, you can review a new reporting policy that lets us distinguish failure counts by the Player release that produced them. Raw errors, stack traces, screen names, and individual events aren't sent. Mosaic remains off until an administrator chooses to share. [Read about release health reporting](/news/mosaic-release-health/).

Playback recovery has also received fixes for stalled videos, Layout readiness, renderer restarts, update recovery, and incomplete media downloads. Backups retain manually uploaded recovery releases while excluding downloadable Player update caches. Windows has new H.264 Watch Live encoding work, with physical-device qualification still pending. Development continues on the Browser Player and the native macOS Player.

## Updating to 1.6

Back up your installation before updating Tilecast Server. Then update your Players to 1.6 before offering a newer Player release that requires the new signing key. Start with a small set of screens and confirm they have returned to playback before moving the rest of your fleet. If you run the Legacy Linux AppImage, follow the [migration guide](/edge/migrate/) instead of looking for a new Legacy update.

[Release notes and downloads](https://github.com/gbyo/tilecast/releases/tag/v1.6.0) · [Update Tilecast Server](/administration/server-updates/) · [Update Tilecast Player](/administration/player-updates/) · [Detailed changelog](https://github.com/gbyo/tilecast/blob/main/CHANGELOG.md)
