---
title: "Open-source digital signage software for Linux"
description: "Choose Tilecast Edge or the documented Linux AppImage path for dedicated and desktop Linux signage devices."
---

Tilecast provides Linux Player software for self-hosted digital signage. Choose the installation path according to the hardware and whether the device is dedicated to signage or needs an existing desktop session.

## Choose a Linux Player

Tilecast Edge runs as a system service for dedicated signage devices. Its production-qualified reference configuration is Debian 13 with Intel i915 DRM/KMS graphics and HDMI output. Other graphics hardware and distributions require separate qualification.

The Linux AppImage Player is a separate release family. Existing installations may still depend on its desktop behavior or capabilities. Follow the current Linux Player documentation rather than installing an Edge archive over an AppImage installation.

## Check the operating system and hardware

Edge needs a supported 64-bit architecture, a suitable Linux kernel and systemd, graphics and video drivers, local storage and network access. A matching processor architecture is not proof that the display stack works. Review [Edge requirements](../../edge/requirements/) and the release's supported configuration.

Do not assume a containerized server installation is also the Player installation. Server and Player serve different purposes.

## Test a dedicated screen

Connect a pilot device to its actual display and install the appropriate release using the [Edge guide](../../edge/) or other documented Player path. Pair it, prepare media, then test startup, playback and network interruption.

Check display power and rotation separately because these depend on the graphics stack and physical display. For an existing installation, plan migration and rollback before changing its operating system.

- [Reuse an old PC](../repurpose-a-pc/).
- [Compare Player capabilities](../../players/capabilities/).
