---
title: "Show a calendar or event schedule on a TV"
description: "Create an agenda display using a public calendar, a Widget or a prepared timetable, with timezone and cancellation checks."
---

A calendar display is useful near a meeting room, in a library or at an event venue. Decide whether it should show the next few events or a full day's agenda. Display only information that people in that location are permitted to see.

## Choose the source

If you maintain a public calendar, check the supported [Data Source and Widget](../../studio/widgets-and-data/) options for your feed. Keep a separate public calendar or filtered view when the original calendar contains private meetings or attendee information.

If events rarely change, a prepared timetable image may be sufficient. A downloaded image is also useful when the network is unavailable, provided the date and expected period are visible.

## Build the presentation

Use a [Layout](../../layouts/) to keep the location name and date in a fixed area, with space for the agenda. For a busy venue, choose a shorter event list rather than reducing the font size to fit everything. Preview the Layout in Studio and check the actual Player at the intended viewing distance.

If the display needs different information outside opening hours, use a [Schedule](../../schedules/) to show the calendar during the day and the usual information at other times.

## Check the calendar's boundaries

Use a test calendar with a recurring event, an all-day event, an event that crosses midnight and a cancellation. Compare the displayed times with the calendar in the venue's timezone. If the source has a refresh interval, confirm that a corrected event appears within the time staff expect.

When a live calendar or its source stops updating, old events may remain visible or the Widget may become unavailable. Check that a timestamp or date makes stale information recognizable, and keep a downloaded general directory or contact notice available.

Tilecast is a display system, not a room booking service. Keep reservations and changes in the calendar system that owns them.

- [Connect data to Widgets](../../studio/widgets-and-data/).
- [Set up a weekly Schedule](../../schedules/).
