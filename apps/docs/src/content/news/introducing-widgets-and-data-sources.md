---
title: "Introducing Widgets and Data Sources"
description: "Separating the data a screen shows from the way it shows it."
publishedAt: 2026-07-16T18:52:05Z
historical: true
category: announcement
topics: ["widgets", "data-sources", "content"]
cover:
  image: "../../assets/news/introducing-widgets-and-data-sources.webp"
  alt: "Abstract artwork: a coral tile drawn in fine lines, with solid blue and pale blue tiles of different shapes overlapping its edge."
---

Until now, a Tilecast App did two jobs: it fetched information and it drew that information on screen. A weather App knew where its forecast came from and how to display it. That made it hard to show the same data a different way, or to use one connection on several screens.

We've split Apps into two parts. A Data Source provides data, such as a forecast, a table you keep up to date by hand, or a school's status for the day. A Widget displays content. Layouts arrange Widgets and media, and Playlists sequence them. One Data Source can now feed a ticker in the hallway and a table in the library.

The split arrives with a broad set of Widgets. Weather, Countdown, Metric, Cards, Spotlight, Stat Grid, Chart, Progress, Timeline and World Clock join the existing Ticker, Menu, List, Table and Agenda. Presets such as a leaderboard, a queue board and opening hours start you from a familiar arrangement. New Data Sources include Manual Table, MET Norway weather, transit, CAP alerts and air quality.

Widgets are described as data rather than written as code for each Player. The Server compiles each one into a presentation that the Player checks and draws natively, and Tilecast confirms that a screen's Player supports a Widget before sending it. Widget and Data Source definitions ship with each release, and Studio builds its galleries and settings forms from them. School Status, with a matching banner, is the first definition built this way.

The Layout preview in Studio now draws Widgets with live data. A clock shows the real time, and a QR code can be scanned before it reaches a screen.

[Widgets and data](/studio/widgets-and-data/) · [Data Sources](/data-sources/)
