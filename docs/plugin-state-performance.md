# Plugin state performance

This document records a measurement of the existing path of plugin state
to the screens. [Plugin Model V3](adr/plugin-model-v3.md) asks for this
measurement before a fast path for plugin values is proposed. A fast path
needs evidence that the current path misses a documented requirement.

## Path

Plugin state travels in the `plugins` array of the manifest. When the
Server part of a plugin changes a value, it bumps the manifest version of
the screens through `Manifests.InvalidateAllInTx` or a narrower
invalidation. The Server notifies each Player. Each Player fetches its
manifest. Player Core applies a change that is only in `plugins` as a
plugin-only revision, so playback continues without a restart. See
[Plugin API v2](plugin-api-v2.md).

## Method

The test is `TestMeasurePluginOnlyRevisions` in
`apps/server/internal/playlists/revision_measurement_integration_test.go`.
Run it from `apps/server`:

```sh
TILECAST_MEASURE_REVISIONS=1 TEST_DATABASE_URL=... go test ./internal/playlists -run TestMeasurePluginOnlyRevisions -v
```

- The fleet has 100 screens. Each screen plays one playlist of 20 images,
  so each manifest has the size of a typical manifest.
- A test plugin shows one counter value on every screen. Each change
  bumps every screen.
- Each simulated Player builds its manifest when it gets a notification.
  A notification that arrives during a fetch causes one more fetch.
- The rate cases run for 30 seconds each. The reconnect case fetches the
  manifest of every screen at the same time, as the fleet does after the
  Server restarts.

## Results

Measured on 2026-12-05 on an Apple M3 Pro with 11 cores. PostgreSQL 18 ran
on the same host.

| Case                   | Changes | Manifest builds | p50    | p95    | Maximum | Server CPU | WAL for each change | Manifest | Bytes for each screen each second |
| ---------------------- | ------- | --------------- | ------ | ------ | ------- | ---------- | ------------------- | -------- | --------------------------------- |
| 1 change each second   | 30      | 3,000           | 194 ms | 231 ms | 250 ms  | 0.54 cores | 40 KB               | 19 KB    | 19 KB                             |
| 10 changes each second | 300     | 20,831          | 75 ms  | 140 ms | 235 ms  | 2.78 cores | 27 KB               | 19 KB    | 134 KB                            |

Every screen received the last value in both rate cases. At 10 changes
each second, screens skip intermediate values. A skipped value counts as
delivered when a newer value arrives.

Reconnect: the Server built the 100 manifests in 159 ms (p95 158 ms) with
2.57 cores, and wrote 12 KB of WAL. Every Player received the current
value. The current value is in the database, so a reconnect needs no
state in memory.

## Limits of the measurement

- It does not include the network, TLS, or device authentication.
- Server CPU is the CPU of the test process. It does not include
  PostgreSQL.
- The simulated Players run in the test process. The measurement stops
  when a Player has its manifest. It does not include the time that Player
  Core and the renderer need to apply the revision on a device.
- It measures one host. Measure again on the target hardware before a
  decision for a larger fleet or a higher rate.
- It uses one plugin that reaches every screen. Several plugins that
  change state at the same time add their rates together.

## Conclusion

The existing path meets a 1-second 95th percentile at both rates, and a
reconnect returns the current value to every screen. No fast path is
needed for this load. A fast path stays deferred until a concrete plugin
needs a higher rate or a shorter delay than this path gives. See
[Plugin Model V3](adr/plugin-model-v3.md).

The cost grows with the rate, because each change rebuilds every full
manifest. A plugin that changes state often should combine changes. About
one change each second is a good maximum for a plugin that reaches every
screen.
