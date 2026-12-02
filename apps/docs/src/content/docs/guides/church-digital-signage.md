---
title: "Digital signage for churches and places of worship"
description: "Set up foyer announcements, service times, room directions and event screens for a church using Tilecast."
---

Use foyer displays for information people need before or after a service: service times, children's check-in directions, upcoming gatherings and changes to the usual schedule. A screen in a different room may need different information, even when both screens run from the same server.

## Prepare a weekly program

Create a [Layout](../../layouts/) with the service times and a region for rotating announcements. Use a [Playlist](../../playlists/) for images announcing upcoming events and volunteer opportunities. Keep a permanent fallback with the venue's name, contact information and directions.

For example, a foyer screen might show:

- General notices on weekdays.
- A welcome Layout on Sunday from 08:00 to 12:30.
- Meeting information on Wednesday from 17:30 to 20:00.

Use [weekly Schedules](../../schedules/) for the time windows. Check the schedule timezone and the next-run outcome before publishing. Use a one-time schedule for a special service rather than leaving a temporary weekly rule enabled.

## Give volunteers access to the right content

Create individual accounts instead of sharing the administrator password. Restrict volunteers to their announcement folders and appropriate screens. Decide who can publish changes and who should submit them for review. See [users and roles](../../administration/users-and-roles/).

If a last-minute room change needs to appear on a screen, an authorized operator can use [Show content now](../../operations/quick-present/) with a defined duration. Tilecast returns to the applicable schedule or fallback when that session ends.

## Keep the foyer separate from production equipment

A signage Player is not a replacement for a live worship presentation or audio mixing system. If you need live lyrics or camera switching during services, keep that workflow separate unless you have tested the complete setup. Check audio settings on announcement videos so foyer screens do not play unexpected sound.

Test automatic startup after a power interruption and rehearse a weekend with the Internet disconnected. Keep downloaded notices available so an outage does not leave the foyer without information.

- [Reuse a spare PC](../repurpose-a-pc/).
- [Test offline playback](../offline-signage/).
