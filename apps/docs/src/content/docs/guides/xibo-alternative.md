---
title: "Xibo vs Tilecast: a self-hosted digital signage alternative"
description: "Compare Tilecast with Xibo Community Edition when choosing Player platforms, licenses and a central signage server."
---

Xibo Community Edition and Tilecast both provide a central signage management system that you can run yourself. If you are considering moving from Xibo, first check the Player software and content workflows you need rather than choosing solely by the CMS license.

## Compare the deployment

Xibo publishes its open-source CMS and Windows and Linux Players under AGPLv3. Its Android, LG webOS and Samsung Tizen commercial Players have separate license terms. See [Xibo's open-source overview](https://xibosignage.com/open-source) and [pricing](https://xibosignage.com/pricing).

Tilecast uses a self-hosted Server with PostgreSQL and a browser-based Studio. Its native Android, Linux and Windows Players do not require a Tilecast per-display license fee. Tilecast does not publish native Samsung Tizen or LG webOS Players.

If you already have compatible Xibo Players or commercial licenses, keeping Xibo may be the more practical choice. Check whether your hardware can run Tilecast before considering a change.

## Feature-by-feature comparison

Sources for the comparison: [Xibo's feature list](https://account.xibosignage.com/features), [Playlist manual](https://account.xibosignage.com/manual/en/layouts_editor_playlists) and [open-source overview](https://xibosignage.com/open-source). The Tilecast column links to the relevant documentation. Xibo Community Edition features may require a particular edition, plan, Player or add-on. Tilecast's listed software features do not require a separate subscription, but some need a supported Player or an installed plugin.

### Content creation and scheduling

| Feature           | Xibo Community Edition                                           | Tilecast                                                                                                                       |
| ----------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Multi-zone design | Layout Designer with regions, media and Widgets                  | [Layouts](../../layouts/) with text, shapes, media and independent Playlist zones                                              |
| Playlists         | Playlists managed separately or placed in Layouts; cycle options | [Ordered Playlists](../../playlists/) with durations, transitions, Widgets and published Layouts                               |
| Scheduling        | Calendar scheduling and display targeting                        | [Weekly and one-time schedules](../../schedules/) with time zones, priorities and screen or group targets                      |
| Campaigns         | Campaign scheduling and ordered Layouts                          | [Campaigns](../../campaigns/) for planned content across screens                                                               |
| Live content      | Widgets for dynamic content                                      | [Reusable Widgets](../../widgets/) for clocks, weather, tickers, menus, agendas and more                                       |
| Structured data   | DataSets, remote JSON data and CSV import                        | [Data Sources](../../data-sources/) for Google Sheets, RSS/Atom, calendars, JSON, CSV and manual records; cached on the server |
| Web content       | Web content through suitable Widgets                             | [Website Apps](../../website-content/) with reload controls; pages must be reachable from the Player                           |

### Fleet management and governance

| Feature          | Xibo Community Edition                                                | Tilecast                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Screen targeting | Displays and display groups                                           | [Display Groups](../../screens/display-groups/) and individual screen assignments                                                                   |
| Proof of play    | Proof-of-play statistics and reports                                  | [Player-reported playback and compliance](../../operations/activity/), with CSV export and retention settings                                       |
| Fleet monitoring | CMS diagnostic information and display status                         | [Activity](../../operations/activity/) includes incidents, content health and screen events                                                         |
| Team permissions | Permissions for CMS features and objects                              | [Built-in and custom roles](../../administration/users-and-roles/) with [content and screen scopes](../../administration/roles-and-content-access/) |
| Advertising      | Advertising campaigns and play-target features; verify edition/Player | Schedule content and export proof of play; don't assume equivalent ad sales or audience-measurement tools                                           |
| Automation       | [CMS API](https://account.xibosignage.com/manual/api/)                | [REST API, CLI and MCP](../../integrations/) for your installation; scoped access tokens                                                            |

Xibo has a mature CMS and data-driven signage workflows. Tilecast isn't automatically a drop-in replacement for a Xibo DataSet, Widget or advertising campaign. Compare reporting semantics and the exact Player capability in either project; the CMS feature list does not guarantee every Player implements every function.

## Compare the editions

| Decision                | Xibo Community Edition                                                            | Tilecast                                      |
| ----------------------- | --------------------------------------------------------------------------------- | --------------------------------------------- |
| Server                  | Self-hosted open-source CMS                                                       | Self-hosted open-source Server                |
| Native Player licensing | Free open-source Windows and Linux Players; separate terms for commercial Players | No required per-display license fee           |
| Smart TV apps           | Commercial apps for supported Tizen and webOS devices                             | External compatible Player required           |
| Support                 | Community resources and commercial options                                        | Project documentation and community resources |

Both projects support self-hosted fleets. Do not count a free CMS as a free license for every device. Compare the exact Xibo Player you need and include any licenses or hardware you already own.

## Recreate a representative presentation

Tilecast uses Playlists for sequential playback and Layouts for content arranged on a canvas. Prepare one of your existing presentations using [uploaded media](../../media/), [Layouts](../../layouts/) and [Schedules](../../schedules/).

There is no documented automatic import of Xibo Layouts, accounts or schedules. Export your source media through your existing system's supported workflow and recreate the presentation. Test any widgets or external data feeds separately.

## Keep a reversible migration

Pair a pilot Player, check its content during a normal operating day and test offline playback and restart. Keep your Xibo deployment available until the pilot works.

See [Move an existing signage fleet](../migrate-to-self-hosted-signage/) and [Compare open-source signage software](../open-source-digital-signage-comparison/).

Xibo licensing information was checked against its published documentation on December 1, 2026. This is a configuration comparison, not a performance test.
