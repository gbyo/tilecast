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

Running your own digital signage server should not mean spending your time maintaining it. Tilecast began as a way to bring old school displays back into use, and it remains free, open source, and self-hosted. With Tilecast 1.6, we're preparing a new installation method for people who want to run Tilecast without managing a Docker Compose project themselves.

**Tilecast Managed** runs on a dedicated Debian or Ubuntu computer. A local system service, the Tilecast Supervisor, manages Tilecast Server and PostgreSQL on the computer you control. There is no hosted Tilecast control plane or new subscription.

## Manage the server in Studio

Managed brings more of the work of running a server into Studio:

- Guided installation and setup, with a one-time code to protect initial access.
- Network configuration, including local discovery, HTTPS, and an optional Cloudflare Tunnel.
- Signed server updates with a pre-update backup and recovery when an update fails.
- Local backups and optional encrypted copies to off-site storage.
- System health, storage, diagnostics, and recovery tools.

The Supervisor runs on your own host. The same Tilecast Server, Studio, content model, and Players are used with either installation method.

## Your existing installation is still supported

The current Docker Compose installation method is now called **Tilecast Container**. It remains available for people who prefer to manage their own infrastructure or run Tilecast alongside other applications. Existing installations do not switch automatically.

Managed also includes an adoption workflow designed to move a compatible Container installation without re-pairing displays. It shows the migration plan before making changes.

## Availability

Tilecast Managed is planned for Tilecast 1.6.0. At the time of this announcement, it is undergoing release qualification, including production signing, installation, updates, rollback, and recovery. Tilecast Container remains the installation method to use until that work is complete. The Managed installer will become available on qualified hosts after the release passes its checks.

Development builds have passed 25 tests each on Debian 12, Debian 13, Ubuntu 22.04, and Ubuntu 24.04 ARM64 virtual machines, including installation and reboot recovery. Testing on x86-64 and qualification of the signed release are still pending. The [qualification record](https://github.com/gbyo/tilecast/blob/main/docs/tilecast-managed-phase7-qualification.md) details what's been tested and what remains.

[Compare installation methods](/setup/installation-methods/) or [read the Tilecast Managed guide](/administration/managed/) for the current availability and supported hosts. Follow [Tilecast releases](https://github.com/gbyo/tilecast/releases) for downloads.
