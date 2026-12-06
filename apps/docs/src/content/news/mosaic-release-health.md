---
title: "Understanding how Tilecast releases perform"
description: "Optional Mosaic reports help us see which Player versions have playback problems."
publishedAt: 2026-12-06T00:00:00Z
category: project-update
edition: "Tilecast 1.6"
topics: ["reliability", "privacy", "updates"]
cover:
  image: "../../assets/news/mosaic-release-health.webp"
  alt: "Abstract artwork: a mosaic of small blue and pale blue tiles with a small cluster of coral tiles."
---

When a video freezes after an update, we want to know whether other installations are seeing the same thing. In Tilecast 1.6, optional Mosaic reports can count playback failures and recoveries by Player type and version.

A failure on 1.5 still counts toward 1.5 if the screen has since updated. Older counts without a recorded version appear as **Unknown version**. The project keeps the detailed counts private.

## You decide what to send

Mosaic is off by default. If you've already turned it on, Tilecast asks you to review the new policy. Sharing the new counts starts when you accept.

Your Server sends totals. Media, screen names, account details, raw errors, stack traces, and individual events stay out of the reports. Development builds and Demo Mode keep reporting off.

In **Settings** > **System**, you can preview the report, change what you share, stop reporting, or ask us to delete your installation's reports.

[Read our privacy information](/privacy/#mosaic-reporting) · [Mosaic data inventory](https://github.com/gbyo/tilecast/blob/main/docs/mosaic.md)
