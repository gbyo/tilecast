---
title: "Introducing Mosaic"
description: "Optional reporting that helps us understand how Tilecast is used and how well it runs."
publishedAt: 2026-11-30
historical: true
category: announcement
topics: ["privacy", "reliability"]
cover:
  image: "../../assets/news/introducing-mosaic.webp"
  alt: "Abstract artwork: small blue, pale blue and mint tiles scattered on the left settle into an ordered block on the right."
---

We build Tilecast without knowing much about how it's used. We don't know how many installations there are, which Players are most common, or which features nobody uses. Self-hosted software usually keeps that to itself, and Tilecast always has.

Mosaic is an optional way to share some of it with the project. It's off until an administrator turns it on, and Tilecast works the same either way.

There are three kinds of report. Installation statistics cover versions, platforms and screen counts. Reliability and performance reports cover how playback and updates are going. Feature usage counts which parts of Tilecast are in use. Installation statistics are required for the other two, and you choose each one separately in **Settings** > **System**.

Studio shows you the exact report the Server would send. The Server sends one signed report a day, and Players never contact Mosaic directly.

Mosaic collects 82 named metrics from an allowlist. It doesn't collect personal information, credentials, content, screen names or network addresses. Reports are pseudonymous rather than anonymous: they carry a randomly generated identifier so reports from one installation can be grouped. You can stop sharing at any time and ask for your installation's reports to be deleted.

Mosaic's public statistics are aggregated across installations. A figure that too few installations contribute to is suppressed, so it can't point to any one of them.

[Read our privacy information](/privacy/#mosaic-reporting)
