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
| Retired plugin kinds `noise_meter` and `brand_bug`                                   | Edge ignored `noise_meter`. Edge and the host layer reported `brand_bug`. Android rejected both.               | Obsolete restriction                                                              | Player Core `is_retired_plugin`                                           |
| Bundled plugin kinds (`plugin.<kind>`)                                               | Each host checks its own feature list                                                                          | Host feature check after Player Core skips retired entries                        | Host packaged profile, Player Core rule                                   |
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
an activation. Before 1.7 each host derived the requirements itself. Now each
host calls `player_core::presentation_requirements` with the document the
Runtime receives and the projection manifest.

| Requirement                                                                                | Before 1.7                                                              | Owner       |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ----------- |
| `status-surfaces-v1`                                                                       | Edge and Android. The host layer did not require it.                    | Player Core |
| Item kind features (`image`, `video`, `website`, `render-tree-v1`, `layout-v1`, `youtube`) | Edge and Android. The host layer did not require them.                  | Player Core |
| Remote web features of a web or YouTube Widget that an item shows                          | Edge (in the document `requires` list) and Android. Not the host layer. | Player Core |
| `synchronized-playback-v1`                                                                 | Edge and Android. The host layer did not require it.                    | Player Core |
| `span-viewport-v1`                                                                         | Edge and the host layer. Android did not require it.                    | Player Core |
| Presentation schemas and Widget capabilities of the projection                             | All hosts, from all Widgets and Layouts                                 | Player Core |

## Capability advertisement

| Stage                             | Finding                                                                                                                                                                                                                                     | Category                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Windows connected profile         | Uses the packaged feature list. The host layer is the renderer host, so the features are host facts. #1942 removes remote web features on a host without remote web.                                                                        | Open in #1942           |
| Android ready report              | Now the Runtime's own support report, kept inside the host facts that the WebView proved (trusted Runtime, Widget component probe, external Widget runtime qualification). A Runtime that sends no report gets the host ceiling, as before. | Resolved                |
| Edge heartbeat                    | Now the last ready report inside the installed release (`ConnectedRendererProfile::within`). The daemon adds `media-streaming@1`, because stream-backed video is a daemon facility.                                                         | Resolved                |
| Windows heartbeat                 | Built from packaged constants. #1942 changes it to the ready report inside the installed release, the same rule.                                                                                                                            | Open in #1942           |
| Android heartbeat during recovery | Now keeps the last ready report while a WebView restarts or reconnects. `webRuntimeVersion` follows the report, not the live connection.                                                                                                    | Resolved                |
| `widget.external-runtime@2`       | Windows and Android offer it with no qualification gate. #1942 offers it only on a host that confines frames, and #2412 adds the Android gate.                                                                                              | Open in #1942 and #2412 |
| Browser `web.remote`              | The server reads `web.remote` only from `web_runtime_version`, which the Browser never sends                                                                                                                                                | Drifted                 |
| Server capability storage         | An absent block keeps the last report and an explicit empty report clears it, but the stored row cannot show whether a Player sent an empty report or never reported                                                                        | Drifted                 |

## Evidence

- `crates/player-core/tests/fixtures/manifest-compatibility.json` is the
  native compatibility corpus. Player Core runs every case. Edge, Android, and
  the host layer run its `hostConformance` documents against their own
  installed release profiles.
- The earlier Edge, Android, and host layer tests continue to run against the
  host wrappers.
