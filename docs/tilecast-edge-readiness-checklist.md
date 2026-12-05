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

## Tilecast 1.6 Legacy retirement decision

The maintainer has elected to retire the Electron Linux Player starting with
Tilecast 1.6. This supersedes the maintenance-mode policy. It does not broaden
Edge hardware qualification or certify a missing feature.

- Stop publishing new Legacy releases and remove Legacy from installation
  recommendations and the Add screen wizard. The Server's old installer is
  recovery-only and refuses new installations and account creation.
- Keep existing pairing credentials, release-family targeting, historical
  signed assets, Server compatibility, import, and rollback. No automatic
  migration, credential revocation, or removal of installed files occurs.
- The retired Player receives no new maintenance or security releases.
  There is no scheduled Server protocol cutoff.
- The Wayland desktop profile remains experimental. Edge does not support X11
  or Display Group AirPlay. Operators with these requirements must plan a
  compatible replacement before migrating. They can temporarily retain an
  existing installation at their own risk.
- Keep qualification results unchanged. Stock signed-artifact migration and
  induced rollback, wider hardware coverage, and physical desktop and AirPlay
  tests remain open.

The public retirement notice and recovery guide describe these limitations.
