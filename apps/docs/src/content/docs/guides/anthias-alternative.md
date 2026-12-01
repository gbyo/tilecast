---
title: "Anthias (Screenly OSE) vs Tilecast"
description: "Compare Anthias and Tilecast for Raspberry Pi, Linux PCs, mixed Player platforms and centrally managed signage."
---

Anthias, formerly Screenly OSE, is a free self-hosted signage project for Raspberry Pi and x86 computers. Tilecast is another self-hosted option, with a central server and native Players for several operating systems.

## Compare how the screens are managed

Anthias can run on a display device and provides a local management interface. Its [multi-screen management](https://anthias.screenly.io/docs/multi-screen/) allows one Anthias device to publish a playlist to other screens on the same network. It also documents other deployment options in its [installation guide](https://anthias.screenly.io/docs/install/).

Tilecast uses a separate logical Server and Player architecture. A central Studio can manage different presentations, screen groups and schedules for remote sites when the Players can reach the server.

If you want a Raspberry Pi-based setup, check [Anthias's installation requirements](https://anthias.screenly.io/docs/install/) and Tilecast's [Raspberry Pi guidance](../raspberry-pi-signage/). A matching ARM64 architecture alone does not establish that Tilecast Edge is qualified on that board. Anthias may be the better fit for hardware that it explicitly supports.

## Compare local management

| Decision       | Anthias                                       | Tilecast                                                              |
| -------------- | --------------------------------------------- | --------------------------------------------------------------------- |
| Management     | Individual device or local controller         | Central Server and Studio                                             |
| Shared content | Controller distributes matching playlists     | Individual screens and Display Groups can have separate presentations |
| Hardware focus | Raspberry Pi and supported x86 configurations | Native Android, Windows and qualified Linux configurations            |

The controller can manage multiple Anthias screens, so do not assume Anthias is single-screen only. Its documentation describes copying the controller's playlist to selected managed screens. If all displays share content on one network, that may be precisely what you need.

## Consider a mixed-device fleet

Tilecast also provides native Android TV and Windows Players. If you are extending an installation to devices that run different operating systems, compare the exact Player requirements, not just whether each project runs on Linux.

Test the media, browser content and restart behavior on the actual device before changing its operating system. No automatic Anthias-to-Tilecast configuration importer is documented.

- [Choose a signage Player](../choose-a-signage-player/).
- [Plan a reversible migration](../migrate-to-self-hosted-signage/).

Anthias architecture and platform information was reviewed November 30, 2026, using its own documentation.
