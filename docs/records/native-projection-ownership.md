# Native projection ownership map

**Status: Tilecast 1.7 consolidation record, baseline `19f44a4` (2026-12-14).**
The governing contract is [`player-core.md`](../player-core.md). This record
lists the behavior that the native hosts copied, where the copies drifted, and
which owner keeps each rule. Update the "Owner after 1.7" column when a rule
moves.

## Scope

Four files project a verified manifest for the shared Player Runtime:

| File                                              | Host                                                    |
| ------------------------------------------------- | ------------------------------------------------------- |
| `apps/edge/tilecastd/src/manifest.rs`             | Edge (Linux, WPE)                                       |
| `apps/player-android/native/src/manifest_host.rs` | Android, preparation                                    |
| `apps/player-android/native/src/selection.rs`     | Android, projection                                     |
| `crates/webview-host/src/projection.rs`           | Windows host layer (also the macOS host in development) |

The activation requirements come from three more files:
`apps/edge/tilecastd/src/renderer_adapter.rs`,
`apps/player-android/native/src/renderer.rs`, and
`crates/webview-host/src/renderer_adapter.rs`.

## Compatibility check

| Rule                                                                                 | Before 1.7                                                                                                     | Category                                                                          | Owner after 1.7                                                           |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Stable incompatibility codes and texts                                               | Four identical enums (Edge, Android twice, host layer)                                                         | Identical                                                                         | Player Core `ManifestIncompatibility`                                     |
| Native and component Widgets, `requiredCapabilities` namespaces and minimum versions | Same on all hosts                                                                                              | Identical                                                                         | Player Core                                                               |
| Remote web Widgets                                                                   | Edge and Android accept; the host layer rejects them as `presentation kind`, while it offers `web.remote@3`    | Drifted                                                                           | Player Core: accept, check `web.remote`                                   |
| Bundled web Widgets                                                                  | Edge and Android: `web bundle`; host layer: `presentation kind`                                                | Drifted                                                                           | Player Core: `web bundle`                                                 |
| Website items                                                                        | Always compatible; projection skips an item with no usable Website                                             | Identical                                                                         | Player Core: needs `website` and `remote-web-v1` in the installed release |
| Image, video, item kinds and media types                                             | Same on all hosts                                                                                              | Identical                                                                         | Player Core                                                               |
| Synchronized group id and epoch                                                      | Edge and host layer parse the epoch with `jiff`; Android with `time` RFC 3339                                  | Drifted (same accepted inputs for server epochs)                                  | Player Core `sync_group`, for the check and for timing                    |
| Span canvas and panel geometry                                                       | Three identical copies (Android preparation discards the panel)                                                | Identical                                                                         | Player Core `span_viewport`                                               |
| Retired plugin kind `noise_meter`                                                    | Edge ignores it; Android and the host layer reject a cached manifest that still has it                         | Obsolete restriction                                                              | Player Core `is_retired_plugin`                                           |
| Bundled plugin kinds (`plugin.<kind>`)                                               | Each host checks its own feature list                                                                          | Legitimate platform difference (Android has no `brand_bug` surface)               | Host packaged profile, Player Core rule                                   |
| Live connection at preparation                                                       | Android checks the packaged and the connected profile; Edge and the host layer check the packaged profile only | Legitimate platform difference (Android prepares while its renderer is connected) | Player Core `CompatibilityProfiles`                                       |

## Projection and timing

| Rule                                                              | Before 1.7                                                                               | Category                                   | Owner after 1.7                                            |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------- |
| Playlist list (`playlist`, `directFallbackPlaylist`, `playlists`) | Three identical copies                                                                   | Identical                                  | Player Core `manifest_playlists`                           |
| Availability windows, half-open intervals, next transition        | Three identical copies                                                                   | Identical                                  | Player Core `available_at`, `next_availability_transition` |
| Effective durations and synchronized group timing                 | Three identical copies (Edge works on typed items)                                       | Identical                                  | Player Core `effective_duration_ms`, `group_timing`        |
| Website item projection                                           | Same overrides; URL shape check copied on Edge and Android                               | Identical                                  | Player Core (planned)                                      |
| Website item skipped inside a synchronized group                  | Edge and Android drop the item; the host layer shows the status surface                  | Drifted                                    | Open: needs a decision on which behavior is correct        |
| Item id                                                           | Edge rejects an id over its bound; Android keeps 160 characters; host layer 128          | Drifted                                    | Open: needs a decision on which behavior is correct        |
| Projection context over 3 MiB                                     | Edge and Android: `manifest_bound_exceeded`; host layer: `manifest_structure_invalid`    | Drifted                                    | Aligned: `manifest_bound_exceeded` on every host           |
| Invalid frame package id                                          | Edge and Android: `manifest_frame_invalid`; host layer: `manifest_structure_invalid`     | Drifted                                    | Aligned: `manifest_frame_invalid` on every host            |
| Plugin entries, plugin media aliases                              | Three copies; Edge alone ignored retired kinds                                           | Drifted                                    | Open: needs a decision on which behavior is correct        |
| Media URI                                                         | Edge and host layer: `tcmedia://sha256/<digest>`; Android: `tcmedia://<asset>/<variant>` | Legitimate platform difference (transport) | Host                                                       |
| Edge typed presentation (`PresentationDocument`)                  | Edge IPC contract                                                                        | Legitimate platform difference             | Edge                                                       |

## Activation requirements

`RendererMetadata.requirements` decides whether a connected renderer can take
an activation.

| Requirement                                                                                | Edge                    | Android                 | Host layer              | Owner after 1.7       |
| ------------------------------------------------------------------------------------------ | ----------------------- | ----------------------- | ----------------------- | --------------------- |
| `status-surfaces-v1`                                                                       | Yes                     | Yes                     | No                      | Player Core (planned) |
| Item kind features (`image`, `video`, `website`, `render-tree-v1`, `layout-v1`, `youtube`) | Yes                     | Yes                     | No                      | Player Core (planned) |
| `synchronized-playback-v1`                                                                 | Yes                     | Yes                     | No                      | Player Core (planned) |
| `span-viewport-v1`                                                                         | Yes                     | Yes                     | Yes                     | Player Core (planned) |
| Presentation schemas and Widget capabilities of the projection                             | All Widgets and Layouts | All Widgets and Layouts | All Widgets and Layouts | Player Core (planned) |

## Capability advertisement

| Stage                             | Finding                                                                                                                                                              | Category |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Windows connected profile         | Uses the packaged feature list in place of Runtime features                                                                                                          | Drifted  |
| Android ready report              | Built in Kotlin; the Runtime's own support report is not used                                                                                                        | Drifted  |
| Edge and Windows heartbeat        | Built from packaged constants, not from the connected profile (Edge also adds `media-streaming@1`)                                                                   | Drifted  |
| Android heartbeat during recovery | Falls back to a fresh profile with schema 1 only, so advertised capabilities change on each recovery                                                                 | Drifted  |
| `widget.external-runtime@2`       | Windows and Android offer it with no qualification gate (#2412 adds the Android gate)                                                                                | Drifted  |
| Browser `web.remote`              | The server reads `web.remote` only from `web_runtime_version`, which the Browser never sends                                                                         | Drifted  |
| Server capability storage         | An absent block keeps the last report and an explicit empty report clears it, but the stored row cannot show whether a Player sent an empty report or never reported | Drifted  |

## Evidence

- `crates/player-core/tests/fixtures/manifest-compatibility.json` is the
  native compatibility corpus. Player Core runs every case. Edge, Android, and
  the host layer run its `hostConformance` documents against their own
  installed release profiles.
- The earlier Edge, Android, and host layer tests continue to run against the
  host wrappers.
