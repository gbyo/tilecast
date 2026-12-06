---
title: "Introducing Watch Live"
description: "See what a screen is showing right now, from Studio."
publishedAt: 2026-07-30
historical: true
category: announcement
topics: ["screens", "players"]
cover:
  image: "../../assets/news/introducing-watch-live.webp"
  alt: "Abstract artwork: a pale blue strip holding a row of outlined frames, with one solid coral frame among them."
---

Checking that a screen shows the right thing usually means walking down the hall. A preview image helps, but it shows one moment, and the playlist may have moved on by the time you look at it.

Watch Live streams a screen to Studio while you watch. Open a screen, choose **Watch live**, and a dialog shows the display at about eight frames per second, at 640 × 360. That's enough to see a transition land, a video start or a Layout zone advance.

The stream exists only while the dialog is open. Each viewing holds a short lease that Studio renews, so the Player stops capturing soon after you close the dialog. Frames pass through the Server's memory and are never written to the database, Activity, logs or backups. If a viewer falls behind, Tilecast drops old frames instead of building up a delay.

The Screens grid also requests fresh previews for the screens you can see on the page, so the thumbnails show what each display has on it now.

Watch Live works with the Android and Linux Players.

[Read about live preview](/operations/live-preview/)
