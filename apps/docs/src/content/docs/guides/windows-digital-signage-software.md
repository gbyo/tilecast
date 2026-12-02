---
title: "Digital signage software for Windows 10 and 11"
description: "Use a Windows PC as a native Tilecast signage Player, including MSIX installation, WebView2 and sign-in requirements."
---

A Windows PC can run Tilecast's native Player without replacing its operating system. This can suit a managed Windows fleet or a spare mini PC that already has the required hardware.

## Check Windows requirements

Tilecast publishes signed MSIX packages for x64 and ARM64 Windows computers. The documented minimum is Windows 10 version 1809, or Windows 11. Check the exact Windows edition and its security support separately. The Player requires the Microsoft Edge WebView2 Evergreen Runtime.

A dedicated signage user session must be available. Tilecast Player starts at user sign-in, not before Windows sign-in. Arrange the sign-in and startup policy with the person who manages the PC.

## Install and connect

Follow [Install Tilecast Player on Windows](../../players/install-windows/) to select the correct signed package and verify its publisher. Pair the PC with Tilecast Server and assign a test presentation.

Test video playback, screen orientation and any websites you intend to show. Do not disable package signature verification to work around installation problems.

## Decide whether Windows is the right fit

Windows may suit a device that needs to remain part of a Windows management environment. For a dedicated Linux-compatible PC that should run without a desktop session, consider [Tilecast Edge](../../edge/) after checking its requirements.

Test the actual Windows restart and update behavior before leaving the screen unattended.

- [Compare Player capabilities](../../players/capabilities/).
- [Plan automatic startup](../automatic-startup/).
