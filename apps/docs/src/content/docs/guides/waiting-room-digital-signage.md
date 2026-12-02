---
title: "Digital signage for clinic waiting rooms"
description: "Prepare a public waiting-room information screen for opening hours, visitor instructions and general notices without exposing patient data."
---

A waiting-room display can explain check-in, opening hours, service changes and where visitors should go next. Start with information that is useful to everyone in the room. Do not connect a public screen to a clinical record system just because the system has a web interface.

## Choose content suitable for a public area

Keep check-in instructions, directions and accessibility information visible in a fixed [Layout](../../layouts/). Rotate longer general announcements in a Playlist zone if the content is not needed immediately.

Avoid patient names, appointment details, medical record numbers and staff-only dashboards. Review health information with the person responsible for approving it and provide an accessible way to obtain essential instructions outside the screen. Captions are useful for any video; waiting rooms do not always have sound enabled.

A public number-based queue display may be suitable if your appointment system provides a deliberately public view. Tilecast is not itself a patient queue or appointment management system.

## Keep the screen useful when a service changes

Upload a general information image that remains accurate if a live source is unavailable. Set that content as the fallback. Use a one-time [Schedule](../../schedules/) for a planned closure or holiday hours, and verify the screen returns to normal afterward.

If a public website supplies live information, test the actual Player's network access and rendering. Use a ready fallback rather than expecting a website to keep working offline. Do not put private session tokens or staff credentials into a public display's URL.

## Test the public view

Before opening, read every slide from the seating area. Restart the Player, disconnect it from the server on a test network, and check the fallback. Confirm that someone without a Studio account cannot reach private source data through the display.

Give reception staff an appropriately limited [Studio account](../../administration/users-and-roles/) to update notices, and keep urgent or legally required instructions available through the clinic's established channels.

- [Choose a signage Player](../choose-a-signage-player/).
- [Plan offline playback](../offline-signage/).
