---
title: "Monitor unattended digital signage screens"
description: "Distinguish connectivity from playback and physical display state, with an operational routine for remote fleets."
---

A connected signage Player can still be showing the wrong presentation, a blank television or content that failed to load. Monitoring needs to distinguish the connection, playback and physical display.

## Start with connection status

Open [Screens > Fleet](../../operations/screen-status/) to identify stale and offline Players. A screen marked Online has a connection to Tilecast Server, but the label alone does not establish that the display is showing the expected image.

Group screens by location or status to find clusters of failures. Several offline devices at one location may share a network or power problem; investigate that shared dependency before repeatedly restarting individual Players.

## Check playback and display state

Open a screen's health information and review the available evidence of playback and recent failures. Check [playback selection](../../screens/explain-playback/) to understand why a schedule or fallback is active.

Where supported, use [Live preview](../../operations/live-preview/) to inspect the Player's output. A capture from the Player is not a camera pointed at the TV. It does not prove the panel has power, the correct HDMI input or a clear picture.

Ask someone on site to check the physical display when those facts are important. Display Control commands can be useful on compatible hardware, but an unconfirmed command is not physical proof.

## Establish a routine

Assign responsibility for reviewing failures and define which screens need urgent attention. During a deployment, check that new content is prepared and received before leaving the site. After an update, check connectivity and playback on the pilot group before expanding it.

Keep a local contact and recovery instructions for each remote site. A server cannot send commands to a Player that is disconnected from it.

- [Verify production readiness](../../setup/production-readiness/).
- [Test a deployment pilot](../digital-signage-pilot/).
