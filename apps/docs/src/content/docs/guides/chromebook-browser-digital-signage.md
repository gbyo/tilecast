---
title: "Can you use a Chromebook for digital signage?"
description: "Evaluate browser-based signage on ChromeOS and compare it with supported native Player devices."
---

Tilecast does not publish a native ChromeOS Player. You can use Browser Player on a Chromebook; check the device’s kiosk and startup behavior before unattended deployment.

## Check the browser route

Browser Player uses a private launch link from a Tilecast Server accessed through HTTPS. Follow [Use Browser Player](../../players/install-browser/) on a test device. Verify playback and recovery on your browser version and Chromebook model.

A managed Chromebook may restrict application installation, startup URLs or fullscreen operation. Ask its administrator what the device is allowed to do. Test whether Browser Player starts again after sign-out or a power cut.

## Test the restrictions

Assign representative media and a Layout. Check video playback, browser storage, fullscreen operation and recovery from a restart. Keep the launch link private because it can reconnect a browser as the enrolled screen.

Test an outage only after content is prepared. Browser-managed storage can behave differently from native Player storage. Do not assume that cached playback will remain available indefinitely.

## Choose a production option

For unattended displays, use a native Player if your ChromeOS setup cannot reliably reopen the Player, keep it in the foreground or retain prepared content. You can still use a Chromebook to manage the installation through Studio.

- [Compare Player capabilities](../../players/capabilities/).
- [Choose Player hardware](../choose-a-signage-player/).
