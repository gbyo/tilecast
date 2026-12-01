---
title: "Digital signage software for Android TV and Google TV"
description: "Use a compatible Android TV or Google TV device as a Tilecast Player, with APK installation, kiosk and startup checks."
---

An Android TV or Google TV can run Tilecast Player directly if its firmware permits installing the signed Android APK. A separate HDMI Player is not necessary when the TV itself meets the requirements.

## Check the device

Confirm the operating system rather than relying on the words smart TV. Samsung Tizen, LG webOS and Roku TV are different platforms and cannot install an Android APK as a native app. Some Android-based TVs restrict sideloading through their firmware or device management policy.

Check storage, Wi-Fi or Ethernet, and whether the display can start the app after a reboot. Android device-owner kiosk and power assistance depend on the actual device and permissions.

## Set up the Player

Install Tilecast Server on a separate supported host, or use an existing installation. Follow [Install Tilecast Player on Android TV](../../players/install-android/) to obtain the signed APK and pair the display. A Studio account does not need to remain signed in on the television.

Assign a Playlist or published Layout, wait for it to be prepared and test playback.

## Check unattended operation

Restart the television, test recovery after a power interruption and check what happens when the server is unreachable. The default Android launcher or firmware may affect startup. Do not assume every Google TV box behaves the same way.

If you need remote display power commands, compare the [Player capability matrix](../../players/capabilities/) before choosing Android instead of a Linux device.
