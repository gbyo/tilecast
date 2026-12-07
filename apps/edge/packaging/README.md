# Tilecast Edge packaging, installation and migration

This directory has the system integration files for Tilecast Edge. `tilecast-edge-migrate` installs them from a signed release and runs the one-way migration from the Electron Linux Player. `tilecast-edge-update` installs later releases (M10, section 4). The design and its guarantees are in [`docs/tilecast-edge-next.md`](../../../docs/tilecast-edge-next.md) (M7), and the root-operation reviews are [`docs/tilecast-edge-migration-threat-review.md`](../../../docs/tilecast-edge-migration-threat-review.md) and [`docs/tilecast-edge-update-threat-review.md`](../../../docs/tilecast-edge-update-threat-review.md).

> **Status.** M1 to M10 are merged. Edge plays server content, including synchronized groups (M6), and installs signed updates with provisional confirmation and automatic rollback (M10). Edge is production-qualified for the dedicated direct-display reference profile (Debian 13, Intel i915 DRM/KMS, HDMI) based on the [field qualification record](../../../docs/tilecast-edge-qualification.md). Additional graphics, Wayland deployment and physical update/rollback qualification remain open. Pilot your hardware and content before migrating production screens.

## Files

| File                                              | Installed as                             | Enabled                                                                                          |
| ------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `systemd/tilecast-edge.service`                   | `/etc/systemd/system/`                   | by the migrator, at the cutover                                                                  |
| `systemd/tilecast-renderer.service`               | `/etc/systemd/system/`                   | by the migrator, at the cutover                                                                  |
| `systemd/tilecast-edge-display-ownership.service` | `/etc/systemd/system/`                   | never (the direct-display renderer starts this oneshot)                                          |
| `systemd/tilecast-edge-migrate.service`           | `/etc/systemd/system/`                   | never (started by `migrate`)                                                                     |
| `systemd/tilecast-edge-migrate-recover.service`   | `/etc/systemd/system/`                   | only during a cutover                                                                            |
| `systemd/tilecast-edge-selftest.service`          | `/etc/systemd/system/`                   | never (a migration task)                                                                         |
| `systemd/tilecast-renderer-selftest.service`      | `/etc/systemd/system/`                   | never (a migration task)                                                                         |
| `systemd/tilecast-renderer-probe.service`         | `/etc/systemd/system/`                   | never (a migration task)                                                                         |
| `systemd/tilecast-edge-compat.service`            | `/etc/systemd/system/`                   | never (a migration task)                                                                         |
| `systemd/tilecast-edge-import.service`            | `/etc/systemd/system/`                   | never (a migration task)                                                                         |
| `systemd/tilecast-edge-update.socket`             | `/etc/systemd/system/`                   | by the migrator, at the cutover, with Edge                                                       |
| `systemd/tilecast-edge-update.service`            | `/etc/systemd/system/`                   | never (started by its socket)                                                                    |
| `systemd/tilecast-web-renderer.service`           | `/etc/systemd/system/`                   | by the migrator, at the cutover, with Edge                                                       |
| `tilecast-edge-update overrides`                  | (command)                                | prints the 0.2.0 field-workaround files that are present, unknown overrides and the last cleanup |
| `sysusers.d/tilecast-edge.conf`                   | `/usr/lib/sysusers.d/tilecast-edge.conf` |                                                                                                  |
| `tmpfiles.d/tilecast-edge.conf`                   | `/usr/lib/tmpfiles.d/tilecast-edge.conf` |                                                                                                  |
| `udev/70-tilecast-display.rules`                  | `/usr/lib/udev/rules.d/`                 |                                                                                                  |
| `modules-load.d/tilecast-edge.conf`               | `/usr/lib/modules-load.d/`               |                                                                                                  |
| `systemd-user/tilecast-session-bridge.service`    | `/etc/systemd/user/`                     | never (started by its path unit)                                                                 |
| `systemd-user/tilecast-session-bridge.path`       | `/etc/systemd/user/`                     | by `install`, for every user manager; `ConditionUser=tilecast` limits it to the tilecast account |

A release is installed under `/opt/tilecast-edge/<version>/`, and `/opt/tilecast-edge/current` is a symbolic link to the active version. The previous version directory stays in place. `tilecastd` never replaces its own binaries.

While an update is provisional, the helper also writes `tilecast-edge-update-guard.service` and `tilecast-edge-update-guard.timer` in `/etc/systemd/system/`. They are not part of any release, they run the previous release's helper, and the helper removes them when the update is confirmed or rolled back.

## Requirements

- The operating system packages in [`release/system-baseline.txt`](../release/system-baseline.txt) (Debian 13 package names), and the programs `bubblewrap` and `xdg-dbus-proxy`, which WebKit starts for its own sandbox. Everything else a binary of the release loads, including `libwpe-1.0.so.1`, is inside the release: `release/runtime_closure.py` carries it, and `release/run-closure-check.sh` fails the release if a library does not resolve on a clean Debian 13. The user namespaces that WebKit's sandbox needs must be allowed (the Debian default).
- Linux 5.6 or later (`openat2`), systemd 248 or later (`systemctl --machine=<user>@.host` and `StandardOutput=truncate:`). Debian 12 and later meet both.
- On a machine with the Electron player: the kiosk account's user manager runs at boot. The Electron player's installer turns on lingering for the account; if it is off, run `loginctl enable-linger <account>`.
- The screen's Tilecast Server is reachable during the migration. The import checks the installation identity before it keeps the credential.

## Accounts and boundaries

- `tilecastd` runs as the fixed `tilecast` account (`sysusers.d`). On a machine migrated from the Electron player the account can already exist as the kiosk login; `systemd-sysusers` leaves an existing account unchanged.
- The renderer runs as the same account in its own unit, which makes all of `/var/lib/tilecast-edge` inaccessible to it. It reads media only through daemon-granted capabilities on `/run/tilecast-edge/media.sock`.
- The remote web helper (M11) runs remote pages as the dedicated `tilecast-web` account in `tilecast-web-renderer.service` (`sysusers.d`, `tmpfiles.d`). Only the trusted renderer joins the `tilecast-web` group, so only it can reach the helper's control and frame sockets in `/run/tilecast-web`; the helper's website profiles stay `0700 tilecast-web`. Updates stop the helper before the renderer and daemon and start the daemon, then the helper, then the renderer. The design is in [`docs/tilecast-edge-remote-web-threat-review.md`](../../../docs/tilecast-edge-remote-web-threat-review.md).
- `tilecast-edge-migrate` runs as root when an operator starts it, at boot to finish an interrupted attempt, or before the direct-display renderer starts to repair accepted display ownership. It has no listener, sends nothing to the network and never reads the device credential.
- `tilecast-airplay` runs as the `tilecast-airplay` account (in no other group) only while `tilecastd` holds a connection to `tilecast-airplay.socket`. It refuses every peer that is not in `tilecast-edge.service`, and it starts only the release's `uxplay`. `tilecast-edge.service` pulls the socket in; nothing enables it. The design is in [`docs/tilecast-edge-airplay-threat-review.md`](../../../docs/tilecast-edge-airplay-threat-review.md).
- `tilecast-networkd` is the existing Presentation Network helper, unchanged, carried as `bin/tilecast-networkd` in the signed release and installed with the other units. It runs as root from the root-owned release tree and offers five validated NetworkManager operations on `tilecast-presentation-<uuid>` connections. Its socket, `/run/tilecast/networkd.sock`, is `root:tilecast-network 0660`. `sysusers.d` creates the `tilecast-network` group; only `tilecast-edge.service` joins it, through `SupplementaryGroups=`, and the renderer's unit hides `/run/tilecast`. `tilecast-edge.service` wants the unit and nothing enables it. Python 3 is a host prerequisite. NetworkManager and a Wi-Fi adapter are optional host prerequisites: the release never installs or enables NetworkManager, and without it Presentation Networks report as unsupported while signage and Ethernet-only AirPlay run. A running helper keeps the code it started with until it restarts, so restart it (`systemctl restart tilecast-networkd`) after an update that changes `bin/tilecast-networkd`; the next boot also does. The Server-published `install-presentation-network.sh` is for the Electron player only; Edge never runs it.
- `tilecast-edge-update` runs as root only when its socket starts it for a request from `tilecastd`, or as the update guard. It refuses every peer that is not in `tilecast-edge.service`, has no network, and cannot see the device credential's directory. The migration tasks (self-test, output probe, compatibility check, import) run as `tilecast` in their own units.

## 1. Verify and install the release

For a cached Stable release with the `install-archive` command, the
[Server bootstrap](../../docs/src/content/docs/edge/install.mdx) runs the
checks and calls the migrator. The migrator uses the same `edge-release`
archive verifier as the update helper. The procedure below also works when
the Server cannot provide a release.

A release is a directory tree with `tilecast-edge-release.json` (every file with its size, SHA-256 and mode) and `tilecast-edge-release.json.sig` (a detached signature under the pinned Player release policy: historical Ed25519 or ML-DSA-65 after the bridge). For a release archive, first verify the detached signature on the matching `tilecast-edge-update-<arch>.json` envelope with the command below and the independently trusted release key. Compare the archive's byte count and SHA-256 with `artifactSizeBytes` and `artifactSha256` in that signed envelope. Then unpack the verified archive as an ordinary user in an empty private directory.

The first installation cannot verify the migrator with itself. For a release at or below the pinned bridge version, verify the manifest first with OpenSSL and the published public key, [`apps/edge/release/tilecast-update-key.pem`](../release/tilecast-update-key.pem) (the same key as the server's `DefaultUpdateManifestPublicKey`):

```sh
openssl pkeyutl -verify -rawin -pubin -inkey tilecast-update-key.pem \
  -in tilecast-edge-release.json \
  -sigfile <(openssl base64 -d -A -in tilecast-edge-release.json.sig)
```

For a release above the pinned cutoff, use `tilecast-release-verify` built
from a separately trusted Tilecast checkout containing the official policy
(or the independently authenticated custom policy). Do not run a verifier
from the archive being verified:

```sh
tilecast-release-verify --manifest tilecast-edge-release.json \
  --signature tilecast-edge-release.json.sig --public-key tilecast-update-key.pem
```

Use the same verifier with the update envelope before unpacking the archive.
The Server's Debian 13 bootstrap verifies the envelope using system OpenSSL
and its pinned ML-DSA-65 policy, then checks the archive hash and length.

Compare the output of `sha256sum bin/tilecast-edge-migrate` with the
`sha256` in the signed manifest's entry for that exact path. Stop if the
digest differs. Then, as root:

```sh
./bin/tilecast-edge-migrate install --from .
```

`install` verifies the signature again, copies exactly the signed files (each one hashed while it is copied, never through a link), switches `current`, installs the units and system configuration, and runs `systemd-sysusers` and `systemd-tmpfiles`. It enables no system unit. It does turn lingering on for `tilecast` and enables the session bridge's path unit for that account's session; the bridge runs only while `tilecastd`'s socket exists. It applies the display udev rule and loads `i2c-dev` when it can, and otherwise prints a warning: both take effect at the next boot. See the [threat-boundary review](../../../docs/tilecast-edge-migration-threat-review.md) §3.4.1. A changed or missing file stops it before `current` changes. Installing the same release again changes nothing.

For a custom build signed with your own key, put the base64 public key in `/etc/tilecast-edge/release-signing-key` (owned by root, not writable by group or others).

## 2a. Migrate from the Electron player

As root:

```sh
/opt/tilecast-edge/current/bin/tilecast-edge-migrate migrate --kiosk KIOSK
```

`KIOSK` is the account that runs the Electron player (its `tilecast-player.service` user unit). The command starts `tilecast-edge-migrate.service` and prints its progress. An SSH disconnect stops only the progress output; the migration continues.

The migration follows the binding sequence. It stops at the first failure:

| Step | What happens                                                                                                                               | On failure  |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| 1    | Verify the installed release again: the signature, every file, nothing extra.                                                              | refused     |
| 2    | Check that the kiosk account, its user manager and the legacy unit exist, and that Edge is not enabled.                                    | refused     |
| 3    | Self-test: read the DRM outputs as `tilecast`, and run the real daemon and renderer on the built-in fixture until each item is proven.     | refused     |
| 4    | Check the legacy player's cached presentation against the installed capability profile, offline.                                           | refused     |
| 5    | Hold the migration lock. Hold Edge's commands (probation). Enable the boot recovery.                                                       | rolled back |
| 6    | Disable and stop the legacy unit, display manager and tty1 console; mask the DRM display manager. Confirm that no legacy process runs.     | rolled back |
| 7    | Leave the legacy AppImage, data and unit files where they are. Record their digests.                                                       |             |
| 8    | Copy the legacy state for the `tilecast` account and run `tilecastd import-legacy --refresh`. Remove the copy.                             | rolled back |
| 9    | Enable and start Edge.                                                                                                                     | rolled back |
| 10   | Settle: the server link, the renderer on DRM, the current presentation accepted with playback evidence and fresh progress, for 60 seconds. | rolled back |
| 11   | Accept: release Edge's commands, disable the boot recovery.                                                                                |             |

"Refused" means nothing was changed. "Rolled back" means: Edge is disabled and confirmed stopped, then the display session and the legacy unit are restored exactly as they were, and the legacy files are compared with their digests. The attempt's record, with the reason, is in `tilecast-edge-migrate status`.

On DRM hosts the mask applies to the actual display-manager unit, such as
`lightdm.service`, not its generic alias. Package configuration can restore
the alias after a disable. The migrator verifies the mask and inactive state
during settlement, and rolls back if the display manager returns. Rollback
removes the migration's mask and restores the original display session.

On accepted DRM installations, Edge 1.6.1 restores a missing persistent
mask before the renderer starts, including during update activation. The
service stops the display manager recorded at cutover. It does not change a
different display manager or a selected desktop profile. The migration and
Player state files remain unchanged. Inspect the result with
`journalctl -u tilecast-edge-display-ownership.service`.

A refusal or rollback names the layer that failed, and keeps at most 320 characters of what the machine said. Examples: `drm_probe_failed: exit status 127: error while loading shared libraries: ...` (the probe could not start), `self_test_failed: renderer_exited: signal 5: ...` (the renderer ended while the self-test host waited; the migrator stops at once, not after 120 s) and `self_test_failed: fixture_import_failed: ...`. The full list is in [`docs/records/edge/0.2.1-sandbox-review.md`](../../../docs/records/edge/0.2.1-sandbox-review.md) §6. The probe, the self-test host and the self-test renderer write standard error to `.err` files in `/run/tilecast-edge-migrate`, not to the journal. After acceptance, the stopped Electron player unit shows `disabled` and `inactive` (its `failed` state is cleared).

The self-test keeps its state in `/run/tilecast-edge-selftest` and uses a small content store of its own (16 MiB, no reserved free space), so a small `/run` does not fail it. The renderers set `HOME` and the `XDG_*` directories to their own `/var/cache` trees; the account's home, `/var/lib/tilecast-edge`, stays hidden from them.

Settlement has a deadline (`--settle-seconds`, default 600, from 120 to 3600). Some conditions roll back at once because waiting cannot help: a rejected credential, a presentation that the renderer cannot show, safe mode, or the legacy player running again.

A crash or power loss never accepts. After a crash of the migration service, its `ExecStopPost=` recovery rolls back at once. After a power loss during the cutover or settlement, `tilecast-edge-migrate-recover.service` rolls back at boot, before Edge or the display manager starts.

Exit code: 0 accepted, 1 refused or rolled back.

## 2b. Clean installation (no Electron player)

```sh
/opt/tilecast-edge/current/bin/tilecast-edge-migrate clean-install
```

The same self-test, then Edge is enabled and settles on its setup surface. If it cannot, Edge is disabled again and the display session is restored. Then pair the screen: type the server address on the setup surface, choose a server that LAN discovery found, or without a keyboard:

```sh
/opt/tilecast-edge/current/bin/tilecastctl pair https://signs.example.org
/opt/tilecast-edge/current/bin/tilecastctl status   # shows the code to approve
```

Approve the code in Studio.

## 3. The rollback window

Until the migration is accepted, an operator can roll back:

```sh
/opt/tilecast-edge/current/bin/tilecast-edge-migrate rollback
```

Acceptance ends the rollback window: `rollback` then refuses. The legacy player stays on disk, disabled. Removing it is a later maintenance action, not part of the cutover.

To migrate again after a rollback, run `migrate` again. The import runs with `--refresh`: executed command keys are only ever added, so a command that either player ran never runs again. While a migration settles, Edge runs no commands; they wait on the server for whichever player the migration leaves running.

## 4. Updates

After the migration or clean installation, Edge updates itself from the Tilecast Server. Upload the release in Studio (**Settings → Player Updates → Tilecast Edge**) or import it from GitHub, then deploy it to screens. See [`docs/player-updates.md`](../../../docs/player-updates.md).

An update goes through these steps:

1. `tilecastd` accepts the `install_player_update` command, checks the signed envelope (family, architecture, newer version, state schema), downloads the archive into its content store with resume, and verifies its size and SHA-256.
2. It asks the helper to **stage** the release. The helper copies the archive into its private directory while it hashes it, verifies the envelope, the inner manifest and every file, and installs `/opt/tilecast-edge/<version>/`. Nothing that runs changes.
3. **Activate**: the helper arms the guard, stops the renderer and then the daemon, installs the candidate's units and system files, switches `current` with one `rename(2)`, and starts the daemon and then the renderer. The candidate is provisional.
4. **Confirm**: the candidate daemon reconnects to the server and shows its presentation with fresh playback evidence. After 120 seconds of stable evidence it asks the helper to confirm, then reports success to the server. The helper disarms the guard and removes releases older than the previous one.
5. **Roll back**: a candidate that does not confirm in time, keeps restarting, or runs after a reboot is rolled back by the guard, which runs the previous release's helper. The previous units and `current` come back, the previous daemon starts, and it reports the failure to the server. The same deployment does not try the release again.

The updater reads system and user unit files from the signed candidate manifest. It installs new `tilecast-*` units in the same activation, applies the fixed sysusers and tmpfiles configuration, then reloads systemd before it starts Edge. Declare startup dependencies in the packaged units. Order new executable system services that can start during boot after `tilecast-edge-update-guard.service`. Passive socket units with default dependencies must not be ordered after the guard: their implicit ordering before `sockets.target` would create a cycle with the guard's dependency on D-Bus. Order the socket-activated service after the guard instead. The helper does not enable additional system or user units. On rollback it stops and removes unchanged candidate-only system units, removes unchanged candidate-only user unit files, and restores the previous release's system files. Accounts created by sysusers stay on the host.

The updater that is installed at the start of the update owns activation. A bootstrap release carries the manifest-driven updater in the format the fixed-list helper can read. Follow-up releases sign the bootstrap prerequisite, and Studio blocks their deployment to screens below that version. See the [release process](../../../docs/release-process.md#edge-system-unit-bootstrap). If a screen already runs a release whose units were skipped, its `tilecast-edge-migrate install --from <release>` can install the signed system files before you restart Edge.

The runtime package list must stay within `release/shipped-system-baseline.txt`. The release carries shared libraries outside that baseline. AirPlay uses the optional host `avahi-daemon` service for discovery and carries the DNS-SD compatibility library in the release.

To inspect or undo an update, as root:

```sh
/opt/tilecast-edge/current/bin/tilecast-edge-update status
/opt/tilecast-edge/current/bin/tilecast-edge-update rollback   # only while provisional
```

A candidate that migrated the state database to a schema the previous release cannot read is restored as a binary, but the previous daemon refuses the database and shows its recovery surface (`state_db_newer_schema`). A deployment cannot reach a daemon in recovery mode, so recovery is manual: install a fixed release with the same or a newer schema with `tilecast-edge-migrate install --from <release>` (section 1) and restart `tilecast-edge.service` and `tilecast-renderer.service`, or restore a copy of the database from before the update. The helper never changes the database. See [`docs/tilecast-edge-update-threat-review.md`](../../../docs/tilecast-edge-update-threat-review.md) §8.

## Output

The migrator defaults to DRM: the renderer owns the display on tty1 without a desktop session. The experimental Wayland mode is an explicit local choice, only with a signed release containing the full desktop profile:

```sh
sudo /opt/tilecast-edge/current/bin/tilecast-edge-migrate clean-install --desktop SIGNAGE
sudo /opt/tilecast-edge/current/bin/tilecast-edge-migrate migrate --kiosk KIOSK --desktop SIGNAGE
```

These are alternatives, not sequential steps. The existing graphical session must be active and unlocked. Specify `--seat` for a non-default seat. For migration, the Legacy account must already have lingering enabled. A refusal leaves Legacy running; rollback first stops the handoff listener and restores the original Legacy unit state without removing the desktop. Retry using the installed migrator with the same explicit profile. The root-owned autostart link is gated by the selected UID and playback listener enablement; the renderer is socket-activated, not enabled directly. See the [desktop design and qualification gates](../../../docs/tilecast-edge-desktop.md).

## Removing Edge

1. If the desktop profile is selected, first disable and stop `tilecast-renderer.socket`, then stop the connector in the selected user manager. Remove the installer-owned connector link and UID drop-in after stopping the services. For either profile, disable and stop the Edge daemon, web renderer, and update socket; stop the renderer (disable it only on direct-display installs).
2. Delete `/var/lib/tilecast-edge`, `/var/lib/tilecast-edge-migrate`, `/var/lib/tilecast-edge-update` and `/opt/tilecast-edge`, and the unit files listed above. Disable `tilecast-edge-update.socket` first.
3. Revoke or delete the screen in Studio if the machine will not play again.
