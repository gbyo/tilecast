---
title: "Use a mini PC as a digital signage player"
description: "Choose a mini PC, thin client or Intel NUC-style computer for signage based on graphics, power recovery and operating system."
---

A mini PC can turn an ordinary HDMI display into a managed digital sign. Before purchasing one, check its graphics hardware and restart behavior rather than choosing only by processor speed or physical size.

## Check the model

Identify its CPU architecture, GPU, video outputs, storage and operating system. For a dedicated Linux setup, compare it with the [Edge requirements](../../edge/requirements/). Intel i915 graphics with the documented Debian configuration is a qualified reference profile; that does not make every Intel mini PC automatically supported.

For Windows, check the supported Windows version, package architecture and WebView2 runtime. A refurbished thin client may have limited storage or a firmware password that prevents changing its boot configuration.

## Plan the physical installation

Check whether the device can be mounted with ventilation and access to its ports. Use a suitable power supply and confirm it can recover after mains power is restored. A computer that starts correctly after a software reboot may still remain off after an electrical outage.

Connect the actual television and test its resolution and refresh rate. Test the largest planned video before installing the device behind the screen.

## Choose the software path

Use [Tilecast Edge](../../edge/) for a compatible dedicated Linux configuration or the [Windows Player](../../players/install-windows/) for a Windows session. Pair the device with Tilecast Server and assign downloaded media.

Record the model, operating system and tested Player version. Repeat the same checks before buying additional devices.

- [Estimate storage](../digital-signage-storage/).
- [Test a signage pilot](../digital-signage-pilot/).
