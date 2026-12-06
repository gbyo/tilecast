---
title: "Bringing AirPlay to Tilecast"
description: "Present from an iPhone, iPad or Mac to a Tilecast screen or a whole Display Group."
publishedAt: 2026-08-03T22:57:49Z
historical: true
category: announcement
topics: ["airplay", "linux", "players"]
cover:
  image: "../../assets/news/bringing-airplay-to-tilecast.webp"
  alt: "Abstract artwork: a coral tile sends a thin coral band through a row of four cobalt tiles."
---

Signage and presenting usually run on separate equipment. A classroom or meeting room has a signage screen on the wall and an adapter for the presenter's laptop, and someone has to switch between them.

The Linux Player can now receive AirPlay. When you start a presentation on a screen, it shows a ready page with the receiver's name, a four-digit PIN and the time left to connect. People connect from an iPhone, iPad or Mac in the usual way. When they stop, or time runs out, the Player goes back to its schedule. The receiver is built on the open-source UxPlay project.

Presenting also works across a Display Group. One screen acts as the gateway and receives the stream, then forwards the compressed video to the other screens in the group, so they all show the same presentation. Tilecast uses 1080p at 30 frames per second where the hardware can decode it, and 720p otherwise. We've aimed at modest hardware: a Celeron PC with 4 GB of memory, Intel graphics and a 1080p HDMI display.

AirPlay discovery uses Bonjour, so presenters' devices must be able to see the gateway on the local network. If presenters and screens are on different VLANs, you may need an mDNS reflector.

Presentation Networks help when the screens are wired and the presenters are on Wi-Fi. The gateway can join a Wi-Fi network for AirPlay while the screens that follow it stay on Ethernet. Tilecast stores the Wi-Fi credentials encrypted. A Presentation Network doesn't bridge VLANs.

[Present with AirPlay](/operations/airplay-present/) · [Presentation Networks](/administration/presentation-networks/)
