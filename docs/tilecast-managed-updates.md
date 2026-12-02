# Managed updates and backups

This procedure applies to Tilecast Managed. Tilecast Container uses its
existing update and backup procedures. Managed is in development. Production
release trust and host qualification are not complete. See the
[engineering contract](tilecast-managed.md) and
[release trust](tilecast-managed-release-trust.md).

## Install a Server update

1. Open Settings, System, Updates in Studio as an Owner.
2. Check for updates. Select the Stable or Beta channel in the release
   channel settings. A version pin limits which release Tilecast offers.
   Automatic checks run every six hours. They do not install updates.
3. Select Review update. Read the compatibility and host checks. If a check
   fails, correct the reported condition before you start an update.
4. Enter your current account password. Select Install update.
5. Keep the host powered on until the job finishes. Studio can lose its
   connection while the Server restarts. The Supervisor continues the job.

The Supervisor downloads the approved images before it stops the Server.
It stops the Server to create and verify a consistent database and media
archive. It stores a protected copy outside the Server data volume. The
candidate Server starts with a maintenance fence that prevents administrative
changes and background work. Tilecast checks its health and identity before
it removes the fence. Players can continue to play downloaded content during
the outage. New content and commands need a connection to the Server.

If the candidate fails before the commit decision, the Supervisor restores
the previous release and the recovery point. Reports from Players during
the update can be lost. After the commit decision, recovery completes the
new release without restoring the old data. Do not start a different
update if recovery is incomplete.

On the host, use these commands when Studio is not available:

```sh
sudo tilecast-admin update status
sudo tilecast-admin update check
sudo tilecast-admin update plan
sudo tilecast-admin backup recovery-points
sudo tilecast-admin doctor
```

To install a specific offered version, run
`sudo tilecast-admin update install VERSION`. Replace `VERSION` with the
version in the update plan. If recovery fails, correct the reported issue.
Run `sudo tilecast-admin update recover` to retry recovery. Do not remove
the old image, the archive, or the protected recovery point.

## Update the Supervisor

The Supervisor has a separate update operation. It checks the package
against signed release metadata and keeps the installed package for rollback.
The Server does not need to stop for a Supervisor package update.

In Studio, open System Updates. Enter your current password in the Supervisor
section and start the update if a package is available. On the host, use
`sudo tilecast-admin supervisor-update status` and
`sudo tilecast-admin supervisor-update install VERSION`.

If the update fails, examine the result and run
`sudo journalctl -u tilecast-supervisor-update.service`. Do not install an
unverified package to bypass recovery.

## Backups on the host

A local backup does not protect against the loss of the host. Use off-site
copies on a different disk or at a different site.

The host commands work without Studio. PostgreSQL and the Docker Engine
must be available. A backup or restore stops the Server for the operation.

```sh
sudo tilecast-admin backup create
sudo tilecast-admin backup list
sudo tilecast-admin backup verify ARCHIVE
sudo tilecast-admin backup restore ARCHIVE --plan
```

Replace `ARCHIVE` with the archive file name in the list. Review the restore
plan. A restore replaces the current database and media with the archive.
Changes made after that archive can be lost. To apply the restore, run
`sudo tilecast-admin backup restore ARCHIVE` and confirm the operation.
The Supervisor does not force a restore from another installation.
If the restore outcome is unknown, the Server stays stopped. The Supervisor
keeps the recovery record across restarts. Run `sudo tilecast-admin repair`.
Repair starts the Server only after the offline recovery command succeeds.

## Off-site copies

Install Restic version 0.16 or later on the host. For SFTP, install the
OpenSSH client. Open the Backups panel in Studio and set up off-site copies.

- For a local destination, mount the separate disk first. A local
  administrator must approve its directory with
  `sudo tilecast-admin backup root approve DIRECTORY`.
  The packaged service permits writes to the optional dedicated mount
  `/mnt/tilecast-backups`. Mount it before the Supervisor starts.
  For a different directory, use `sudo systemctl edit tilecast-supervisor`
  to add a drop-in with `[Service]` and `ReadWritePaths=/absolute/backup/path`.
  Use the exact mounted directory, not its parent or the file system root.
  Restart the Supervisor before approving the directory. Approval tests
  write access inside the service sandbox. Keep `ProtectSystem=strict`.
- For SFTP, authorize the Supervisor public key on the backup server.
  Compare the displayed host-key fingerprint with the value from the
  backup server administrator before you confirm it.
- For S3-compatible storage, use an HTTPS endpoint and credentials for the
  backup repository.

Keep the repository password in a secure place outside the Tilecast host.
The Supervisor does not return saved credentials. Choose a retention policy
and enable automatic copies if necessary. Copy a verified archive to test
the destination. A same-disk warning means the copy does not protect against
disk failure.

A destination change keeps the previous credentials in the root-only
recovery record `offsite_transaction` until the new destination is stored.
If the Supervisor stops before that point, the next start restores the
previous credentials. The previous destination continues to operate.

Use these commands to examine and check the repository:

```sh
sudo tilecast-admin backup offsite status
sudo tilecast-admin backup offsite snapshots
sudo tilecast-admin backup offsite check
sudo tilecast-admin backup offsite check --full
```

A full check reads all data in the repository. It can use much more time and
network traffic than a structure check.

## Recover an off-site archive

1. Make sure the repository is available and its password is correct.
2. In Studio, show off-site copies and select Download to backup list for the
   correct snapshot. On the host, run
   `sudo tilecast-admin backup offsite stage SNAPSHOT_ID`.
3. Verify the staged archive and review its restore plan. Staging does not
   restore the database.
4. Restore the archive only after you confirm its installation identity and
   contents.

The Supervisor copies a staged archive into the Server backup root with the
name `ARCHIVE.partial`. The backup catalog ignores that name. When the Server
image lists the `archive-finalize` maintenance feature, the Server runs
`backup verify --finalize --register` on the copy. The command renames the
copy to the archive name only after every checksum passes, and adds the
archive to the catalog as verified. An interrupted copy thus never replaces
an archive. The Supervisor uses the same rename for the protected copy of
an update recovery point, without `--register`. A Server image without the
feature receives the archive name and a separate verification, as in
earlier releases.

The off-site repository also contains encrypted recovery material with
deployment settings and the Presentation Network key. Keep this repository
and its password private. SMTP passwords and Cloudflare Tunnel tokens must
be entered again if they are lost.

Restoration to a different installation and guided recovery on a replacement
host belong to Phase 6. Do not treat the current same-installation restore
as a qualified replacement-host disaster recovery procedure.
