---
title: "Browser Player is ready for your screens"
description: "Browser Player now plays Websites, Display Groups and Marketplace content, and keeps to the schedule through an outage."
publishedAt: 2026-12-24T00:00:00Z
category: announcement
edition: "Tilecast 1.7"
topics: ["players", "browser"]
cover:
  image: "../../assets/news/browser-player-for-every-screen.webp"
  alt: "Abstract artwork: a large pale blue tile holds a smaller cobalt tile near its upper edge, and a coral tile overlaps its lower right corner."
---

In Tilecast 1.7, Browser Player plays the same content as the native Players. Open **Screens** > **Fleet**, select **Add screen**, choose **Web browser**, and open the launch link on the display in a current Chrome or Microsoft Edge. Studio no longer marks the choice as experimental.

## What it plays

A Browser Player shows images, video, Playlists, Layouts, built-in and Marketplace Widgets, external Plugin surfaces, takeovers and scheduled content. Website Apps and YouTube play in a locked-down frame, fullscreen or in a Layout zone, up to four at a time. A Website setting that a browser can't enforce, such as a custom user agent, shows the Website's failure behavior instead of playing without it.

Visitors can use [touch Layouts](/news/layouts-that-respond-to-touch/) in a Browser Player on a touchscreen.

Browser Players can join Display Groups. Each one joins the group's current position when it starts or resumes, and a Span video wall plays the panel the Server prepared for each Screen. Keep the player tab in the foreground on every Screen of a group.

## When the connection drops

The Server sends the schedule changes due in the next 24 hours, and the Browser Player downloads and verifies their content in advance. If the connection drops, it switches content at the scheduled times. A schedule with many changes gets a shorter window, and the browser needs enough storage for the content. Without a prepared change, it keeps playing the last verified content.

## Remote commands and monitoring

Browser Screens accept **Clear media cache**, **Run self-test**, **Restart Player**, and **Disable playback** and **Enable playback** from Studio. **Restart Player** loads the page again. A disabled Screen stays on the disabled surface after a reload until you enable playback.

The optional [Browser Companion](/players/browser-companion/) extension adds previews, snapshots and Watch live of the player tab. The Companion's popup walks through setup in three steps. Someone at the display connects it, and capture shows only the player tab. If the browser restarts, open the Companion on the player tab once to start capture again. Watch live uses H.264 when the browser has a suitable encoder.

A web page can't control the TV or the computer, so CEC, DDC, device restarts and Player updates are not available. Browser Player updates arrive with Tilecast Server.

[Use Browser Player](/players/install-browser/) · [Compare the Players](/players/capabilities/)
