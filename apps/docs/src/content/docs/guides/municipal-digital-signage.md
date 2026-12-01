---
title: "Digital signage for town halls and public buildings"
description: "Plan public information screens for municipal offices, libraries, community centers and local service buildings."
---

A public building screen can tell visitors where to go, when a service is available and which public meetings are coming up. Identify information that must remain visible even when the Internet is unavailable.

## Design for visitors

Keep service hours, the building address or department name, and directions to the reception desk in fixed regions of a [Layout](../../layouts/). A separate Playlist can rotate notices about public meetings and service changes.

Use text large enough to read from the queue and avoid placing essential information in a moving ticker. Provide printed or otherwise accessible alternatives for visitors who cannot read the display. Check applicable accessibility and public-notice requirements with the people responsible for them.

## Organize publishing by department

Create a [Display Group](../../screens/display-groups/) for each building or service area that shares a presentation. Use different presentations for a recreation center and a town hall even if they share one Tilecast Server.

Staff can have their own Studio accounts with limited screen and folder access. Give only the relevant people permission to publish a change. For a council meeting or planned closure, use a one-time [Schedule](../../schedules/) with an end time. Keep a general public information presentation as fallback.

## Prepare for disruptions

Test the screen using downloaded notices and a live data source separately. If a live source goes down, its latest value may be unavailable or stale. Keep essential contact details in downloaded content and provide another way to get urgent updates.

Tilecast signage is not a replacement for required emergency notification, accessibility or public safety systems. Use approved communication channels for emergency instructions and legally required notices.

When expanding to another public building, coordinate network access with IT, confirm each Player can reach the server and test a restart at the new location.

- [Plan a self-hosted deployment](../self-hosted-digital-signage/).
- [Connect multiple locations](../multi-site-signage/).
