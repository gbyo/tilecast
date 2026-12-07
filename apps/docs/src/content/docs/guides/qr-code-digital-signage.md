---
title: "Add a QR code to a digital signage screen"
description: "Create a QR Code Widget for an event link, menu or public information page and test scanning from the intended distance."
---

A QR code can give viewers a way to open more information on their phones without adding a long address to the screen. Keep the essential message readable even for someone who cannot scan the code.

## Choose the destination

Use a stable public URL that the intended audience can access. Avoid addresses that require a staff login, contain private tokens or expose internal administration pages. Test the link on a phone using the network visitors normally use.

Write a short instruction next to the code, such as View today's menu. A visible short address or another way to access the information can help visitors who cannot use a camera.

## Create the Widget

In Studio, create a [QR Code Widget](../../widgets/qr-code/) and enter the link or text. This Widget does not need a Data Source. Add it to a Layout with the relevant heading and instructions.

Keep the code large enough to scan and preserve clear space around it. Avoid placing it on a busy or animated background. Preview the Layout and publish it using the normal content workflow.

## Test on the physical display

Scan the code from the expected viewing distance and several angles. Check it with different phones and with the display's usual brightness. Confirm that the link still works after a restart and that the visible message describes the page that opens.

For a temporary event, use a [Schedule](../../schedules/) to remove the presentation when registration closes. Check that old QR codes are not still present in the fallback Playlist.

- [Build a Layout](../../layouts/).
- [Create an event welcome screen](../welcome-screen/).
