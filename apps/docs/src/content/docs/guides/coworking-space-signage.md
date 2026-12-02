---
title: "Digital signage for coworking spaces"
description: "Prepare shared-space information, room directions and public event announcements for a coworking location."
---

A coworking space has several audiences: visitors, members and the staff who operate the building. A single reception display may be public, while a screen in a members-only area can show a different set of notices.

## Make reception useful

Build a [Layout](../../layouts/) with the venue name, desk hours and directions to meeting rooms. A rotating Playlist zone can show upcoming public events. Keep instructions for first-time visitors in a fixed region, where they do not disappear during the rotation.

If rooms are booked through another service, use a dedicated public calendar or status view rather than showing the staff booking interface. Tilecast does not reserve rooms or manage member access. Private meeting names, attendee names and access codes should stay out of the public view.

## Separate shared and tenant content

Use separate presentations for common areas and tenant-managed screens. A Display Group is appropriate when displays need the same fallback and synchronized playback. Use Locations and [screen access](../../administration/users-and-roles/) when you need to separate responsibility without forcing shared content.

For an evening networking event, create a one-time [Schedule](../../schedules/) for the entrance and event room. Keep the normal welcome presentation as fallback. Check what happens when the event ends.

## Check the network

A guest Wi-Fi network may prevent devices from reaching one another. Arrange a network path to Tilecast Server with the building's administrator, and check it from the Player itself. If the server is remote, follow the [network readiness guide](../../setup/network-readiness/) for HTTPS and WebSocket requirements.

Give the front desk a way to verify playback and publish a temporary correction. Keep printed room directions available if the screen is disconnected.

- [Show a calendar on a TV](../calendar-display/).
- [Choose a Player](../choose-a-signage-player/).
