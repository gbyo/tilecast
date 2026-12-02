---
title: "Tilecast 1.1.3"
description: "Live viewing improvements and Player recovery fixes."
publishedAt: 2026-11-13T14:43:21Z
historical: true
---

*From the release archive. Written retrospectively; the date above is the original GitHub release date (UTC). This is a historical record, not a recommendation to install an old version.*

Watch Live now negotiates H.264 streaming profiles, with an MJPEG fallback. Edge has its own encoder path. Studio can also preview YouTube Widgets again.

This release fixes several situations where Players could lose playback or fail to recover: Android updates interrupted by a process restart, directly assigned Linux Layouts that disappeared after 30 seconds, and Edge updates whose activation state could not be saved. Studio has revised context menus and object actions.

Thanks to [TeenKode](https://github.com/TeenKode) for their first contributions to Tilecast.

[Original release notes and downloads](https://github.com/gbyo/tilecast/releases/tag/v1.1.3).
