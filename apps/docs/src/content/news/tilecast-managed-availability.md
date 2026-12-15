---
title: "Tilecast Managed is available"
description: "Install Tilecast on a dedicated Linux computer and manage the server from Studio."
publishedAt: 2026-12-05T00:00:00Z
draft: true
category: announcement
edition: "Tilecast 1.6"
topics: ["managed", "installation"]
cover:
  image: "../../assets/news/tilecast-managed-availability.webp"
  alt: "Abstract artwork: slanted bands in blue, pale blue and yellow stacked so they all start on one line."
---

Starting with Tilecast 1.6, you can install [Tilecast Managed](/news/introducing-tilecast-managed/) on supported Debian and Ubuntu computers.

The Tilecast Supervisor runs the installation on your computer. Use Studio for updates, backups, and routine maintenance.

## Running a server

The installer checks the host, prepares the services, and gives you a one-time code to finish setup in Studio. From there, you can choose how screens and staff reach the Server. That can mean staying on the local network, managing HTTPS with your own domain, or making Studio available remotely through an optional tunnel while local displays keep working.

Server updates verify signed release information and build provenance before installing a new image. Managed takes a backup first and returns to the previous version if an update fails to start. You can see system health, configure supported server settings, and keep encrypted off-site backup copies in a Restic repository you control. Recovery tools are available on the host even when Studio can't open.

## Choose the installation that fits

Check the [supported releases and hardware](/administration/managed/) before installing on a dedicated computer.

If you already run Tilecast with Docker Compose, you can keep doing that. That installation method is now called Tilecast Container and receives the same Server and Studio updates. Container also makes more sense for a shared application host, including a host managed by Portainer, CasaOS, Runtipi, or umbrelOS.

To move from Container to Managed, back up the server and follow the [migration instructions](/administration/managed/). Managed shows the plan before making changes and keeps your displays paired.

[Compare installation methods](/setup/installation-methods/) · [Install Tilecast Managed](/administration/managed/)
