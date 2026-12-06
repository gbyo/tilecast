---
title: "Building a more open extension ecosystem"
description: "Installable packages, a Plugin Store and a curated catalog for extensions built outside Tilecast."
publishedAt: 2026-10-07T17:08:16Z
historical: true
category: project-update
topics: ["plugins", "extensions"]
cover:
  image: "../../assets/news/building-a-more-open-extension-ecosystem.webp"
  alt: "Abstract artwork: a grid of empty outlined blue tiles, with one solid yellow tile arriving at its edge."
---

Bundled plugins ship with Tilecast and are reviewed with it. That works for the features we maintain, but anyone else who wants to extend Tilecast has to change Tilecast itself.

Developers can now distribute their own Tilecast packages through a container registry. Tilecast installs the exact build you chose and rolls back a failed installation.

A package can add a Widget you can preview in Studio or run background jobs on Tilecast Server. Player support for external Widgets was still in testing at this point.

The new Plugin Store in Studio shows your installed packages and has an **Explore** tab for the catalog. The catalog opened without any listings. Developers can submit a listing through a pull request.

[About the marketplace](/operations/marketplace/) · [Building external packages](/developers/external-packages/)
