---
title: "Backing up Tilecast"
description: "Scheduled backups of the database, media and Player updates, with restore from Studio."
publishedAt: 2026-07-19T05:49:26Z
historical: true
category: announcement
topics: ["backups", "installation"]
cover:
  image: "../../assets/news/backing-up-tilecast.webp"
  alt: "Abstract artwork: a solid cobalt tile with a pale blue copy behind it and an outlined copy behind that."
---

A self-hosted signage server is only as dependable as its last backup. If a disk fails or an upgrade goes wrong, you need the content, the screens and the settings back, not only the database.

Tilecast can now back itself up on a schedule. Each backup includes the PostgreSQL database, the media library and the stored Player updates, so a restored installation can serve the same content to the same screens. You choose how often backups run and how many to keep.

Owners manage backups in Studio under **Settings** > **Operations** > **Backup and restore**. From there you can start a backup, check that an archive is complete, download it, or restore it. Before a restore, Studio shows a plan of what will change. If the backup came from a different installation, Studio warns you before it replaces this installation's identity.

The same tasks are available from the command line while the Server is stopped: create, verify and restore. That matters most on the day the Server won't start.

Keep at least one copy of your backups somewhere other than the Server's own disk. A backup on the same disk won't help if that disk fails.

[Read about backups](/administration/backups/)
