---
title: "Plugins that publish data for your screens"
description: "Plugins and installed packages publish feeds that you show in your own Widgets."
publishedAt: 2026-12-24T00:00:00Z
category: announcement
edition: "Tilecast 1.7"
topics: ["plugins", "widgets", "data-sources"]
cover:
  image: "../../assets/news/plugins-that-publish-data.webp"
  alt: "Abstract artwork: a large sun-yellow tile overlaps a column of three cobalt tiles, turning dark green where they meet."
---

In Tilecast 1.7, a plugin supplies data and you decide how it looks on screen. Room Sign publishes each room's meetings, Square Menu Board publishes menu items and prices, and [Bell Schedule, Now Serving and Planning Center](/news/bell-schedule-now-serving-and-planning-center/) publish their own data. An installed Marketplace package can publish its own data. Each set of data is a **feed**, and each feed is an ordinary Data Source.

## Show a feed in your own Widgets

Open the plugin's page and select **Create Widget** next to one of its Widgets. The new Widget starts connected to the plugin's feed when only one fits. You can create several Widgets from the same feed, each with its own settings, and add them to Playlists and Layouts like any other Widget. Plugin Widgets also appear in the Widget gallery with the plugin's name.

**Feeds** on a built-in plugin's page, or **Published data** on an installed package's page, shows when each feed last published, how many records it has and which Widgets use it. If a plugin stops publishing, the feed is marked late and **Content Health** reports it.

When a feed includes images, Tilecast downloads them over HTTPS and stores them for the plugin. They stay out of your Media library, and a screen receives an image only while a current record uses it.

## Packages that managed their own playlist

Some packages built for earlier Tilecast versions keep a playlist that only the package can change. A package update can move that data to a feed. **Review update** shows the affected Playlist and Widget, and after you confirm, the existing Widget, its Playlist and screen assignments keep working with the feed.

Package developers publish a feed with manifest version 6 and the `feeds.publish` service. The package template includes one.

[Data that plugins publish](/operations/plugins/#data-that-plugins-publish) · [Build an external package](/developers/external-packages/)
