# Desktop Wayland release gates

Status: **not production-qualified**. Dedicated direct-display Edge remains
recommended. Legacy is retired starting with Tilecast 1.6; existing X11
and unqualified Wayland installations retain compatibility, not support. Do not announce a desktop support expansion just because
the code is merged or the headless fixture succeeds.

## Release candidate record

Record the exact commit and signed artifact version, architecture, SHA-256,
verification key fingerprint, test date, operator, Linux/kernel/systemd
versions, compositor and WPE version, GPU/driver, monitor and output mode.
Attach sanitized status and journal evidence; never attach credentials,
private keys or the Player database.

| Gate                                    | Required result                                                                                                               | Status                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Rust migration and release tests        | Explicit profile, signed units, safe rollback, crash and reboot recovery, direct default                                      | Local tests pass; root-only assertions require CI          |
| Packaged systemd + headless Weston      | Real daemon presentation, lock/unlock, clean install, Legacy refusal, rollback and acceptance                                 | Prior test-signed evidence; new end-to-end lane pending CI |
| Stock signed archive                    | Actual published artifact and independently trusted public key; verify archive and inner manifest; do not substitute test key | Pending                                                    |
| GNOME Wayland                           | Physical display, clean install, migration, rollback, reboot, visibility and updates                                          | Pending                                                    |
| KDE Plasma Wayland                      | Same on a physical display                                                                                                    | Pending                                                    |
| Kiosk compositor (Weston or equivalent) | Same on a physical display; prove startup integration                                                                         | Pending                                                    |
| Release communication                   | Publish only the completed, explicitly tested configurations                                                                  | Held                                                       |

## Operator procedure

Use a spare display computer and test server. Keep a separate recovery
console or SSH connection and a current server backup. Work from a stock
artifact and a trusted Server caching that exact signed release as described
in the [packaging guide](../apps/edge/packaging/README.md).

1. Verify the stock signed archive and manifest, including the desktop units
   and connector. Check that `clean-install --help` and `migrate --help`
   accept explicit `--desktop USER` and reject a conflicting backend.
   Confirm that the default path still targets dedicated DRM. Record the
   artifact identity before testing.
2. On the clean host, log into the intended local Wayland account and run
   the reviewed bootstrap with `--check --desktop USER`, then
   `--desktop USER`. Test the release-file route on another clean host.
   Confirm the setup surface is physically visible, pairing succeeds,
   and the compositor and tty1 are not stopped.
3. Pair a Legacy pilot to the same server, then migrate it with
   `--migrate --kiosk KIOSK --desktop USER`. Verify the same screen ID,
   credential ownership, presentation, and unchanged Legacy files.
   Repeat with a locked session (preflight refusal); then interrupt the
   session during settlement (rollback). Check disabled and inactive
   Edge services and playback socket, restored Legacy unit state, and
   visible Legacy content after login. Retry the same explicit profile.
4. During accepted Edge operation, capture `tilecastctl --json status`
   after visible presentation, lock, unlock, logout, login, compositor
   restart, minimize/occlude, output hotplug, and output changes. Check
   evidence expires or clears where required; reconnection must produce
   new evidence, never stale playback claims. Verify fullscreen selection,
   scale, rotation, multiple outputs, audio, hardware/software decode,
   preview and Watch Live; test intended content on the actual display.
5. Exercise a signed update, session loss during the trial, interrupted
   installation/migration/update with a reboot, and rollback. Verify the
   listener cannot activate the wrong renderer before recovery.
6. Record pass/fail for each compositor and exact physical configuration.
   Do not infer physical visibility from headless Weston or a screenshot.
   Do not enable heartbeat or Activity playback claims for Wayland until
   the required visibility behavior is qualified. Approve the scope of
   the announcement only after the release owner reviews the evidence.

Automated lane: `apps/edge/ci/run-wayland-preflight-e2e.sh` (after
`run-migrate-e2e.sh` builds the test-signed inputs; see CI Edge). It uses
disposable systemd containers and headless Weston with a logind fixture.
It does not replace any physical or stock-release step.

## Historical desktop-support announcement draft — superseded

The following draft predates the 1.6 retirement decision. Do not publish it as current lifecycle policy. See the [retirement decision](tilecast-edge-readiness-checklist.md#tilecast-16-legacy-retirement-decision). Desktop support remains experimental until the gates above pass.

**Tilecast Edge: a safer path from Linux Legacy**

Tilecast Edge is our recommended Linux Player for dedicated signage.
It has already been running on our school screens, and new dedicated
installations should use Edge on supported hardware.

For installations that must retain a desktop, we are introducing an
explicit Wayland desktop profile for the configurations listed in the
release notes. It keeps the desktop session in place, checks the compositor
before changing players, and requires fresh presentation evidence before
accepting a migration. Your screen keeps its pairing, assignments, and
history; if migration cannot settle, the installer restores Legacy.

Dedicated Edge remains the default. For an existing Linux Legacy screen,
pilot one compatible screen first and review the migration instructions in
Studio. Desktop installation is an advanced, explicit choice, not an
automatic upgrade. Keep Legacy on X11 and desktop environments not listed
in the release compatibility notes. We are not setting a Legacy retirement
date. We will share a support timeline after the migration path is proven
for the deployments that depend on it.

[Install Edge](https://tilecast.org/edge/install/) ·
[Migrate a screen](https://tilecast.org/edge/migrate/)

Before publication, fill in the stock release version and tested compositor/
hardware combinations from the completed record, verify documentation URLs,
and remove this hold note. If gates are incomplete, communicate the work as
experimental rather than supported desktop playback.
