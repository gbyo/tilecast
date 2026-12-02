# Managed Phase 5 qualification

This record tracks the Phase 5 requirements in the
[Managed ADR](adr/tilecast-managed.md#phases). Source inspection is not
qualification. Do not mark a test as passed until it runs.

| Requirement             | Implementation and existing evidence                                                                                                                                             | Remaining qualification                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Verified Server updates | Supervisor update transaction, release policy, TUF and provenance client, image and build checks. Unit tests reject unverified releases and incompatible builds.                 | Install two distinct signed test releases on a real host. Refuse a tampered release before changing the deployment.                           |
| Pre-update backup       | Server maintenance command, advisory lock, checksum verification and protected archive. Unit tests fail the backup before candidate activation.                                  | Measure the archive and verify the data and media on a real update.                                                                           |
| Restore-based rollback  | Durable transaction phases, recovery at startup, previous image retention and restore with the previous Server. Unit tests cover migration failure and interrupted transactions. | Fail a real candidate after a schema change. Verify the old schema, data, media and Player credentials after rollback.                        |
| Supervisor upgrades     | Independent systemd executor, package verification, retained package and health checks. Executor unit tests cover install failure and rollback.                                  | Install and roll back real packages on the supported Linux hosts. Confirm the Server and Players remain available.                            |
| Restic                  | Local, SFTP and HTTPS S3-compatible repositories, write-only credentials, copy, stage, check, retention and recovery material. Restic integration tests use real repositories.   | Exercise Supervisor archive replication and staging against a real installation. Test lost credentials, full repository and interrupted copy. |
| Repair                  | Durable job and transaction state, recovery action, issue model, Studio and local commands.                                                                                      | Interrupt the Supervisor and Docker Engine at update boundaries. Confirm restart and repair do not discard the recovery point.                |

## Additional checks

- Run the forward-only commit regression test. The durable final generation
  commits to candidate data before the fence is removed.
- Run the atomic outcome and transaction deletion test.
- Run the missing image digest regression test. Candidate verification now
  refuses missing or ambiguous image evidence.
- Test the package rollback with a post-install script that opens state.
- Test approved backup mounts under the installed systemd sandbox.
- Test that a failed offline restore does not start a Server with an
  inconsistent database or media volume.
- Test network and mail settings, permissions, password re-authentication,
  independent socket rate limits and refusal of arbitrary host commands.
- Test protected recovery points under retention and low disk space.
- Test both Owner and non-Owner Studio views, and Container installations.

## Real-host acceptance procedure

Use a disposable installation. Never inject failures into a production host.

1. Record the installed release digest, installation identity and a paired
   Player credential. Create a playlist and upload a media file. Record its
   checksum.
2. Install a compatible signed candidate. Verify that the pre-update archive
   passes verification and that the running release matches its signed digest.
   Check the playlist, media checksum, settings and Player manifest.
3. In a separate disposable installation, use a test candidate that fails
   readiness after its migration. Confirm that recovery restores the previous
   release, schema, media and identity. Check the original Player credential.
4. Repeat with an interruption before candidate activation, after migration
   and during commit. Inspect the durable job and the recovery point after
   restart. If rollback fails, confirm that unrelated host changes are refused.
5. Copy the archive to an approved repository. Run a full repository check,
   stage the snapshot and verify the resulting archive. Restore it on the
   same test installation and compare the data.
6. Install a verified Supervisor package. Repeat with a test package that
   fails the health check. Confirm that the executor restores the old package
   and reports the result.

Record the release versions, package and image digests, host distribution,
architecture, job results and test logs. The production TUF repository,
coordinated package releases, supported-host VM qualification and replacement
host adoption are separate release blockers. No production trust material is
necessary for a disposable test repository.
