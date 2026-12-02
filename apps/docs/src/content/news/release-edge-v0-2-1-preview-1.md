---
title: "Tilecast Edge 0.2.1 Preview 1"
description: "Fixes from testing migrations on Debian 13."
publishedAt: 2026-10-08T16:18:00Z
historical: true
---

*From the release archive. Written retrospectively; the date above is the original GitHub release date (UTC). This is a historical record, not a recommendation to install an old version.*

This preview addresses problems found while migrating Debian 13 systems. The release archive includes libraries that the renderer needs beyond the base system, including the previously missing libwpe dependency.

The WPE WebKit sandbox is enabled in the service units, which have also been adjusted for Debian 13. This is a reliability update, not a new feature release.

[Original release notes and downloads](https://github.com/gbyo/tilecast/releases/tag/edge-v0.2.1-preview.1).
