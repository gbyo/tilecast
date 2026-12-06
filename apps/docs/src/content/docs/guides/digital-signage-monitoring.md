---
title: "Monitor unattended digital signage screens"
description: "Distinguish connectivity from playback and physical display state, with an operational routine for remote fleets."
---

A connected Player can still have a playback problem or a blank television.

## Start with connection status

Open [Screens > Fleet](../../operations/screen-status/) to identify stale and offline Players.

Group screens by location or status to find clusters of failures. Several offline devices at one location may share a network or power problem; investigate that shared dependency before repeatedly restarting individual Players.

## Check playback and display state

Open a screen's health information and review the available evidence of playback and recent failures. Check [playback selection](../../screens/explain-playback/) to understand why a schedule or fallback is active.

Where supported, use [Live preview](../../operations/live-preview/) to inspect the Player's output. The preview cannot confirm the TV's power state, selected HDMI input or picture quality.

Ask someone on site to check the physical display when its power, input, or picture matters.

## Establish a routine

Assign responsibility for reviewing failures and define which screens need urgent attention. During a deployment, check that new content is prepared and received before leaving the site. After an update, check connectivity and playback on the pilot group before expanding it.

Keep a local contact and recovery instructions for each remote site. A server cannot send commands to a Player that is disconnected from it.

- [Verify production readiness](../../setup/production-readiness/).
- [Test a deployment pilot](../digital-signage-pilot/).
