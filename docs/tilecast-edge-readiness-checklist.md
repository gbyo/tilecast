# Tilecast Edge: production-readiness decision checklist

**Production decision (2026-11-30):** Edge is supported for dedicated
direct-display signage on the field-proven reference profile. The
[qualification ledger](tilecast-edge-qualification.md#production-qualification-2026-11-30)
records the maintainer's confirmation of sustained school production use
and the earlier physical screen evidence.

The evidence levels distinguish field use from a controlled test. Field
deployment does not imply every individual test passed.

- Software implemented: the code exists on main.
- Automated tests passed: the named suite ran green.
- Release artifact validated: a signed release installed and ran.
- Physical hardware validated: the qualification procedure ran on
  reference hardware.
- Field deployment validated: production screens ran the release.

## Update and rollback safety

| Item                                          | Evidence                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| Verified pre-update checkpoint                | Software implemented, tests passed (`tilecastd` checkpoint + updates suites) |
| Schema-advancing rollback restores playback   | Tests passed (harness); hardware and field pending                           |
| Ordinary rollback without onsite recovery     | Tests passed; hardware pending                                               |
| Signed release install and update on hardware | Controlled stock-artifact result not recorded                                |

## Remote operations

| Item                                | Evidence                                         |
| ----------------------------------- | ------------------------------------------------ |
| Preview transport hardening (#1376) | Implemented, CI green; hardware fidelity pending |
| Command delivery hardening (#1377)  | Implemented, CI green                            |
| Watch Live stall recovery (#1378)   | Implemented, CI green; encoder load pending      |

## Recovery

| Item                                   | Evidence                                      |
| -------------------------------------- | --------------------------------------------- |
| Supervisor persistence across restarts | Implemented, tests passed                     |
| No systemd latch into failed state     | Implemented, tests passed                     |
| Renderer crash matrix                  | Tests passed (Linux suites); hardware pending |

## Hardware qualification

Direct DRM/KMS output, ordinary signage playback, and reboot recovery
have field evidence on the school reference profile. The
[qualification ledger](tilecast-edge-qualification.md) records the scope.
Individual controlled tests, optional hardware features, additional
hardware classes, and the instrumented 24–72 h soak remain open where
no result is recorded.

## Diagnostics (no-SSH review)

Studio already surfaces: screen status, version, preview images with
failure states, Watch Live state, command results, display output
status, update states, and migration status. Gaps recorded as
follow-ups, not implemented here: a distinct renderer-unhealthy versus
offline indicator, the last preview failure reason on the screen page,
the last restart/recovery reason, and the last rollback reason with its
restore outcome. Any addition must reuse existing screens and follow
current UI conventions.

## Migration and installation

Verified against the existing migrate suites (16 tests) and systemd
migration tests: preflight, identity and binding preservation, verified
media import, offline compatibility, error descriptions, single-player
ownership, service transitions, reboot behavior, settlement rollback,
and recovery instructions. The October school record proves a physical
legacy import and reboot recovery; stock-release migration and induced
settlement rollback remain separate qualification tasks. Legacy binaries,
instructions, and compatibility code stay.

The signed Server bootstrap reuses the archive verifier and migration
service. The 2026-11-30 aarch64 real-systemd suite verified signed archive
installation, rejection of invalid signatures and corrupt archives,
failed import and rollback, accepted migration, and interrupted updates
and recovery. It used a release fixture and headless WPE. The stock
release and physical installation checks remain open.

## Requirements for Edge as the default Linux target

The maintainer approved Edge as the recommended Linux Player for new
dedicated screens based on the field qualification decision above.
The recommendation is scoped: choose a supported Stable release and
compatible hardware, pilot each distinct hardware class with the
intended content, and leave optional features unqualified until their
own evidence is recorded. A release must still pass its automated
release gates. Continue the signed-artifact, physical acceptance and
instrumented soak procedures to expand the supported profile.

Computers that must keep a graphical desktop session, or depend on
Legacy-only features, continue to use the AppImage Player.

## Requirements for discontinuing Linux Legacy

Production qualification is not the same as ending Legacy support.

The AppImage Player enters maintenance mode. Security, critical reliability,
and compatibility fixes remain in scope. Existing installations can keep
using the Player and its Server installer. Do not force a migration.

1. Record migration and settlement rollback with stock signed artifacts
   on the affected kiosk hardware classes.
2. Provide a supported path for installations that must retain their
   graphical desktop session and for other remaining compatibility gaps.
3. AirPlay-dependent screens have a documented path. Single-screen AirPlay
   is an opt-in Edge Beta while physical hardware qualification is pending.
   It is off by default (`beta_disabled`) and can be enabled per screen in
   Studio; do not present it as production-qualified until hardware evidence
   is recorded ([`tilecast-edge-airplay.md`](tilecast-edge-airplay.md) §12).
   Group sessions stay on the Electron Player.
4. Record the Server compatibility period for existing AppImage
   installations and give operators time to plan the change. Set an end
   date only after the migration and compatibility evidence is available.
5. Keep past artifacts, historical instructions, and Legacy state import
   available after active development ends.

Publish the transition announcement in Tilecast News after a Stable
release contains the bootstrap and a stock signed install and migration
have been verified. Explain the qualified hardware scope and the cases
that still need the AppImage Player.

## Current blockers

- To broader hardware support: the outstanding reference-device and
  optional-feature tests in the qualification ledger.
- To Legacy retirement: stock-artifact migration/rollback proof and a
  path for desktop-session and AirPlay-dependent screens.
