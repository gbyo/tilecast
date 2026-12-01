---
title: "Replace USB slideshow TVs with networked digital signage"
description: "Move from manually updated USB drives to managed Playlists, while keeping downloaded content available during network outages."
---

A TV that loops images from a USB drive can be sufficient for one rarely updated screen. Once several displays need frequent changes, walking to every screen with a drive becomes part of the publishing workflow. A networked Player can receive content from one Tilecast Server instead.

## Inventory the current displays

Record each TV's available inputs, resolution, mounting, power behavior and location. Check whether the TV supports a compatible native Player or whether you need a separate HDMI device. Keep the existing display if it works with the chosen Player.

Copy the original source images and videos into an organized folder before changing the setup. Check the media formats against the chosen Player's capabilities rather than assuming every file that worked in the TV's USB player will work unchanged.

## Move one screen first

Install [Tilecast Server](../../installation/) and [pair a Player](../../players/install-and-pair/) at a single screen. Upload the current slideshow images and videos and create a [standard Playlist](../../playlists/) in the intended order.

Set image durations and check video audio and fit. Publish the Playlist, assign it as fallback content, and wait for the Player to download the presentation. Compare the result with the original USB slideshow.

## Test the benefit and the fallback

Publish a changed notice from Studio and confirm that it reaches the screen without replacing a drive. Disconnect the test Player from the server and verify that prepared downloaded content continues to play. Reconnect it and verify it receives a subsequent update.

Test a power interruption. The TV must return to the correct HDMI input and the Player must start without an operator. Keep the original drive until you have confirmed the new setup works over several normal operating days.

When other screens need the same presentation, add them to a Display Group. Use a separate group or schedule if a location has different notices.

- [Repurpose a PC](../repurpose-a-pc/).
- [Test offline playback](../offline-signage/).
