---
title: "Show an RSS news feed on a digital signage screen"
description: "Connect an RSS or Atom feed to a News Widget, choose readable presentation settings and check refresh behavior."
---

An RSS or Atom feed supplies structured entries such as headlines and publication dates. Tilecast can fetch a feed through a Data Source and present it with a compatible Widget.

## Choose the feed

Find a feed that you are permitted to display publicly. A website's home page is not necessarily its RSS feed address. Check the feed's content and publication frequency, and confirm that the titles and images are appropriate for the audience.

For a school or public building, consider a feed maintained by the organization itself. Do not assume that all headlines from a third-party publisher are appropriate for unattended display.

## Connect the feed

Follow [Connect a Data Source](../../data-sources/) and choose **RSS / Atom Feed**. Enter the feed address and inspect the preview. Create a compatible [News Widget](../../widgets/news/) and choose the source.

Put the Widget in a Layout with a fixed heading or use it as a Playlist item. Keep the number of visible headlines limited to what can be read from the intended distance.

## Check refresh and missing entries

Wait for a scheduled refresh and compare the Widget with the source feed. Check how the source reports an unreachable feed. A cached headline may remain visible after the source stops updating, so provide publication dates when the chosen Widget supports them and avoid relying on it for time-critical alerts.

Prepare a general downloaded presentation for network outages. Do not confuse a cached Data Source with a guarantee that all remotely hosted images will remain available.

- [Connect Widgets and data](../../studio/widgets-and-data/).
- [Plan offline playback](../offline-signage/).
