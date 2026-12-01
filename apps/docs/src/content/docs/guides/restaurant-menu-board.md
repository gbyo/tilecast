---
title: "Set up digital menu boards for restaurants and cafés"
description: "Create breakfast, lunch and dinner menu boards on TVs, schedule daypart changes and prepare a fallback for network outages."
---

A digital menu board should show the items a customer can order right now. Decide which meals, prices and availability information each display needs before creating the graphics.

## Choose a menu format

Use a static image if the entire menu changes as one document. If prices and headings change independently, build a [Layout](../../layouts/) with text and image regions. A single published Layout stays on screen, rather than rotating to another item while a customer reads.

For a counter with three screens, divide the menu by category, such as main dishes, drinks and sides. Create a separate presentation for each board. Group displays only when they should share the same presentation or schedule.

Keep prices readable from the queue and make sure labels such as portion sizes and dietary information match the current menu. Check any applicable local requirements for price and allergen information separately.

## Schedule menu changes

Prepare the breakfast and lunch presentations before opening. For example:

| Presentation   | Example time     |
| -------------- | ---------------- |
| Breakfast      | 07:00 to 10:30   |
| Lunch          | 10:30 to 15:00   |
| Afternoon menu | 15:00 to closing |

Create [weekly schedules](../../schedules/) for the correct screens. Check the time zone, days and priority in the schedule editor. Keep a published all-day fallback so a gap between schedules does not leave customers without a menu.

## Handle sold-out items and price changes

Decide who can edit and publish each menu. Preview and publish the updated presentation, then check it at the counter. A menu can also use a suitable [Data Source and Widget](../../studio/widgets-and-data/) if the source supplies the required fields. Tilecast does not automatically integrate with every point-of-sale system; any integration must be configured and tested.

Use downloaded content where possible. If the Player loses its server connection, a newly published price cannot reach it until it reconnects. Keep a printed correction available for an urgent change, and confirm the displayed prices after reconnecting.

- [Choose hardware for a TV](../tv-digital-signage/).
- [Test offline playback](../offline-signage/).
