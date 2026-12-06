---
title: "Display a dashboard on a TV"
description: "Show an approved web dashboard on a digital signage display, with read-only access, correct scaling and a fallback."
---

Create a dedicated dashboard view that exposes only the values the audience needs to see. It should run unattended and without a staff member's browser session.

## Prepare a display view

Choose the metrics that matter from a normal viewing distance. A 1920 × 1080 dashboard with ten small charts may look fine on a laptop and be unreadable on a wall. Reduce the number of charts, increase text size and remove navigation and filters that require interaction.

Use a read-only view that your organization approves for the display's audience. Do not put access tokens in a URL or reuse an administrator account. If the dashboard requires interactive sign-in, check whether it can provide a dedicated display view before choosing this approach.

## Add the dashboard to Tilecast

Save the dashboard as [Website content](../../website-content/) and place it in a Playlist or [Layout](../../layouts/). You can show it fullscreen or reserve another region for notices. The Player's own web runtime must be able to reach and render the page.

If a supported [Data Source](../../studio/widgets-and-data/) can supply the required values, consider displaying them through a Widget instead. This lets you control the screen layout without depending on the complete dashboard page.

## Check recovery and freshness

Test the page on the chosen Player. Restart the device and check whether the dashboard returns automatically. Test a slow connection and an unavailable data source. Show the time of the latest update so viewers can identify stale data.

A Website is not offline-capable in the same way as downloaded media. Prepare a static fallback with the information staff need during an outage. Check the fallback on the actual screen, and keep critical operational alarms in their original systems.

- [Troubleshoot Websites](../../troubleshooting/websites/).
- [Compare Player capabilities](../../players/capabilities/).
