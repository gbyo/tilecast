---
title: "Can you use a Chromebook for digital signage?"
description: "Evaluate experimental browser-based signage on ChromeOS and compare it with supported native Player devices."
---

A Chromebook can display websites, but Tilecast does not currently publish a native ChromeOS Player. Tilecast's experimental Browser Player is a potential evaluation path, not a production-qualified ChromeOS kiosk solution.

## Check the browser route

Browser Player uses a private launch link from a Tilecast Server accessed through HTTPS. The current feature has been tested with Chromium, not every Chrome or Edge version or Chromebook model. Follow [Use Browser Player](../../players/install-browser/) on a test device.

A managed Chromebook may restrict application installation, startup URLs or fullscreen operation. Ask its administrator what the device is allowed to do. A normal browser tab does not guarantee automatic recovery after sign-out or a power cut.

## Test the restrictions

Assign representative media and a Layout. Check video playback, browser storage, fullscreen operation and recovery from a restart. Keep the launch link private because it can reconnect a browser as the enrolled screen.

Test an outage only after content is prepared. Browser-managed storage can behave differently from native Player storage. Do not assume that cached playback will remain available indefinitely.

## Choose a production option

If the display must operate unattended, use a native Player on a supported Android, Linux or Windows device until Browser Player and the intended ChromeOS setup are qualified. You can still use a Chromebook to manage the installation through Studio.

- [Compare Player capabilities](../../players/capabilities/).
- [Choose Player hardware](../choose-a-signage-player/).
