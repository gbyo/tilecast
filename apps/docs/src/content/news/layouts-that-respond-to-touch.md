---
title: "Layouts that respond to touch"
description: "Link Layouts and playlists so visitors can open pages, browse a menu or search a directory on a touchscreen."
publishedAt: 2026-12-24T00:00:00Z
category: announcement
edition: "Tilecast 1.7"
topics: ["layouts", "touch", "widgets", "players"]
cover:
  image: "../../assets/news/layouts-that-respond-to-touch.webp"
  alt: "Abstract artwork: a coral tile sits inside cobalt outlines of the same tile that grow wider and thinner until they run off the edge."
---

In Tilecast 1.7, a tap on an item in a Layout can open another Layout or a playlist. A lobby screen can show a welcome page with cards that lead to a room list, an event calendar and a video tour.

## Link your pages

Select an item in the Layout editor, open **When tapped** and choose what it does: open a Layout, open a playlist, go back or go to the start. To begin with a working example, create a Layout and choose **Touch menu** as the starting point. Studio makes a first page with three cards and a Layout for each card to open.

A visitor can always leave a page. If it has no item that goes back or to the start, the Player shows its own **Back** and **Home** buttons. The screen returns to its first page after a minute without a tap, and asks "Are you still there?" ten seconds before. You can change both times.

**Page map** lists every Layout and playlist that visitors can reach and whether it's published. **Preview** runs the whole visit in Studio, including pages that you haven't published.

A playlist can also play until someone touches the screen and then open a Layout. When the visit ends, the playlist continues where it stopped.

## Let visitors use a Widget

Visitors can scroll a List, Table, Cards, Agenda, Menu Board, Square Menu or Directory Widget and select an item. **Create a details page** makes one page that serves every item in the Data Source, so a staff list needs one page for everyone on it.

- A menu that is too long for its zone shows a tab for each category. A tap on an item opens its full description and price.
- A Directory Widget gets a search field with an on-screen keyboard, and a button for each group.

The keyboard follows the screen's language. It isn't available in Bengali, Chinese or Hindi. While it's open, Tilecast takes no previews of the screen and pauses Watch live.

## See what visitors open

**Activity** > **Visitors** shows how many visits started, how long they lasted and which tap actions were used most. Tilecast records no touch positions and nothing that a visitor types.

## Test your touchscreen first

Touch Layouts work on Android, Edge, Windows and Browser Player in Tilecast 1.7. An older Player shows the same Layout and ignores taps. Taps do nothing on a Span video wall or on a screen in a Display Group.

We haven't qualified any touchscreen model yet. Select **Identify** for the screen in Studio, then touch each corner and the center. The Player draws a ring where each touch lands.

[Make a Layout respond to taps](/studio/touch-layouts/) · [Visitor reports in Activity](/operations/activity/)
