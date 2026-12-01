---
title: "Show school lunch menus on cafeteria TVs"
description: "Prepare dated school cafeteria menu displays with breakfast and lunch schedules, readable meal choices and offline fallback content."
---

A cafeteria screen should show the meal choices for the current service period. Keep the menu visible while students move through the line, rather than alternating it with announcements that obscure the choices.

## Build a menu for the serving line

Use a [Layout](../../layouts/) with the meal name, serving date and choices in fixed positions. If there are two serving lines with different choices, prepare a Layout for each line. Keep text readable from where students decide what to order.

For menus supplied as a PDF or slide deck, export the relevant page as an image and upload it to Tilecast. Check that the image has sufficient resolution and does not contain tiny print that was intended for a handout.

## Schedule breakfast and lunch

For example, show breakfast from 07:15 to 08:15 and lunch from 10:45 to 13:15 on school days. Create separate [weekly Schedules](../../schedules/) or one-time schedules for specific dates, and check the timezone and targets. Avoid showing yesterday's meal during the gap between services; use a cafeteria information presentation as fallback.

If your food service system offers a suitable public data feed, use the [Data Source and Widget](../../studio/widgets-and-data/) options to display it. Check the exact fields and update interval. Tilecast does not automatically know which items your cafeteria has run out of.

## Prepare for substitutions

Give the cafeteria's designated staff access to their menu content and displays, without access to unrelated school screens. Agree on who publishes corrections and how to verify that the display has received them.

Menu and allergen information must reflect the food actually being served. Keep the food service team's established process for communicating allergies and substitutions; the screen cannot be the only source of that information.

Check that downloaded fallback content plays during a network outage. If a disconnected Player still shows an old menu, use the cafeteria's printed or verbal update process until the screen reconnects.

- [Plan a school signage deployment](../school-digital-signage/).
- [Manage users and roles](../../administration/users-and-roles/).
