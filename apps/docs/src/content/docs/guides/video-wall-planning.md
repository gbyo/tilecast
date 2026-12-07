---
title: "Plan a digital signage video wall"
description: "Choose a video wall arrangement, panel geometry and playback hardware before building a Tilecast Span wall."
---

A video wall uses several displays as parts of a larger picture. Before buying equipment, decide whether you need a shared canvas across panels or simply the same complete image on each TV. The hardware and content requirements differ.

## Draw the panel arrangement

For a two-by-two wall of four 1920 × 1080 displays, the combined canvas without bezel compensation is 3840 × 2160. Record each panel's position, orientation, visible area and bezel width. Check that the mounting arrangement allows access to power and cables.

Use panels with similar picture modes, brightness and latency where possible. Correct overscan and scaling on each display before trying to fix alignment in the presentation.

## Prepare the content

Tilecast's [Span wall](../../screens/span-video-walls/) assigns each Player its part of the shared canvas. Build a Layout at the intended canvas proportions. Keep essential text away from seams and avoid placing small labels across panel boundaries.

For video, wait for the required per-panel files to finish preparation. Each Player must decode its own panel video. Span video panels do not carry audio, so plan a separate audio path if the installation needs one.

## Test before mounting the full wall

Start with two panels and a grid or alignment image. Check clipping, orientation and bezel compensation, then play the most demanding planned video through several loops. Test an update and a reconnect.

Tilecast aligns presentation position, not the physical refresh clocks of separate displays. A visible seam can still expose display or decoder latency. If the project requires hardware-level frame synchronization, qualify equipment designed for that requirement instead of assuming software synchronization is equivalent.

An offline member leaves its portion of the wall incomplete. Arrange a way to reach each Player for maintenance.

- [Calculate the wall's canvas and size](../../tools/video-wall-calculator/).
- [Configure Span panel geometry](../../screens/span-video-walls/).
- [Choose Player hardware](../choose-a-signage-player/).
