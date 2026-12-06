---
title: "Introducing Tilecast Managed"
description: "A new way to self-host Tilecast, with server setup, updates, backups, and recovery managed from Studio."
publishedAt: 2026-12-02T20:18:00Z
edition: "Tilecast 1.6"
topics: ["managed", "installation"]
cover:
  image: "../../assets/news/introducing-tilecast-managed.webp"
  alt: "Abstract artwork: long slanted bands in blue and pale blue stacked like a rack, with one coral band."
---

Tilecast started with old computers and displays at our school. We wanted to run signage on the hardware we had. Tilecast Managed keeps the server on your own computer and brings updates, backups, and recovery into Studio.

**Tilecast Managed** runs on a dedicated Debian or Ubuntu computer. The Tilecast Supervisor runs Tilecast Server and PostgreSQL on that machine.

## Manage the server in Studio

- Finish setup with a one-time code.
- Configure local discovery, HTTPS, or a Cloudflare Tunnel.
- Install signed server updates. Managed takes a backup first and can recover if an update fails.
- Make local backups or keep encrypted copies off-site.
- Check system health, storage, and diagnostics.

## If you already use Docker Compose

The existing Docker Compose installation is now called **Tilecast Container**. It's a good fit if you run other applications on the same computer or manage your own Compose files. Existing installations stay on Container unless you move them.

If you decide to move a compatible installation, Managed shows you the migration plan first and keeps your displays paired.

## Availability

We announced Managed ahead of the 1.6 release while we were still testing the installer. See the [installation methods](/setup/installation-methods/) for current availability or the [Managed guide](/administration/managed/) for supported hardware and setup. The [test results](https://github.com/gbyo/tilecast/blob/main/docs/tilecast-managed-phase7-qualification.md) are on GitHub.
