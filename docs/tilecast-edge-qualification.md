# Tilecast Edge: hardware qualification procedure

CI cannot operate HDMI displays, TVs, Wi-Fi adapters, or CEC/DDC
hardware. This ledger records the production qualification decision and
the procedure for expanding its scope. Do not mark an individual test
passed because its software adapter exists.

## Production qualification (2026-11-30)

**Decision:** Tilecast Edge is a supported production Linux Player for
dedicated, direct-display deployments on the field-proven reference
profile: Debian 13, Intel i915 DRM/KMS graphics, and HDMI output. Edge is
the recommended Player for new dedicated Linux screens on compatible
hardware. At the time of this decision, existing AppImage installations
remained supported. The [Tilecast 1.6 retirement decision](tilecast-edge-readiness-checklist.md#tilecast-16-legacy-retirement-decision) supersedes that policy.

Evidence:

- The [October field record](records/edge/0.2.1-sandbox-review.md#8-qualification-record)
  documents Edge 0.2.0 on a real school screen (Debian 13, systemd 257,
  Intel i915, HDMI at 1920×1080 and 60 Hz). Legacy import, a healthy DRM
  renderer, server reconnection, playback evidence, and reboot recovery
  were observed. That early release needed a field workaround.
- On 2026-11-30 the project maintainer confirmed sustained use of Edge on
  school production screens over the preceding months. This is field
  deployment evidence for ordinary signage operation, not a claim of
  uninterrupted uptime or a controlled test of every scenario below.

The decision accepts this field experience as the production-readiness
basis for the reference profile. It does not retroactively qualify each
historical release or assert that every individual acceptance test ran.
Use a signed Stable release and test the intended content and restart
behavior on a pilot screen before expanding a deployment.

| Area                       | Recorded evidence                                                                         | Remaining qualification                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Direct display             | Field-proven Intel i915 DRM/KMS, HDMI, 1080p60                                            | Other graphics, outputs, resolutions and rotation                                                     |
| Ordinary signage           | Maintainer-confirmed sustained school production use; playback evidence in October record | Controlled mixed-content, codec, audio and resource-use measurements                                  |
| Migration and boot         | Successful legacy import and recovery after reboot in the October record                  | Stock signed-artifact migration and induced settlement rollback on each reference class               |
| Updates and recovery       | Automated systemd and rollback tests                                                      | Physical signed-update, power-loss and rollback variants                                              |
| Optional hardware features | Software and automated evidence where documented                                          | CEC, DDC/CI, Wi-Fi, synchronized/rotated walls, remote-web audio and hardware-specific capture/encode |
| Extended qualification     | Not implied by the production decision                                                    | ARM64 boards, other distributions, desktop Wayland deployment and instrumented 24–72 h soak           |
| AirPlay                    | Single-screen opt-in Beta; automated tests                                                | Physical sender qualification; group AirPlay is not supported                                         |

The remaining rows are an ongoing hardware and feature qualification
backlog, not a blanket preview designation for Edge. See the
[readiness checklist](tilecast-edge-readiness-checklist.md) for the
default-install and Legacy retirement policies.

## Desktop Wayland qualification — pending

The experimental profile does not change the production decision above.
The test-signed daemon evidence for presentation, lock and unlock is
software evidence only. The desktop installation/migration path must
pass the systemd CI lane and the separate [desktop release checklist](tilecast-edge-desktop-release-checklist.md),
including physical compositor and stock signed-artifact verification,
before any supported desktop configuration is announced. Continue
recommending dedicated Edge or Legacy for unqualified desktops.

## Qualification procedure

Reference hardware (minimum set):

- x86-64 Mini PC with Intel iGPU, 8 GB RAM, 64 GB SSD, Ethernet and Wi-Fi
- ARM64 board with VideoCore/Mali class GPU, 4 GB RAM, 32 GB storage
- one consumer TV with HDMI-CEC and one commercial display with DDC/CI
- one display with analog or HDMI audio output for soundtrack checks

Install the release under test with the default DRM deployment (no
desktop environment). Pair each screen to a qualification server and
record the release version, board, kernel, and display model for every
result.

## 1. Display output

| Check                          | Pass rule                                   |
| ------------------------------ | ------------------------------------------- |
| Cold boot to first content     | Content on screen without login or desktop  |
| Hotplug while playing          | Playback resumes on the display within 30 s |
| Unsupported mode or no display | Explicit status surface, no crash loop      |
| Rotation 90/270                | Layout fills the panel, no clipping         |

## 2. Media

Load one playlist with images, H.264 video (720p, 1080p), transitions,
a Website item, a YouTube item, and one multi-zone layout with two
videos. Then check:

| Check                    | Pass rule                                       |
| ------------------------ | ----------------------------------------------- |
| Images and transitions   | No tearing, no stuck frames over 50 transitions |
| H.264 720p/1080p         | Plays without sustained frame drops             |
| Software decode fallback | Plays when hardware decode is unavailable       |
| Unmuted video soundtrack | Audible output, volume follows DDC volume       |
| Website item             | Renders and refreshes, no helper crash          |
| YouTube item             | Plays with audio for 5 minutes                  |
| Remote web Widget        | Frame updates within 2 s of source change       |
| Long playback            | 24 h without a renderer restart                 |

Watch `tilecastctl status` renderer restarts and the daemon log for
`renderer recovery` events during the run.

## 3. Remote web helper

| Check              | Pass rule                                          |
| ------------------ | -------------------------------------------------- |
| GPU-backed frames  | Frames arrive, no CPU-only fallback warning        |
| Stall and recovery | A hung page recovers without daemon restart        |
| Audio routing      | Page audio reaches the display output              |
| Resource use       | Helper RSS stays under 512 MB for 24 h             |
| Sandbox            | Helper has no credential, state, or content socket |

## 4. Display control

| Check                      | Pass rule                                       |
| -------------------------- | ----------------------------------------------- |
| CEC power on/off/input     | Command succeeds on the reference TV            |
| DDC brightness/volume/mute | Readback confirms each change                   |
| Readback accuracy          | `tilecastctl status` matches the physical state |
| Unsupported adapter        | Command reports unsupported, no crash           |
| Active hours               | Display sleeps and wakes on schedule            |

## 5. Network

| Check                             | Pass rule                            |
| --------------------------------- | ------------------------------------ |
| Presentation Network provisioning | Client joins, captive portal works   |
| Wi-Fi authentication and recovery | Reconnects after AP reboot           |
| Ethernet default route            | Provisioning never breaks the uplink |

## 6. Span and synchronized groups

Use two or more physical players and one rotated panel.

| Check                      | Pass rule                                     |
| -------------------------- | --------------------------------------------- |
| Group playback alignment   | Transitions within 500 ms across members      |
| Group transitions          | Takeover and return stay aligned              |
| Rotated panel              | Span viewport covers the rotated panel        |
| Restart one member         | Rejoins the group without operator action     |
| Network loss on one member | Offline playback continues, rejoins on return |

## 7. Power and updates on hardware

| Check                                 | Pass rule                               |
| ------------------------------------- | --------------------------------------- |
| Power loss during playback            | Content resumes unattended after boot   |
| Power loss during provisional update  | Guard rolls back, playback resumes      |
| Schema-advancing update then rollback | Previous release restores playback      |
| Migration from Legacy                 | Identity, binding, and media carry over |
| Migration rollback                    | Legacy player resumes during settlement |

## 8. Soak

Run `scripts/ci/edge-soak.sh` against the qualification server for
24-72 h with the media playlist, intermittent network loss, remote
commands, Studio monitoring, one update and rollback, and induced
renderer crashes. Track process RSS and CPU, renderer and helper
restart counts, playback evidence continuity, preview freshness, Watch
Live recovery, and reconnection. Acceptable: zero unattended playback
stops, zero unmanaged restarts, bounded memory growth, and continuous
proof-of-play evidence. The soak has not run yet.
