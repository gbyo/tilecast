---
name: tilecast-deployment-debug
description: Diagnose self-hosted Tilecast Server deployment, Docker Compose, startup and readiness, network discovery, media disk usage, backups, restore problems, and upgrades.
---

# Diagnose a self-hosted installation

Read [Deployment](../../../docs/deployment.md), [Troubleshooting](../../../docs/troubleshooting.md), and the public [Backup and restore guide](../../../apps/docs/src/content/docs/administration/backups.mdx). Check the running Server's version/channel/commit and current code before relying on historical deployment notes.

1. Establish whether this is Tilecast Container or Supervisor-owned Tilecast Managed, the image and Compose configuration, network topology, install identity, and recent changes. Read [Managed](../../../docs/tilecast-managed.md) and use `tilecast-managed` for Supervisor-owned state; do not repair it by independently editing its Compose resources. Keep the operator's environment separate from a development or Demo Mode installation. Check the current installer and host support, not a past release's availability notice.
2. Request or inspect read-only evidence first: service and readiness status, recent bounded logs, image and volume sizes, filesystem free space/inodes, configuration with secrets redacted, and connectivity from the relevant Player/Studio. Distinguish build cache, images, container logs, database, media originals/variants, temporary uploads and backup archives; do not assume all Docker usage is reclaimable.
3. Trace startup through config, database/migrations, media root and tools, binding, public URL, reverse proxy/TLS and optional LAN discovery. For phone setup, trace the relay delivery separately from the Player's direct Server connection and identity check; see [Phone setup](../../../docs/phone-setup.md). Preserve manual URL entry and the documented HTTPS/local-HTTP policy. Never expose PostgreSQL or downgrade credential transport as a workaround.
4. For storage or backups, inspect `apps/server/internal/media/`, `apps/server/internal/backup/` and the backup contract before recommending cleanup. Distinguish referenced files from transient or orphaned data, and protect database/media consistency and external encryption keys. Treat backup archives as secrets.
5. Prefer supported retention, verified backups and application recovery tools. Never delete media, prune volumes, restore a live database, change bind settings or recreate an installation as a diagnostic step. Test a proposed repair on a disposable installation before proposing destructive recovery with an explicit rollback plan.

Report the measured cause, safe next action, expected effect, and any evidence still needed. Do not imply that a running user's server has been changed unless an authorized action actually succeeded.
