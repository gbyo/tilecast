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

When we [introduced Tilecast Managed](/news/introducing-tilecast-managed/), the idea was to make it possible to run your own Tilecast Server without becoming the person who maintains a Docker Compose project. Tilecast Managed is now available on qualified hosts, starting with Tilecast 1.6.

You still own the computer, the database, and the media. Managed is not a service that Tilecast hosts for you. A local system service called the Tilecast Supervisor manages the installation on your computer, and Studio gives you a place to do the day-to-day maintenance.

## Running a server

The installer checks the host, prepares the services, and gives you a one-time code to finish setup in Studio. From there, you can choose how screens and staff reach the Server. That can mean staying on the local network, managing HTTPS with your own domain, or making Studio available remotely through an optional tunnel while local displays keep working.

Server updates verify signed release information and build provenance before installing a new image. Managed takes a backup first and returns to the previous version if an update fails to start. You can see system health, configure supported server settings, and keep encrypted off-site backup copies in a Restic repository you control. Recovery tools are available on the host even when Studio can't open.

## Choose the installation that fits

Managed is meant for a dedicated Debian or Ubuntu host. Check the [current platform requirements and availability](/administration/managed/) before choosing your computer. We only offer the public installer for a release and host configurations covered by qualification.

If you already run Tilecast with Docker Compose, you can keep doing that. That installation method is now called Tilecast Container and receives the same Server and Studio updates. Container also makes more sense for a shared application host, including a host managed by Portainer, CasaOS, Runtipi, or umbrelOS.

If you decide to move a compatible Container installation to Managed, the adoption workflow shows the plan before making changes and preserves your installation identity, so you don't have to pair your displays again. Back up the installation and follow the [adoption instructions](/administration/managed/) rather than installing over an existing server.

[Compare installation methods](/setup/installation-methods/) · [Install Tilecast Managed](/administration/managed/)
