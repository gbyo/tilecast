# Plugin Player reports, audio cues, and serial devices

This document is the contract for the Phase 5 Player services of
[Plugin Model V3](adr/plugin-model-v3.md): `player.report@1`,
`player.audio.cue@1`, and `player.serial@1`. It also records the fast-path
measurement. [Plugin API v2](plugin-api-v2.md#services) has the service
vocabulary.

## `player.report@1`

A report goes from the Player part of a plugin to the Server part of the
same plugin. Use it for the gateway pattern: one Player reads a local
device, such as a scoreboard console. It sends the decoded values. The
Server part writes plugin state, and the other screens receive that state.

The execution of the service is `both`. The Shared Runtime part and a native
contribution can request it.

### Player side

| Part             | Owner                                                   | Behavior                                                                                                 |
| ---------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Runtime provider | `packages/player-runtime/src/plugins/report-service.ts` | `send(report)` accepts one plain JSON object of at most 2 KiB. It allows 60 reports in each 60 seconds.  |
| Runtime message  | `packages/player-runtime/src/host/contract.ts`          | `{"type": "plugin-report", "plugin", "report"}`. The binding sets `plugin`.                              |
| Native handle    | `crates/player-core/src/native_host.rs`                 | `NativeContext::reports()` speaks only for the plugin of the contribution, and only while it is active.  |
| Queue and sender | `crates/player-core/src/plugin_reports.rs`              | One queue of at most 32 reports. A full queue refuses a new report. One task sends the reports in order. |
| Server client    | `crates/player-client/src/client.rs`                    | `POST /api/v1/player/plugins/{pluginId}/reports` on the device credential.                               |

Rules:

- Delivery from the Player is at most once. The Player stores no report.
  A transport failure retries a report 3 times, with a backoff that starts
  at 2 seconds. Any answer from the Server ends the attempts.
- A report the Server refuses, or that the Player cannot send, is dropped
  and counted.
- Write a value that must survive a restart as plugin state on the Server.
  A report is never the only copy of state.

### Host support

A Player reports `player.report@1` only when the Runtime part and the
native part both work.

| Host                                      | Runtime reports       | Native reports | Reports the capability |
| ----------------------------------------- | --------------------- | -------------- | ---------------------- |
| Windows and macOS (`crates/webview-host`) | Yes                   | Yes            | Yes                    |
| Linux Edge (`tilecastd`)                  | No (no WPE IPC event) | Yes            | No                     |
| Android                                   | No (no bridge route)  | Yes            | No                     |
| Browser Player                            | No                    | Not applicable | No                     |

A native contribution on Edge or Android receives a report handle when its
descriptor requests `player.report@1`. For a plugin without native
contributions, the Server sends no state to a Player that does not report
every required service. A plugin with a native contribution receives its
state, and the native host checks the services of the contribution.

### Server side

`POST /api/v1/player/plugins/{pluginId}/reports` takes a device credential.
The handler is thin. `plugins.Service.AcceptPlayerReport` makes these checks
in this sequence:

1. The plugin uses Plugin Manifest API 3, requests `player.report@1`, and
   implements `PlayerReportHandler`.
2. The body is one JSON object of at most 2 KiB after compaction.
3. The limit for each plugin and screen allows 60 reports in each minute.
4. The screen holds current state of the plugin. The Server projects the
   state of the plugin for the screen. It keeps a positive answer for 30
   seconds.
5. The plugin has fewer than 1,000 reports that wait for delivery.

The Server then puts the report in the delivery engine as kind
`player_report`. The subject is the screen ID, so the reports of one screen
arrive in sequence. The delivery engine calls `HandlePlayerReport` and
retries a failed call. The report has no table of its own.

| Answer | Code                         | Meaning                                                                  |
| ------ | ---------------------------- | ------------------------------------------------------------------------ |
| 202    | none                         | The report waits for delivery.                                           |
| 400    | `invalid_player_report`      | The body is not one JSON object of at most 2 KiB.                        |
| 404    | `player_report_not_accepted` | The plugin does not take reports, or the screen does not hold its state. |
| 429    | `rate_limited`               | The limit is full. `Retry-After` is 60.                                  |
| 503    | `player_report_queue_full`   | The plugin has too many reports that wait for delivery.                  |

The Go SDK has the constants: `MaxPlayerReportBytes`, `PlayerReportLimit`,
`PlayerReportWindow`, and `MaxPendingPlayerReports`. The manifest
validation refuses `player.report@1` before Plugin Manifest API 3. A plugin
that requests the service must implement `PlayerReportHandler`, and a plugin
that implements it must request the service.

## `player.audio.cue@1`

The Shared Runtime provides the service
(`packages/player-runtime/src/plugins/audio-cues.ts`). Every Player that runs
the Shared Runtime reports it.

- A cue is `{items, volume}`. `items` has 1 to 16 media references.
  `volume` is from 0 to 1.
- Each item must be a variant that a current state entry of the plugin
  declares in `media`. The host delivered and verified these variants before
  the state reached the Runtime. Otherwise the cue is refused with
  `audio_item_missing`.
- The items play once, one after the other. The host loads the next item
  while the current item plays, so it adds no gap.
- One sequence plays at a time on a screen, for all plugins. Each plugin has
  at most 4 waiting sequences. A new cue drops the oldest waiting sequence of
  that plugin, which ends as `dropped`.
- The host refuses a cue while the screen is asleep (`asleep`). Sleep stops
  the playing sequence and every waiting sequence (`stopped`). Disposal of a
  plugin stops its sequences.
- An accepted cue returns `ended`, which settles as `played`, `failed`,
  `dropped`, or `stopped`.
- A plugin surface must show the same information as text while a cue plays.
  Audio is never the only signal.

The media library has no audio asset type. A plugin can name an audio item
only when the media pipeline can hold audio. Until then, the service works
but has no source of audio items.

## `player.serial@1`

`player.serial@1` is a native service. Only Linux Edge provides it.

- The Edge configuration assigns one device: the `[serial]` section of
  `/etc/tilecast-edge/edge.toml`, with `device` (such as `ttyUSB0`) and
  `baud`. Studio does not assign the device.
- `tilecastd` gives the service only when a device is assigned. A
  contribution receives a port and never a path.
- Player Core has the trait: `SerialPort::write(bytes)` and
  `SerialPort::read(max, wait)`. A transfer is at most 4 KiB. A read waits at
  most 5 seconds.
- [Tilecast Edge](tilecast-edge.md) has the device policy: udev group,
  `DeviceAllow`, and the open rules.

No serial adapter or device is qualified.
[Edge capabilities](tilecast-edge-capabilities.md) records the state.

## Fast-path measurement

Plugin API v2 sends a plugin-only revision without a playback restart. Phase
5 measured that path. The ADR adds a fast path only when a case misses a
95th percentile of 1 second to the screen.

The test is `TestMeasurePluginOnlyRevisions` in
`apps/server/internal/playlists/fastpath_measurement_integration_test.go`.
Run it with `TILECAST_MEASURE_FASTPATH=1` and `TEST_DATABASE_URL`. For each
change, the plugin bumps every screen through `Manifests.InvalidateAllInTx`.
Each of 100 simulated Players then builds its manifest when it gets a
notification, as a Player does. A notification that arrives during a fetch
causes one more fetch. Each screen plays one playlist of 20 images.

Results on 2026-12-04, for 30 seconds at each rate. The host was an Apple M3
Pro with 11 cores, and PostgreSQL 18 ran on the same host.

| Rate           | Changes | Manifest builds | p50    | p95    | Maximum | Server CPU     | WAL for each change | Manifest | Bytes for each screen each second |
| -------------- | ------- | --------------- | ------ | ------ | ------- | -------------- | ------------------- | -------- | --------------------------------- |
| 1 each second  | 30      | 3,100           | 185 ms | 190 ms | 193 ms  | 0.55 of a core | 32 KB               | 19 KB    | 20 KB                             |
| 10 each second | 300     | 21,101          | 78 ms  | 142 ms | 207 ms  | 3.15 cores     | 27 KB               | 19 KB    | 136 KB                            |

Every screen received the last value at each rate.

Limits of the measurement:

- It does not include the network, TLS, or device authentication.
- Server CPU is the CPU of the test process. It does not include
  PostgreSQL.
- At 10 changes each second, screens skip intermediate values. A skipped
  value counts as delivered when a newer value arrives.

Decision: Tilecast adds no fast path. Both rates are below the 1-second
95th percentile. `live.publish@1` and `player.live@1` are not implemented.

The cost at 10 changes each second is high: each change rebuilds every full
manifest. A plugin that changes state often should combine changes. One
change each second is a good maximum for a plugin that reaches every screen.
Measure again before a fast path is added for a larger fleet or a higher
rate.
