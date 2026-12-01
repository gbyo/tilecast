---
title: "Choose Ethernet or Wi-Fi for digital signage"
description: "Compare wired and wireless networks for signage Players, with checks for guest networks, captive portals and recovery."
---

Both Ethernet and Wi-Fi can carry content to a signage Player if the device can reach Tilecast Server. Choose the connection that works reliably at the display's location, not just at the installer’s desk.

## Compare the options

| Connection | What to consider                                                             |
| ---------- | ---------------------------------------------------------------------------- |
| Ethernet   | Cable routes, switch ports, physical access and network assignment           |
| Wi-Fi      | Signal at the mounted display, shared capacity, credentials and interference |

Use wired Ethernet where it is available and appropriate, especially for devices behind TVs where wireless reception may be poor. A wireless installation can be suitable when cabling is impractical, provided the Player reconnects on its own after a restart.

## Check the actual network

A guest or public network may require a browser-based sign-in, block device-to-device connections or disconnect idle clients. Do not assume a Player can complete an interactive captive portal after every power cut.

Ask the network administrator to check DNS, HTTPS or local HTTP as appropriate, WebSocket upgrades and media downloads. The absence of automatic LAN discovery does not necessarily mean manual pairing will fail.

Follow [Check that Players can reach the server](../../setup/network-readiness/) from the same network and physical location as the display.

## Test a normal operating day

Download the intended presentation, watch it play and publish a media change during a busy period on the network. Compare the time it takes the Player to become ready.

Restart the network connection and check that the Player becomes Online again without entering a password. If it uses a managed wireless network, agree on how to update credentials before they expire.

Keep prepared downloaded media available during connection interruptions.

- [Plan offline signage](../offline-signage/).
- [Estimate bandwidth](../digital-signage-bandwidth/).
