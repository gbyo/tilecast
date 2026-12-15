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

Tilecast can now back itself up on a schedule. Backups include the PostgreSQL database and media library. You choose how often backups run and how many to keep.

Owners manage backups in Studio under **Settings** > **Operations** > **Backup and restore**. From there you can start a backup, check that an archive is complete, download it, or restore it. Before a restore, Studio shows a plan of what will change. If the backup came from a different installation, Studio warns you before it replaces this installation's identity.

You can also create, verify and restore backups from the command line while the Server is stopped.

Keep at least one copy of your backups on another disk or computer.

[Read about backups](/administration/backups/)
