---
title: "Can you use a Chromebook for digital signage?"
description: "Evaluate experimental browser-based signage on ChromeOS and compare it with supported native Player devices."
---

Tilecast does not publish a native ChromeOS Player. You can evaluate the experimental Browser Player on a Chromebook; ChromeOS kiosks are not production-qualified.

## Check the browser route

Browser Player uses a private launch link from a Tilecast Server accessed through HTTPS. Follow [Use Browser Player](../../players/install-browser/) on a test device. Testing covers Chromium; verify your browser version and Chromebook model.

A managed Chromebook may restrict application installation, startup URLs or fullscreen operation. Ask its administrator what the device is allowed to do. A normal browser tab does not guarantee automatic recovery after sign-out or a power cut.

## Test the restrictions

Assign representative media and a Layout. Check video playback, browser storage, fullscreen operation and recovery from a restart. Keep the launch link private because it can reconnect a browser as the enrolled screen.

Test an outage only after content is prepared. Browser-managed storage can behave differently from native Player storage. Do not assume that cached playback will remain available indefinitely.

## Choose a production option

If the display must operate unattended, use a native Player on a supported Android, Linux or Windows device until Browser Player and the intended ChromeOS setup are qualified. You can still use a Chromebook to manage the installation through Studio.

- [Compare Player capabilities](../../players/capabilities/).
- [Choose Player hardware](../choose-a-signage-player/).
