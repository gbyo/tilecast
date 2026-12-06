---
title: "Understanding how Tilecast releases perform"
description: "Mosaic can use optional, aggregated failure reports to help identify regressions in individual Player releases."
publishedAt: 2026-12-06T00:00:00Z
category: project-update
edition: "Tilecast 1.6"
topics: ["reliability", "privacy", "updates"]
cover:
  image: "../../assets/news/mosaic-release-health.webp"
  alt: "Abstract artwork: a mosaic of small blue and pale blue tiles with a small cluster of coral tiles."
---

A display can stop playing for a number of reasons: a video stalls, a renderer stops responding, or a new presentation never gets its first frame. When several installations see the same problem after an update, we'd like to be able to tell which release introduced it without collecting the content that was on those screens.

Tilecast 1.6 expands Mosaic, the optional reporting system introduced to help us understand how Tilecast runs outside our own testing. Reliability reports can now include aggregate counts of known failure and recovery reasons. On supported native Players this includes failures observed by the host, such as renderer crashes or termination. Each count represents an observed failure or recovery; a recurring crash can contribute more than one observation.

With the updated reporting policy, Tilecast records the Player family and version at the time of an observation. A failure that happened on 1.5 won't be attributed to 1.6 just because the screen has updated. Where older records don't have that information, they're shown as an unknown version.

This lets the project compare release health over time and identify changes in playback reliability, performance, renderer failures, and update outcomes. The detailed failure counts are maintained privately by the project rather than displayed as public statistics.

## You decide what to send

Mosaic is off until an administrator enables it. If you've already enabled Mosaic, Tilecast asks you to review the expanded policy before it starts sharing the newly eligible release-attributed information. The new reporting window starts at acceptance; Tilecast doesn't retrospectively share those observations.

The Server sends bounded statistics, not individual event records, stack traces, raw error messages, screen names, media, or account details. Players don't contact Mosaic directly. Development builds and Demo Mode don't send reports.

Open **Settings** > **System** to see the reporting options, preview exactly what the Server would send, change your choices, stop reporting, or request deletion of retained installation-level reports. Tilecast works whether you share anything or not.

[Read our privacy information](/privacy/#mosaic-reporting) · [Mosaic data inventory](https://github.com/gbyo/tilecast/blob/main/docs/mosaic.md)
