---
title: "Introducing the Tilecast documentation"
description: "A documentation site for the people who install and run Tilecast."
publishedAt: 2026-09-24T14:00:02Z
historical: true
category: announcement
topics: ["documentation"]
cover:
  image: "../../assets/news/introducing-the-tilecast-documentation.webp"
  alt: "Abstract artwork: three tiles stacked like pages, the front one outlined and filled with fine blue lines."
---

Until now, Tilecast's documentation was a folder of Markdown files in the repository. Most of it was written for the people building Tilecast: protocol contracts, architecture notes and deployment details. Someone setting up a few screens at a library had to read through the source tree to find out where to start.

The Tilecast documentation is now a website. It's written for the people who install and run Tilecast, and it's organized around what they're trying to do, such as installing the Server, pairing a display or building a playlist.

The first workflow pages describe common tasks from start to finish, instead of describing each page of Studio in turn. When you need the exact rules behind a feature, a page links to the engineering documentation that defines them.

The site is built with Astro and Starlight, and its source lives in the same repository as Tilecast. A change to a feature and the documentation for it can arrive in the same pull request. If something is wrong or missing, you can propose a fix the same way.

[Read the documentation](/getting-started/) · [Documentation source](https://github.com/gbyo/tilecast/tree/main/apps/docs)
