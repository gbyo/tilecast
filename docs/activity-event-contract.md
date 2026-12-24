# Activity Event Contract

Version: **2**. Both the Android and the Linux Player emit this vocabulary. The server accepts version 1 names during the transition and maps them onto version 2 before deriving anything, so a fleet can be upgraded one player at a time.

The first authenticated heartbeat creates one connection event.
The Server checks the state timeline under the screen lock.
A contact timestamp alone does not prove that the connection event exists.
HTTP and WebSocket requests can record contact before either request records
its Activity transition.

Connectivity interval transitions are atomic per screen. Heartbeat, liveness, and WebSocket status requests take the same transaction-scoped screen lock before deriving events and intervals, and the database guard permits only one open interval. A background liveness request records contact only; it must not overwrite the Player's current manifest, item, playback state, cache policy, or version snapshot.

Before version 2 the two players described the same conditions differently. Android reported `playlist_item.completed`. Linux reported `content.completed` with no matching start, so its playback never became a proof-of-play session at all. Linux said `connection.recovered` where Android said `connection.restored`, and `reliability.safe_mode` where Android said `safe_mode.entered`. The same outage derived a different screen-state timeline depending on the platform. The contract exists so it cannot.

## Envelope

Every event carries the same envelope. The server assigns `receivedAt`. Everything else comes from the Player.

| Field               | Required | Notes                                                                                                                                |
| ------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                | yes      | UUID. Retries reuse it, which is what makes ingestion idempotent.                                                                    |
| `sequence`          | yes      | Positive and normally monotonic per device. The server tolerates a reset after local state corruption without dropping the new UUID. |
| `eventType`         | yes      | A name from the table below.                                                                                                         |
| `category`          | no       | Derived from the event name when absent.                                                                                             |
| `severity`          | no       | `debug`, `info`, `warning`, `error`, `critical`. Derived when absent.                                                                |
| `result`            | no       | `playing`, `completed`, `partial`, `skipped`, `failed`, `unknown`, `recovered`, `success`.                                           |
| `occurredAt`        | yes      | Player wall clock, RFC 3339.                                                                                                         |
| `elapsedRealtimeMs` | no       | Monotonic clock, so a wall-clock change cannot produce a negative duration.                                                          |
| `playerTimezone`    | no       | Defaults to `UTC`.                                                                                                                   |
| `priority`          | no       | 0–9. Governs which events survive a full local queue.                                                                                |
| `metadata`          | no       | Allowlisted and sanitized on ingest.                                                                                                 |

Players can include `metadata.observedPlayerFamily` and
`metadata.observedPlayerVersion` with the producing release when they record
an event. The Server validates both together against the Mosaic release
vocabulary. Older Players and events reconstructed after a restart can omit
these fields. Never replace a queued event's release with the upload-time
release. The fields do not change Activity or proof-of-play semantics.

## Session fields

These fields are what turn an event stream into proof of play. A start event opens a session. The matching end event closes the same `activitySessionId`.

| Field                                                                                               | Applies to         | Notes                                                                                          |
| --------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| `activitySessionId`                                                                                 | start and end      | Stable for the life of one session. The end event **must** repeat the start's value.           |
| `parentActivitySessionId`                                                                           | child start        | The root presentation session this content plays inside.                                       |
| `sessionType`                                                                                       | start              | `presentation`, `content`, `layout_placement`, `playlist_item`, `interaction`.                 |
| `terminalReason`                                                                                    | end                | See below. Required on end events in version 2.                                                |
| `expectedDurationMs`                                                                                | start, when known  | What the item was supposed to run for. Omit it for an item with no duration. Never send zero.  |
| `durationMs`                                                                                        | end                | Measured from the monotonic clock.                                                             |
| `trigger`                                                                                           | start              | `schedule`, `direct`, `takeover`, `manual`.                                                    |
| `presentationId` / `presentationType` / `presentationRevision`                                      | both               | Identifies the playlist or layout.                                                             |
| `contentId` / `contentType`                                                                         | child              | Identifies the media, Widget, or website.                                                      |
| `playlistItemId`                                                                                    | child              | Position within a playlist.                                                                    |
| `layoutPlacementId`                                                                                 | child              | Zone within a layout.                                                                          |
| `scheduleId`                                                                                        | both               | The schedule that selected this presentation.                                                  |
| `takeoverId`                                                                                        | both               | The Takeover in force.                                                                         |
| `manifestVersion`                                                                                   | both               | The manifest the Player was running.                                                           |
| `sourceId`, `selectedRecordId`, `selectionDate`, `sourceCachedAt`, `sourceRevision`, `snapshotHash` | date-aware Widgets | Data-source attribution. Raw field values and private payloads are never copied into Activity. |

### Session types

- `presentation`. The root interval. This is the screen's wall clock, and only these intervals are unioned into confirmed screen playback time.
- `content`. A media item, Widget, or website playing inside a presentation.
- `layout_placement`. Content bound to one zone of a layout. Several may run at once.
- `playlist_item`. One position in a playlist.
- `interaction`. One visitor session on an [interactive presentation](adr/interactive-presentations.md). It is not playback. Only `interaction.completed` can have this type, and `interaction.completed` can have no other type.

Child intervals are summed into content exposure, which may legitimately exceed wall clock. They are never added to screen playback time.

### Terminal reasons

| Reason                     | Expected ending | Meaning                                                       |
| -------------------------- | --------------- | ------------------------------------------------------------- |
| `expected_item_boundary`   | yes             | The item ran to the end of its slot and the next one started. |
| `completed_duration`       | yes             | The item played for its full expected duration.               |
| `schedule_transition`      | yes             | A schedule became active or ended.                            |
| `manifest_replacement`     | yes             | New content was published and activated.                      |
| `direct_assignment_change` | yes             | An operator changed the direct assignment.                    |
| `takeover`                 | yes             | A Takeover replaced normal playback.                          |
| `manual_skip`              | yes             | An operator or command skipped the item.                      |
| `empty_content`            | yes             | An eligible Widget reported that it had nothing to display.   |
| `visitor_navigation`       | yes             | A visitor opened a different page.                            |
| `idle_timeout`             | yes             | A visitor session ended because there was no input.           |
| `session_limit`            | yes             | A visitor session used its maximum time.                      |
| `player_restart`           | no              | The Player process restarted.                                 |
| `process_exit`             | no              | The process exited without a restart.                         |
| `heartbeat_gap`            | no              | The Player stopped reporting.                                 |
| `renderer_failure`         | no              | The renderer failed.                                          |
| `decoder_failure`          | no              | Media decoding failed.                                        |
| `recovery_action`          | no              | Self-heal interrupted playback to recover it.                 |
| `bounded_timeout`          | no              | The server closed a session left open past its bound.         |
| `unknown`                  | neither         | No evidence. Not counted as an interruption.                  |

"Interrupted plays" counts sessions whose terminal reason is in the _no_ column. A scheduled changeover, a Takeover, and a normal item boundary all end playback early and are exactly what was asked for, so they are excluded. `unknown` is excluded too: absence of evidence is not evidence of an interruption, and counting it would classify every pre-version-2 record as a fault.

`connection.restored` records network recovery. It does not prove that the Player
process restarted or that playback stopped. The Server leaves open playback
sessions unchanged. A reporting gap beyond the three-minute grace closes open
sessions at the last confirmed heartbeat. A `player.connected`,
`playback.session_restarted`, or `boot.recovery` event retains its existing
behavior.

## Event vocabulary

Both players emit the version 2 name. The version 1 column is what the server still accepts.

| Version 2 name            | Category       | Default severity | Default result | Session boundary      | Version 1 aliases accepted                                                                                      |
| ------------------------- | -------------- | ---------------- | -------------- | --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `presentation.started`    | `manifest`     | info             | playing        | starts `presentation` | `presentation.activated`, `playlist.started`, `layout.activated`                                                |
| `presentation.stopped`    | `manifest`     | info             | partial        | ends `presentation`   | `presentation.completed`                                                                                        |
| `presentation.failed`     | `manifest`     | error            | failed         | ends `presentation`   | —                                                                                                               |
| `presentation.recovered`  | `manifest`     | warning          | recovered      | ends `presentation`   | —                                                                                                               |
| `content.started`         | `playback`     | info             | playing        | starts child          | `playlist_item.started`, `media.started`, `widget.started`, `layout_zone_item.started`, `data_widget.activated` |
| `content.completed`       | `playback`     | info             | completed      | ends child            | `playlist_item.completed`, `media.completed`, `widget.completed`                                                |
| `content.failed`          | `playback`     | error            | failed         | ends child            | `playlist_item.failed`, `media.failed`, `widget.failed`                                                         |
| `content.skipped`         | `playback`     | info             | skipped        | ends child            | `playlist_item.skipped`                                                                                         |
| `interaction.completed`   | `playback`     | info             | completed      | visitor session       | —                                                                                                               |
| `connection.lost`         | `connectivity` | warning          | unknown        | —                     | —                                                                                                               |
| `connection.restored`     | `connectivity` | info             | recovered      | —                     | `connection.recovered`                                                                                          |
| `heartbeat.gap_detected`  | `connectivity` | warning          | unknown        | closes open sessions  | —                                                                                                               |
| `renderer.failure`        | `playback`     | error            | failed         | —                     | —                                                                                                               |
| `renderer.process_failed` | `reliability`  | error            | failed         | —                     | —                                                                                                               |
| `renderer.recovered`      | `playback`     | warning          | recovered      | —                     | —                                                                                                               |
| `decoder.failure`         | `playback`     | error            | failed         | —                     | —                                                                                                               |
| `safe_mode.entered`       | `reliability`  | error            | failed         | —                     | `reliability.safe_mode`                                                                                         |
| `safe_mode.exited`        | `reliability`  | info             | recovered      | —                     | —                                                                                                               |
| `self_heal.attempted`     | `reliability`  | warning          | unknown        | —                     | `reliability.self_heal`                                                                                         |
| `self_heal.succeeded`     | `reliability`  | info             | recovered      | —                     | —                                                                                                               |
| `storage.pressure`        | `reliability`  | warning          | failed         | —                     | —                                                                                                               |
| `manifest.activated`      | `manifest`     | info             | success        | —                     | —                                                                                                               |
| `schedule.became_active`  | `scheduling`   | info             | success        | —                     | —                                                                                                               |
| `schedule.ended`          | `scheduling`   | info             | success        | —                     | —                                                                                                               |
| `takeover.active`         | `takeovers`    | critical         | playing        | —                     | `emergency.active`                                                                                              |
| `takeover.restored`       | `takeovers`    | info             | recovered      | —                     | `emergency.restored`                                                                                            |
| `update.*`                | `updates`      | varies           | varies         | —                     | —                                                                                                               |
| `command.*`               | `commands`     | varies           | varies         | —                     | —                                                                                                               |

## Obligations on both players

- Start a root `presentation` session whenever content begins playing, and end it when it stops.
- Start a child session per media item, Widget, or layout placement, and end it with the same `activitySessionId`.
- Report `expectedDurationMs` when the item has a known duration. An item with no duration, or a duration of zero, reports none.
- Open one child session for one period of continuous display. If the renderer mounts the item that is already open again, with no end between, that is the same play: do not close the session and open another. A single-item playlist that loops ends each lap with an `item-transition` first, so each lap is its own session.
- Open a child session only for content the Player is presenting. A renderer can report the start of a mount from a presentation that was replaced a moment earlier. That content is not on screen, so it is not a play, and the Player must not guess a content type for it.
- Do not start a session for content that will not be on screen for at least one second. The server does not count a session that ended as expected in under 1000 ms as a play (see [minimum play](activity.md#minimum-play)).
- Report a `terminalReason` on every end event.
- Use idempotent event IDs and a sequence persisted across restarts.
- Keep unsent events buffered through short outages and retry them.
- Report measurements, not conclusions, to the telemetry endpoint. A player says "round-trip was 2400ms". The server decides whether that is an incident.
- When the Player could not verify content it attempted (it saw only a frame load), end the content session with `metadata.presentationEvidence: "unverifiable"`. Send nothing for verified content: the absence is the verified case, so older Players stay correct. The server stores no other value.
- Send progress signals only for rendered content, not renderer liveness probes. See [meaningful render progress](activity.md#meaningful-render-progress).

During the transition, the server accepts an end event without a matching start event and uses the reported duration to create a session. Players must send the start event to record the actual start time.

### Visitor sessions

A Player reports one `interaction.completed` event when a visitor session ends. It
does not report the start.

- `activitySessionId` is a random ID of the visitor session.
  `parentActivitySessionId` is the root `presentation` session.
- `durationMs` is the length of the session. `occurredAt` is its end.
- `metadata.pages` is the number of pages that the session showed. It includes the start page.
- `metadata.actions` is a list of at most 64 entries. Each entry has `layoutId`,
  `placementId`, and `count`.

The Server removes all other metadata. A Player must not report a position, a time
of a tap, an entered value, or a record ID.

A page that a visitor opens is not a play. When a visitor leaves the content of
the presentation, the Player ends its child sessions with the result `partial` and
the reason `visitor_navigation`. When that content shows again, a new child session
starts. The root `presentation` session continues, because the screen still shows
the presentation that the operator assigned.

## Versioning and compatibility

The contract version is a property of this document, not a field on the wire. Version 1 events remain acceptable when they use the enumerated legacy fields: unrelated unknown fields are rejected by strict JSON decoding, absent `sessionType` and `terminalReason` are derived from the event name and identifiers, and every version 1 name in the table above resolves to its version 2 equivalent before derivation.

Two consequences follow, and both are deliberate:

- A version 1 event's derived `terminalReason` is often `unknown`, so its session is not counted as an interruption. Under-reporting an interruption is safer than inventing one.
- The reported `eventType` is stored verbatim. The Screen Events report shows exactly what the Player said. Only derivation uses the canonical name.

Version 1 support is removed only once no supported Player emits it. Fixtures for both versions live in `packages/api-schema/activity/contract-v2-fixtures.json` and are consumed by the Go, Kotlin, and TypeScript test suites, so a change to the contract fails all three at once.
