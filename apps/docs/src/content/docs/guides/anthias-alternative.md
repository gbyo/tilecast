---
title: "Anthias (Screenly OSE) vs Tilecast"
description: "Compare Anthias and Tilecast for Raspberry Pi, Linux PCs, mixed Player platforms and centrally managed signage."
---

Anthias, formerly Screenly OSE, is a free self-hosted signage project for Raspberry Pi and x86 computers. Tilecast is another self-hosted option, with a central server and native Players for several operating systems.

## Compare how the screens are managed

Anthias can run on a display device and provides a local management interface. Its [multi-screen management](https://anthias.screenly.io/docs/multi-screen/) allows one Anthias device to publish a playlist to other screens on the same network. It also documents other deployment options in its [installation guide](https://anthias.screenly.io/docs/install/).

Tilecast uses a separate logical Server and Player architecture. A central Studio can manage different presentations, screen groups and schedules for remote sites when the Players can reach the server.

If you want a Raspberry Pi-based setup, check [Anthias's installation requirements](https://anthias.screenly.io/docs/install/) and Tilecast's [Raspberry Pi guidance](../raspberry-pi-signage/). A matching ARM64 architecture alone does not establish that Tilecast Edge is qualified on that board. Anthias may be the better fit for hardware that it explicitly supports.

## Feature-by-feature comparison

Sources for the comparison: [Anthias features](https://anthias.screenly.io/features/), [multi-screen management](https://anthias.screenly.io/docs/multi-screen/), [API reference](https://anthias.screenly.io/api/) and [display scheduling](https://anthias.screenly.io/docs/display-schedule/). The Tilecast column links to the relevant documentation. Anthias features may require a particular edition, plan, Player or add-on. Tilecast's listed software features do not require a separate subscription, but some need a supported Player or an installed plugin.

### Content and scheduling

| Feature           | Anthias                                                                                                    | Tilecast                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Media library     | Uploaded photos and videos, URLs and live feeds                                                            | [Images and video](../../media/) with server-side playback preparation; convert PDF or standalone audio to supported content first |
| Playlists         | Asset playlist with controlled order and durations                                                         | [Ordered Playlists](../../playlists/) with durations, transitions, Widgets and published Layouts                                   |
| Scheduling        | Asset availability by dates, days and times                                                                | [Weekly and one-time schedules](../../schedules/) with time zones, priorities and screen or group targets                          |
| Multi-zone design | Asset rotation is the documented workflow; no comparable multi-zone editor identified in its feature guide | [Layouts](../../layouts/) with text, shapes, media and independent Playlist zones                                                  |
| Live content      | Web content and apps added as assets                                                                       | [Reusable Widgets](../../widgets/) for clocks, weather, tickers, menus, agendas and more                                           |
| Screen targeting  | Controller distributes its playlist to managed screens on the LAN                                          | [Display Groups](../../screens/display-groups/) and individual screen assignments                                                  |

### Management and integration

| Feature          | Anthias                                                                                                               | Tilecast                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fleet monitoring | Controller health and connection status for selected screens                                                          | [Activity](../../operations/activity/) includes incidents, content health and screen events                                                         |
| Display power    | Daily display schedule; actual power behavior depends on graphics backend                                             | [Active hours and display control](../../players/active-hours-power/); depends on Player and hardware                                               |
| Automation       | REST API and revocable API tokens; managed screens are controlled through their controller                            | [REST API, CLI and MCP](../../integrations/) for your installation; scoped access tokens                                                            |
| Team permissions | Device authentication and controller enrollment, rather than per-team content scopes in the documented fleet workflow | [Built-in and custom roles](../../administration/users-and-roles/) with [content and screen scopes](../../administration/roles-and-content-access/) |
| Proof of play    | Central playback reporting comparable to Tilecast Activity is not documented in the linked features                   | [Player-reported playback and compliance](../../operations/activity/), with CSV export and retention settings                                       |

Anthias is a credible choice for a Pi or a set of screens that all rotate the same assets locally. Tilecast becomes more relevant when a single installation needs different content per site, reusable composed zones, staff permissions and centrally collected playback records.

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

Anthias architecture and platform information was reviewed December 1, 2026, using its own documentation.
