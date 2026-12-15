---
title: "Estimate bandwidth for digital signage"
description: "Calculate media transfer requirements for multiple screens, distinguish downloaded and streaming content, and plan staged publishing."
---

Bandwidth depends on the size of the media that Players actually receive, how often it changes and how many screens need it. A fleet showing mostly downloaded images behaves differently from one streaming live video all day.

## Estimate an initial download

Multiply the prepared presentation's total media size by the number of Players that need to download it. For example, a 200 MB presentation sent to 20 empty Players requires about 4 GB of media transfer, before protocol overhead and retries.

If all of that transfer shares a 20 Mbit/s connection, the theoretical minimum transfer time is about 27 minutes. Real completion can take longer because the connection is shared, the server has other work to do and a Player may retry a download.

Base calculations on the size of prepared playback files, which can differ from the original uploads.

## Compare playback delivery

Downloaded media uses network capacity mainly when it is first prepared or changed. Streaming video needs bandwidth while it plays. A Website App fetches its own resources from the Player's network, so server media traffic alone does not account for every byte.

Check the [Playlist delivery options](../../playlists/) and test a representative presentation. A large new video released to every screen at once can create a short burst even if ordinary playback uses very little bandwidth.

## Plan for more than one site

Measure available upload capacity at the server and download capacity at remote sites. Stagger initial installation and large content changes when necessary. Measure how long it takes for the last Player to be ready.

Keep downloaded fallback content prepared for outages and choose a publishing window that leaves time to recover from a failed transfer.

- [Calculate transfer times and monthly data](../../tools/digital-signage-bandwidth-calculator/).
- [Connect multiple locations](../multi-site-signage/).
- [Check network readiness](../../setup/network-readiness/).
