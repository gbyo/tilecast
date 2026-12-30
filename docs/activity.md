# Activity

Tilecast Activity is divided into four reporting domains. Each domain uses separate storage and APIs. Assigned schedules are not proof of play.

| Domain        | Question answered                                                       | Source                                                            |
| ------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Overview      | What needs attention across this installation?                          | Derived from the other Activity domains                           |
| Proof of Play | What did a Player confirm was displayed, where, when, and for how long? | `playback_sessions` derived from Player events                    |
| Screen Events | What did a Player or the server do?                                     | Append-only `player_activity_events` and `screen_state_intervals` |
| Audit Log     | What did an authenticated user or administrator change?                 | `audit_logs`                                                      |

## Player event ingestion

Paired Players upload bounded batches to `POST /api/v1/player/activity-events` with their existing device credential. The server always obtains the screen identity from that credential and ignores any screen identity supplied by a client payload.

Every Player event has a UUID and a per-screen sequence. The UUID is the idempotency key; the sequence provides stable per-device ordering while the Player's persisted state is healthy. The Player persists its queue in app-private storage, increments the sequence across process restarts, retries in batches of at most 100 with bounded exponential backoff, and removes events only after the server acknowledges their IDs. If local state corruption causes a new UUID to reuse an older sequence, the server keeps the event with a null stored sequence and records the reported sequence in metadata rather than treating it as a retry. If another screen already stored the same UUID, which happens when a Player is cloned or restored together with its queue, the server stores this screen's copy under a UUID derived from both and records the reported one in metadata, so each screen keeps its own history. Queue writes and uploads run off the playback thread. When the local cap is reached, the oldest low-priority routine events are removed before failures, recovery events, or presentation boundaries.

`occurredAt` is the Player wall-clock timestamp. `receivedAt` is assigned by the server. Durations are measured with Android elapsed realtime so wall-clock changes cannot create negative or inflated playback intervals.

Heartbeat and WebSocket status transitions are serialized per screen in one database transaction. The screen-state timeline has at most one open interval per screen; a concurrent heartbeat cannot create a second connected/healthy interval or duplicate the connection transition. The liveness-only heartbeat endpoint updates contact time without replacing the foreground playback snapshot.

## Incidents

An incident opens once, absorbs repeats into `last_seen_at` and an occurrence count, and recovers when the evidence says the condition ended. Statuses are `open`, `acknowledged`, `recovered`, `resolved`, and `ignored`. **Recovered** means the condition ended automatically. **Resolved** means a user closed the incident.

**A recovered incident is logged, not queued.** The condition ended without anyone doing anything, so it is a record of an outage rather than work waiting on an operator: it leaves the active list, is not counted as an active incident, and nobody is asked to acknowledge or close it. It stays readable on the Incidents tab under `status=recovered` or `status=all`, keeps its recovery timestamp and mode, counts toward time-to-recover, and can be reopened if the record turns out to be wrong.

| Incident     | Opened by                                                                             | Recovered by                                                                                           |
| ------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Connectivity | Heartbeat gap, confirmed connection loss, or a screen past the heartbeat grace period | Connection restored, or a heartbeat inside the grace period                                            |
| Playback     | Renderer failure, decoder failure, or foreground playback lost                        | Renderer recovery, a healthy root presentation starting, or the failed content playing to a normal end |
| Storage      | Cache use crossing the configured pressure threshold                                  | A `storage.recovered` report                                                                           |
| Safe mode    | Safe-mode entry                                                                       | Safe-mode exit                                                                                         |
| Update       | A failed installation                                                                 | A completed installation                                                                               |

A screen that stops reporting sends nothing, so connectivity incidents are also swept from current state whenever the incident list or analytics are read. The sweep is idempotent — the partial unique index on `dedupe_key` means one open incident per screen per condition — and it opens the incident at the moment the grace period lapsed rather than when the sweep noticed, so time-to-recover measures the outage and not the poll interval.

A Player that restarts an item when its manifest is reconciled can fail for a few milliseconds and then play the same item normally, and it reports neither `renderer.recovered` nor a new root presentation. A `content.completed` event therefore recovers the open playback incident when all of these hold: the event names the same content the incident was opened for, the session reached `expected_item_boundary` or `completed_duration`, it carries no failure code, and it lasted at least [the minimum play](#minimum-play). Playback of other content does not recover the incident. A healthy image on a screen whose video keeps failing says nothing about the video, and closing the incident on it would reopen it on the next failure as a series of one-second outages.

Taking a screen out of the fleet closes the incidents that only its own reports could end. The next sweep marks the connectivity incident of a disabled, archived, or unpaired screen as **resolved**, with the change as its reason. For an archived screen it closes the other incidents too. A disabled screen keeps its playback, storage, safe mode, and update incidents, because the condition can still be there when the screen comes back.

A condition that returns after recovering opens a _new_ incident rather than reviving the old one. Two outages must not be measured as one.

**Probable cause** comes from reported evidence, such as a renderer failure. A heartbeat gap alone produces "Unknown cause" in Studio.

Owners and Administrators can acknowledge, assign, note, resolve, ignore, and reopen an incident. Acknowledging applies only while the condition is live (`open` or `acknowledged`); a recovered incident can only be reopened. Every applied action is appended to the incident timeline with its actor and written to the audit log; an action that does not apply to the current status returns 409 and records nothing.

## Proof-of-play derivation

Sessions carry a `session_type`: `presentation` for the root interval, and `content`, `layout_placement`, or `playlist_item` for what plays inside it. **Confirmed screen playback** is the union of root presentation intervals per screen, clipped to the range. **Content exposure** is the sum of child intervals and can exceed wall-clock time when several layout zones play at once. Adding the two would double-count playback.

The proof-of-play summary's **session completion rate** is the share of sessions that completed or ran partially. Compliance uses recorded expected windows to compare confirmed and expected playback.

A content session the Player attempted but could not verify carries `presentationEvidence: "unverifiable"`. It still counts as a play and toward content exposure, because the Player did present it as far as it can tell, and Studio shows it as **Unverified** beside its result. It is never a failure: a known failure ends the session with `result: failed`.

Every ended session records a `terminal_reason` (see [the event contract](activity-event-contract.md)). **Interrupted plays** counts sessions with unexpected terminal reasons, excluding schedule transitions, Takeovers, normal item boundaries, and `unknown` reasons (including older records).

### Visitor sessions

An `interaction.completed` event makes one row in `visitor_sessions`, with one row
in `visitor_session_actions` for each tap action. These rows are not in
`playback_sessions`, so no proof-of-play total includes a page that a visitor
opened. A repeated event for the same session changes nothing.

`GET /api/v1/activity/visitors` reports the sessions that started in the range. It
gives the number of sessions, the average duration, the average number of pages,
the number of tap actions, and the 50 most used actions and screens. The name of an
action is the label in the published Layout at the time of the report. It is empty
when the published Layout no longer has the action.

Reports use the terms "sessions" and "actions". A session is not a person. One
person can start more than one session, and more than one person can use one
session.

### Minimum play

A child session (`content`, `layout_placement`, or `playlist_item`) counts as a play only when it was on screen for at least **1000 ms** (`minimumPlaybackSessionMS`). Studio does not accept an item duration under one second, so a shorter session that ended as expected was not a play. It is a Player that remounted the item, or a synchronized slot that a host computed as zero or one millisecond.

The server applies the rule at ingest. When a `content.completed` event closes a session in under 1000 ms, with result `completed` and terminal reason `expected_item_boundary` or `completed_duration`, the server deletes the derived `playback_sessions` row and does not synthesize a session for a completion that has no start. The raw events stay in `player_activity_events` until their retention expires, so the condition remains visible in Screen Events.

The rule is narrow on purpose:

- A failed session is never a micro play. A renderer that fails 60 ms after mount is the evidence an operator needs.
- A session that ended for any other reason, such as a schedule transition, a Takeover, a restart, or an unknown reason, is kept. Those reasons are evidence of why playback changed.
- Root `presentation` sessions are never removed. They are the screen's wall clock.

Migration `00111_playback_micro_sessions` applies the same rule to rows that were derived before it. It cannot be reversed, and the removed rows are reconstructable only from raw events that have not expired.

### Expected duration

`expectedDurationMs` is the duration an item was supposed to run for. An item with no duration, or one that plays until something else ends it, has none. A stored item duration of zero means no duration. The Server stores a zero expected duration as null. Players omit it.

The server derives `playback_sessions` from matching start and terminal events. A session is not considered completed until the Player reports a completion. Missing terminal events become:

- `partial` when a new incompatible root presentation or replacement item starts;
- `unknown` after the bounded open-session timeout, Player restart, or reporting gap;
- `failed` only when the Player reports a failure;
- `recovered` only when the Player reports successful recovery.

Layouts have a root activation interval. Meaningful child sessions are recorded for media, Widgets, and playlist-zone items. Static primitives such as shapes, lines, and background colors do not create events. Persistent Widgets create one activation interval rather than periodic update events.

Date-aware Widgets report the selected cached record by Source ID, placement or Widget ID, selected record ID, selection date, cached-at timestamp or Source revision, and snapshot hash. Raw field values and private CSV payloads are not copied into Activity.

## Fleet health

The Activity Overview reports fleet health as of now, not over the selected date range, because it answers what is on screen at this moment. It covers enabled, non-archived, non-deleted screens holding an unrevoked device credential; uptime has its own historical population and gap rules. A screen taken out of service deliberately never reads as a fleet-health fault.

The same enabled, non-archived, non-deleted screen scope is applied to fleet, overview, uptime, proof, and activity aggregations. Archiving a screen therefore removes it consistently from active-fleet counts and historical uptime calculations without deleting its retained audit or playback records.

A recent heartbeat is reachability, not health, and is reported separately as **Online**. Every measured screen also lands in exactly one of four states, so the four counts sum to the measured fleet:

- **healthy**: reporting, and confirmed playing what it should be — no safe mode, no active playback error, in the foreground where applicable, no storage pressure, and no synchronization error;
- **impaired**: still reporting, but currently in safe mode, showing a playback or renderer error, running in the background, under storage pressure, failing to synchronize, or not playing when content is expected;
- **offline**: enabled, paired, expected to participate, and past the heartbeat grace period;
- **unmeasured**: paired and enabled but without enough trustworthy evidence — it has never reported, has posted no player status yet, or is correctly showing nothing because playback is off hours, administratively stopped, or unassigned.

The two players spell the same conditions differently — `safe_mode` against `safe-mode`, `off_hours` against `sleep` — so reported playback state is normalized before it is classified. The same situation must not be counted differently by platform.

## Expected versus actual playback

Compliance cannot be computed from current schedules and assignments: both change after the fact, so reconstructing last month's expectation from today's configuration would report against a plan that never existed at the time. Expected playback windows are therefore **materialized when a selection becomes effective** and are immutable once written — a change supersedes a window rather than editing it.

Windows are superseded when the assignment changes, a schedule begins or ends, the manifest revision changes, a Takeover begins or ends, the screen is disabled, active hours change, or a deployment intentionally prevents playback. The reason is recorded, because it is what decides whether the unplayed time was a miss.

Root playback sessions are then matched against each closed window. An open window is never judged: it has not finished, and judging it early would report playback that is still running as missed. Match statuses are `confirmed`, `started_late`, `ended_early`, `partial`, `failed`, `never_started`, `screen_offline`, `overridden_by_takeover`, `cancelled`, and `not_measurable`. A ninety-second grace applies at each edge so compliance does not become a measure of clock skew.

**Playback compliance = confirmed expected screen-time ÷ measurable expected screen-time.** Takeover-overridden and intentionally cancelled time is excluded from the denominator — neither is playback that went missing — and both are reported separately so the exclusion is visible rather than silently improving the percentage. When nothing measurable was expected the percentage is null, not zero: zero would claim every expected play was missed.

The report shows expected, confirmed and missed screen-minutes, the compliance percentage, late starts, early endings, never-started windows, offline-caused misses and Takeover-overridden time, with drill-downs by screen, location, group, presentation, schedule, date, and failure reason.

## Per-screen timeline

`GET /api/v1/activity/screens/{id}/timeline` merges one screen's whole history into a single ordered stream: state intervals, playback sessions, reported events, incident lifecycle, and administrative changes. It is filterable by domain and carries a current-status header — presentation, item, incident, last healthy playback, last manifest activation, last heartbeat, Player version, and the same four-state health classification the fleet-health section uses, so the two pages cannot disagree about one screen.

The status header also gives the active and pending manifest versions from the last Player status, and `presentationSession`: the open root presentation session (`sessionType` `presentation`) that the Player last started. It names the presentation type and ID, the start time, the manifest version at start, the trigger and the takeover. A closed session or a child item session is never reported there. Guided setup uses these fields for its [playback evidence rule](records/first-display-setup.md#playback-evidence-rule).

## Player telemetry

Telemetry is bounded in three ways, because the failure mode of fleet telemetry is unbounded growth.

**A snapshot of latest values.** One row per screen, updated in place — current item, item start, last meaningful progress, stall duration and reason, renderer state, round-trip time, download queue, bytes remaining, cache use and limit, free storage, process and device uptime, sync drift, frame fingerprint, average luminance, and thermal and memory-pressure state. Keeping a history here is exactly what turns telemetry into an unbounded table, so it does not. An out-of-order sample never overwrites newer state.

**Events only on meaningful transitions.** Each condition has a two-level threshold and a cooldown. The level that _enters_ a condition is worse than the level that _leaves_ it — storage pressure enters at 90% of the cache limit and only clears at 80% — so a value hovering on the boundary cannot produce an endless enter/recover stream. On top of that, a condition that has just changed cannot change again until its cooldown elapses, which rate-limits even a value swinging across the whole band. Cooldowns run on the sample's own clock, not on arrival time, so a player uploading a buffered backlog after an outage does not have every transition in it suppressed.

A measurement the player did not report is absent, not zero. A player that cannot measure luminance must not read as a black screen, and a frozen visual output is only evaluated where motion was expected — a still image showing identical frames is doing its job.

**Five-minute rollups.** Average and maximum round-trip time, connected and disconnected seconds, healthy and stalled playback seconds, black-output seconds, dropped frames, frame changes, downloaded bytes, cache hits and misses, average and peak memory, average CPU, thermal distribution, and sync drift at p50, p95 and maximum. Averages are running means weighted by sample count, so every sample in a bucket counts equally. Rollups are the only telemetry that accumulates and have their own retention bound (`telemetryRollupDays`, 7–400 days) enforced by the existing cleanup worker. Raw high-frequency samples are never uploaded and never stored.

### Diagnostic measurements

The measurements above answer "is this screen playing". These answer "why is it not", which otherwise needs physical access to the device.

**Network path.** Round-trip time alone cannot tell a weak radio from a slow resolver from a failing server. Gauges: link type (ethernet, wifi, cellular, other, unknown), Wi-Fi signal in dBm and link speed in Mbit/s, gateway reachability, a captive-portal verdict, and the category of the last disconnect. Counters: total requests, failures, 4xx and 5xx separately, retries, socket reconnects, interface changes, time-to-first-byte at p95, and average throughput.

Deliberately absent: SSID, hostname, IP address, and URL. The columns cannot hold them — every state field is an allowlist and the resolution fields accept only `<digits>x<digits>` — so a player sending one has it dropped rather than stored. A disconnect or shutdown _reason_ is likewise a category and never the error text, which stays in the player's own log.

**Display and power.** A dark panel in front of a healthy player is the case where every other measurement reads normal. Gauges: display connected, negotiated resolution and refresh rate, display power state, last shutdown reason, power source, battery percent. Counters: unexpected reboots, display sleeps and wakes. The negotiated resolution is not the window size the renderer was given; the two disagreeing is itself the signal.

**Clock.** Offline scheduling is evaluated on the device clock, so drift presents only as content playing at the wrong time. Reported as a signed offset in seconds — behind and ahead are different faults — plus the time-sync state.

**Startup timing.** One set per boot: total, config load, manifest load, asset verification, and time to first frame. This is what makes "the screen took four minutes to come back after the power cut" attributable to a phase.

**Render and decode.** Frame time at p95 and p99, jank frames, renderer crashes, surface losses, decoder init failures, and the decode path actually used. Silent hardware-to-software fallback is the usual explanation for one device playing a video badly while an identical one plays it fine.

**Cache churn.** Distinct from cache hits and misses, which only say whether content was local: evictions and evicted bytes, integrity failures, download resumes, and download failures.

Six further conditions come from these: weak Wi-Fi signal, clock drift, request failure rate, display disconnected, captive portal suspected, and software decode fallback. Each obeys the same hysteresis and cooldown rules as the original conditions, and each is only evaluated on evidence — a wired screen reporting a meaningless signal figure does not raise a weak-signal condition, and the failure _rate_ is not computed at all below ten requests in the window, because one failed request in an idle window is not a failing screen.

Implausible **gauges** are omitted so they cannot trigger false readings. Implausible **counters** are clamped: cumulative counter columns are `NOT NULL`, so omitting an invalid delta would reject the request.

Coverage is not yet equal across platforms. Tilecast Player for Linux reports the network, clock, power, display, startup, cache, and request measurements; frame timing, decode path, and cache eviction await renderer and cache-manager instrumentation, and are omitted rather than sent as zero. Tilecast Player for Android does not yet post telemetry samples at all — its heartbeat is unaffected, but the telemetry conditions are dark for Android screens until it does.

## Meaningful render progress

Three things are routinely confused, and conflating them is what lets a player report itself healthy over a blank screen: the process is alive, the renderer object is alive, and playback is actually progressing. Only the third is health.

Progress is tracked from real signals — video position advancing, item transitions, an image successfully displayed, a website's first meaningful render, a layout child rendering, and a frame fingerprint changing _where change was expected_. Renderer liveness probes are recorded but are not progress, except for indefinite content where they are the only available evidence.

Expectations are content-aware, because silence means different things:

| Content     | Progress is                             | Silence is                                    |
| ----------- | --------------------------------------- | --------------------------------------------- |
| Still image | Displayed successfully                  | Correct, until it outstays its duration       |
| Video       | The position advancing                  | A stall within about twenty seconds           |
| Website     | A first verified render                 | Correct once rendered; frame changes optional |
| Layout      | Each zone rendering                     | A stall once a zone stays silent              |
| Indefinite  | A periodic renderer health confirmation | A stall once the probe lapses                 |

A website the host could not verify (`website-unverifiable`, the Browser Player's frame load) is never progress. Its play is still recorded, marked as unverifiable rather than failed. See [website outcomes](website-content.md#reliability-and-offline-behavior).

Layouts are evaluated per zone. A whole-layout signal can hide a failed zone
when other zones continue to render. Every zone must produce a first render. A
rotating playlist zone must also produce continuing evidence. A static Widget or
image zone renders once and holds. A single-item zone loops in place and does
not advance, so it does not require a continuing cadence.

A component Widget reports its first ready or expected-empty state once. If it
reports a lifecycle error later, the Player reports a playback failure for
that zone. This error does not add another render signal or stop the Layout.

A valid long-lived still image is never called frozen for having identical pixels, and a fingerprint change on a still image is treated as noise rather than evidence. The player reports `lastMeaningfulProgressAt`, `stallStartedAt`, `stallDurationMs`, `stallReason`, `expectedMotion` and `rendererResponding` on every heartbeat, and the recovery supervisor is fed from the assessment rather than from raw signals. The stall is measured from when progress was last seen, not from when it was noticed, so the duration reflects how long the screen has actually been wrong.

## Uptime derivation

The System overview uptime graphs read `screen_state_intervals`; the schema keeps no heartbeat history, so uptime is measured from recorded state transitions only. Uptime covers the same population the Screens list shows — enabled, non-deleted screens that still hold an unrevoked device credential — because downtime on a disabled or revoked screen is administrative rather than a fault. The fixed windows are 24 one-hour buckets, 28 six-hour buckets, or 30 daily buckets. Boundaries follow the wall clock in the organization's default time zone, so a daily bucket is a local day, and a day with a clock change is an hour shorter or longer. The newest bucket is the partial one. The report names the zone in `timezone`, and Studio labels the buckets in it.

Players do not share one activity event vocabulary: the Linux player reports `content.*` and `connection.lost`/`connection.recovered`, while the interval derivation recognises the Android player's `presentation.*` and `manifest.activated`. The heartbeat is the one signal every player sends, so authenticated HTTP heartbeats and WebSocket `player.status` messages both anchor an up-state interval when none is open. Valid status metadata replaces a stale impaired interval once it confirms the player is playing with no playback error, no safe mode, no lost foreground, and no cache pressure. If optional socket metadata is malformed, the server still records authenticated contact and an `online` interval while rejecting the metadata and logging safe field-level diagnostics. Heartbeat-anchored intervals record `{"source":"heartbeat"}` and stay bounded at one row per continuous up-stretch. Without this, a player that never emits a recognised event would never be measured, and a single renderer failure would leave a screen impaired indefinitely.

Each measured second falls into one class:

- **up**: `online` or `healthy`;
- **impaired**: `safe_mode`, or `degraded` for a reason other than a heartbeat gap, such as a renderer failure or cache pressure;
- **down**: `offline`, `unknown`, or `degraded` because of a detected heartbeat gap.

Players do not report a disconnect, so an open up-state interval is clipped to the last heartbeat plus the three-minute gap grace period that the gap detector uses, and the remainder of the window counts as down. Time before a screen's first recorded interval is reported as unmeasured and excluded from the percentage rather than counted as downtime, so a newly paired fleet shows no percentage instead of a false one.

## Audit safety

Audit metadata is allowlisted for presentation. Keys associated with passwords, sessions, OAuth tokens, Player credentials, authorization headers, private CSV payloads, and full configuration documents are discarded. IP addresses, request IDs, raw failure messages, and detailed diagnostics are returned only to Owners and Administrators.

The Activity API resolves resource names for historical audit records where possible. New authentication and Activity-setting records include result, request ID, summary, and safe metadata.

## Metric definitions

Studio displays null metrics as "no data", separately from measured zeroes.

`GET /api/v1/activity/overview` and `GET /api/v1/activity/screens/{screenId}` return `500 internal_error` when a required database query or row scan fails. A successful query with no matching data can still return an empty list or a null optional value.

### Fleet health (measured now, not over the range)

| Metric         | Exact definition                                                                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Measured fleet | Screens where `enabled` and `deleted_at IS NULL` and `archived_at IS NULL` and at least one `device_credentials` row has `revoked_at IS NULL`.                                                                                             |
| Online         | Measured screens whose `last_heartbeat_at` is within the heartbeat grace period (15 minutes, `devices.OfflineThreshold`). Reachability only. Deliberately overlaps the four states below.                                                  |
| Healthy        | Reporting, has posted a player status, not in safe mode, no `last_playback_error`, `foreground_state` empty or `foreground`, cache use below 90% of its limit, no `last_sync_error`, playback expected, and `playback_state` is `playing`. |
| Impaired       | Reporting and has a status, but one of: safe mode, an active playback error, not in the foreground, storage pressure, a synchronization error, or playback expected but `playback_state` is not `playing`.                                 |
| Offline        | `last_heartbeat_at` is non-null and older than the grace period.                                                                                                                                                                           |
| Unmeasured     | Never reported, or no player status yet, or playback is not expected (off hours, playback disabled, no assigned manifest).                                                                                                                 |

Healthy + impaired + offline + unmeasured = measured fleet, exactly. Online is separate and overlaps them.

### Overview recap (measured now)

The Studio Overview starts with one sentence about the fleet. It uses no data beyond the figures the Fleet status card shows. The sentence has three inputs: the fleet summary (`online`, `total`), the count of screens on the Needs attention list, and the fleet health `healthy`, `impaired`, and `measured` counts.

| Rule             | Condition                                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection tier  | All: `online = total`. None: `online = 0`. Most: `online × 3 ≥ total × 2`. Only: `online × 3 < total`. Otherwise the sentence gives the exact count. Integer comparison only. |
| Attention clause | Added when the count is above zero. It is exact when the incident list has loaded. It reads "at least" when the incident list failed. It is left out while the list loads.    |
| Playback clause  | Only when `online = total`, the incident list has loaded, and the attention count is zero.                                                                                    |
| Healthy playback | `measured = total` and `healthy = measured`.                                                                                                                                  |
| No healthy       | `healthy = 0`, `measured > 0`, and `impaired > 0`. A fleet with nothing to play is unmeasured, not unhealthy, so it never reads as a fault.                                   |

Unavailable fleet health is omitted and never treated as zero. A fleet with no screens has no sentence. The sentence is one paragraph. The page title stays a hidden `h1`, and the Fleet status card keeps a fixed hidden heading. Sentences are complete strings in the locale files with i18next plural forms. Code does not join fragments. The rules are in `apps/dashboard/src/components/overview/recap.ts`.

### Playback (measured over the selected range)

| Metric                      | Exact definition                                                                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Confirmed screen playback   | The **union** of `playback_sessions` rows with `session_type='presentation'` and `result IN (playing, completed, recovered, partial)`, per screen, clipped to the range, summed across screens. Overlapping root sessions merge, so this is wall-clock screen time.      |
| Content exposure            | The **sum** of `session_type <> 'presentation'` rows with the same result filter, clipped to the range. Not a union: two layout zones playing simultaneously contribute twice, which is correct for exposure and wrong for screen time. Never added to the figure above. |
| Playback failures           | Count of sessions with `result='failed'` starting in the range.                                                                                                                                                                                                          |
| Interrupted plays           | Count of sessions whose `terminal_reason` is in the unexpected set — `player_restart`, `process_exit`, `heartbeat_gap`, `renderer_failure`, `decoder_failure`, `recovery_action`, `bounded_timeout`. Excludes every expected reason and excludes `unknown`.              |
| Session completion rate     | `(completed + partial) ÷ total sessions`, averaged across the grouping. **Not** coverage: nothing here compares playback against what was scheduled.                                                                                                                     |
| Screens with reporting gaps | Distinct screens with a `screen_state_intervals` row overlapping the range in state `offline` or `unknown`, or `degraded` with `reason_code='heartbeat_gap'`.                                                                                                            |

### Playback compliance

| Metric                      | Exact definition                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Expected screen-minutes     | Sum of expected-window duration clipped to the range, for windows whose `match_status` is **not** `cancelled`, `overridden_by_takeover` or `not_measurable`. |
| Confirmed screen-minutes    | Sum of `confirmed_duration_ms` across those windows — root presentation time actually observed inside each window.                                           |
| Missed screen-minutes       | `max(0, expected − confirmed)`.                                                                                                                              |
| Playback compliance         | `confirmed ÷ expected`, capped at 100%. **Null** when expected is zero.                                                                                      |
| Late starts / early endings | Count of windows with `match_status` `started_late` / `ended_early`. The grace at each edge is 90 seconds.                                                   |
| Never started               | Windows with no root playback at all where the screen was reachable.                                                                                         |
| Offline-caused misses       | Windows with no playback where the screen was offline or unknown for at least half the window.                                                               |
| Takeover-overridden time    | Expected duration of windows a Takeover replaced. Excluded from the denominator and reported separately.                                                     |

### Incidents

| Metric                       | Exact definition                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active incidents             | Incidents in status `open` or `acknowledged`. Measured now, not over the range. Recovered ones are excluded: the condition has ended.                                               |
| Opened / resolved            | Incidents whose `opened_at` / `resolved_at` falls in the range.                                                                                                                     |
| Time to recover              | `LEAST(recovered_at, resolved_at) − opened_at`, for incidents that ended in the range and are not `ignored`. Reported as mean, median and maximum. **Null** when nothing recovered. |
| Automatic vs manual recovery | `recovery_mode='automatic'` means the condition ended on its own; `manual` means a person closed it.                                                                                |
| Recurring                    | A screen and incident type with more than one incident, or more than two total occurrences, in the range. Incidents and occurrences are counted separately.                         |

### Uptime

Uptime is derived from `screen_state_intervals`, not from these metrics, and uses its own fixed windows (24 hours, 7 days, or 30 days) rather than the selected range. Each measured second is up (`online`/`healthy`), impaired (`safe_mode`, or `degraded` for a reason other than a heartbeat gap), or down (`offline`, `unknown`, or `degraded` from a heartbeat gap). Time before a screen's first recorded interval is unmeasured and excluded from the percentage.

## Glossary

**Online** — a screen has reported within the heartbeat grace period. Reachability, nothing more. A screen can be online and showing a black screen.

**Healthy** — a screen is online _and_ confirmed to be playing what it should be, with no current fault. This is the only state that asserts the screen is doing its job.

**Impaired** — a screen is still reporting but something is currently wrong: safe mode, a playback error, running in the background, storage pressure, a synchronization error, or not playing when content is expected.

**Offline** — a screen that is enabled, paired and expected to participate has not reported within the grace period. Disabled, archived, deleted and revoked screens are never offline; they are out of the operational fleet entirely.

**Unmeasured** — a screen is paired and enabled but there is not enough trustworthy evidence to classify it: it has never reported, has posted no player status, or is correctly showing nothing because playback is not expected right now.

**Visitor session** — the use of an interactive screen from the first input until the screen starts over. A count of sessions is not a count of people.

**Proof of Play** — a record that a Player confirmed content was displayed, derived from matched start and end events. An assignment or a schedule is not proof of play; only the Player's own report is.

**Screen playback time** — wall-clock time content was on a display, computed as the union of root presentation intervals per screen. Two layout zones playing at once are still one second of screen time.

**Content exposure time** — the total time individual pieces of content were displayed, computed as the sum of child sessions. Legitimately exceeds screen playback time when a layout shows several things at once. It answers "how much was this asset seen", not "how long was the screen working".

**Session completion rate** — the share of playback sessions that completed or ran partially. A session outcome rate. It is _not_ coverage, and it does not tell you whether the right content played at the right time.

**Playback compliance** — confirmed screen-time divided by measurable expected screen-time, measured against expectations recorded when each selection became effective. This is the metric that answers "did the right content play when it was supposed to". Time an operator deliberately stopped, and time a Takeover replaced normal playback, are excluded from the denominator.

**Incident** — a persistent record of one operational condition, opened once and updated on repeat. Five renderer failures on one screen are one incident with five occurrences, not five problems.

**Recovery** — the condition behind an incident ending. _Automatic_ recovery means the evidence showed it ended by itself; _manual_ means a person closed the matter. Recovered is not resolved: a recovered incident stays visible until someone closes it.

**Uptime** — the share of measured time a screen was up, from the recorded state timeline. Distinct from compliance: a screen can be up for 100% of a day and still have played nothing.

## Known limitations

**Compliance uses recorded expectations.** Expected windows begin when a selection becomes effective. Historical ranges may contain incomplete expected time because older windows were never recorded. Compliance is null when no expected time was recorded.

**Expected windows are anchored to heartbeats.** A screen that is offline when its schedule changes does not get a new expected window until it reports again. Its outage is captured as `screen_offline`, but the window boundary may be later than the schedule's real boundary.

**`unknown` terminal reasons under-report interruptions.** Sessions recorded before contract v2, and sessions from a v1 player, usually have no terminal reason. They are excluded from interrupted plays rather than guessed at, so that count is a floor, not a total.

**Percentiles cannot be merged across samples.** A five-minute rollup receiving several samples keeps the worst reported sync-drift percentile rather than recomputing across the underlying values, which the server never sees. p50 and p95 in a multi-sample bucket are therefore upper bounds.

**Frame fingerprints and luminance are best-effort and platform-dependent.** A
Player that cannot measure them reports nothing. The black-output and
frozen-output conditions do not run for that Player. The absence of those events
does not prove that the screen is operating correctly.

**Layout zone evidence depends on the renderer reporting it.** Zones are judged individually on the Linux player. A zone that the renderer cannot identify is excluded rather than held to an expectation it could never meet.

**Health is a point-in-time classification.** Fleet health reflects the last heartbeat and status, so a screen that failed seconds ago still reads healthy until its next report. The uptime and incident timelines are the historical record; fleet health is not.

**Probable cause is frequently unknown, and says so.** The server knows reporting stopped; it does not know whether that was the network, the power, or the device. Incidents show "Unknown cause" rather than a plausible guess.

**Telemetry samples are dropped, not buffered.** A player that cannot reach the server loses that minute of telemetry detail. Proof of play and activity events _are_ buffered and retried; telemetry deliberately is not, because buffering it would trade a minute of detail for unbounded memory on a player offline for hours.

**Counts are bounded for display.** Incident lists, timelines, breakdowns and rollup reads have row limits. Where a limit truncates, the report shows the top of the ordering rather than a complete set.

## Permissions

| Capability                                                            | Owner | Administrator |                      Editor                      | Viewer |
| --------------------------------------------------------------------- | :---: | :-----------: | :----------------------------------------------: | :----: |
| Overview, fleet health, compliance                                    |   ✓   |       ✓       |                        ✓                         |   ✓    |
| Proof of Play                                                         |   ✓   |       ✓       |                        ✓                         |   ✓    |
| Visitors                                                              |   ✓   |       ✓       |                        ✓                         |   ✓    |
| Incidents (read)                                                      |   ✓   |       ✓       |                        ✓                         |   ✓    |
| Incident actions — acknowledge, assign, note, resolve, ignore, reopen |   ✓   |       ✓       |                        —                         |   —    |
| Screen Events (the raw diagnostic stream)                             |   ✓   |       ✓       |                        —                         |   —    |
| Player telemetry snapshots and rollups                                |   ✓   |       ✓       |                        —                         |   —    |
| Audit Log                                                             |   ✓   |       ✓       | content, Playlist, Layout and Schedule work only |   —    |
| Sensitive detail — IP addresses, request IDs, raw failure messages    |   ✓   |       ✓       |                        —                         |   —    |
| CSV exports                                                           |   ✓   |       ✓       |                        —                         |   —    |
| Retention settings                                                    |   ✓   |       ✓       |                        —                         |   —    |

Incidents are the grouped operational view and are readable by every role, because knowing a screen is broken is not privileged. Screen Events remains the raw diagnostic stream behind them and keeps its existing restriction, as does telemetry: both carry failure messages and device detail.

Incident actions change operational state, so they require Owner or Administrator **and** pass CSRF protection, and every applied action is written to the audit log. An action that does not apply to the incident's current status returns 409 and records nothing. An incident outside the caller's screen access returns 404.

The per-screen timeline redacts by role rather than being withheld: an unprivileged reader sees the shape of the history without the diagnostic text.

The API applies permissions independently of the Studio UI. Screen access narrows every Activity route except the audit log. See [Screen access](screen-scopes.md#activity).

## Retention

Defaults and deployment hard limits:

| Data                         |  Default |   Hard limits |
| ---------------------------- | -------: | ------------: |
| Raw Player events            |  60 days |    7–365 days |
| Proof-of-play sessions       | 365 days | 30–2,555 days |
| Visitor sessions             | 365 days | 30–2,555 days |
| Screen-state intervals       | 365 days | 30–2,555 days |
| Audit logs                   | 730 days | 90–3,650 days |
| Detailed diagnostic metadata |  30 days |    7–180 days |
| Telemetry rollups            |  30 days |    7–400 days |

Visitor sessions use the proof-of-play retention setting.

Two telemetry datasets deliberately do **not** appear in that table, because neither grows: the snapshot is one row per screen updated in place, and raw high-frequency samples are never stored at all. Rollups are the only telemetry that accumulates, which is why they are the only telemetry with a retention bound.

Cleanup runs periodically and after Activity ingestion, changing at most 500 rows per dataset per invocation in short statements. It never deletes open playback sessions or open screen-state intervals, restores the default singleton safely if it is missing, and logs only safe row counts and errors. Derived sessions retain the evidence needed for reporting after their source raw events age out.

## Report ownership

`internal/activityreport` implements the proof list, the proof summary, the
compliance report, the expected-window judgement, and the fleet
classification. The Studio Activity routes and the `activity.read@1` service
both call it. The metric definitions in this document apply to both. The
service returns the safe view only. See
[Plugin read services](plugin-read-services.md#activityread1).

## API summary

See [`activity-api.yaml`](activity-api.yaml) for request and response shapes.

Player ingest:

- `POST /api/v1/player/activity-events`
- `POST /api/v1/player/telemetry`

Reporting:

- `GET /api/v1/activity/overview`
- `GET /api/v1/activity/uptime`
- `GET /api/v1/activity/compliance`
- `GET /api/v1/activity/proof-of-play`
- `GET /api/v1/activity/proof-of-play/summary`
- `GET /api/v1/activity/proof-of-play/export.csv`
- `GET /api/v1/activity/visitors`
- `GET /api/v1/activity/screen-events`
- `GET /api/v1/activity/audit`
- `GET /api/v1/activity/audit/export.csv`

Incidents:

- `GET /api/v1/activity/incidents`
- `GET /api/v1/activity/incidents/analytics`
- `GET /api/v1/activity/incidents/{incidentId}`
- `PATCH /api/v1/activity/incidents/{incidentId}`

Per screen:

- `GET /api/v1/activity/screens/{screenId}`
- `GET /api/v1/activity/screens/{screenId}/timeline`
- `GET /api/v1/activity/screens/{screenId}/telemetry`

Settings:

- `GET|PATCH /api/v1/activity/retention`

Large event lists use a stable `(timestamp, UUID)` cursor. CSV exports are bounded and require Owner or Administrator access.

## Studio query ownership

`apps/dashboard/src/data/activity.ts` owns query keys and options for Overview,
compliance, incident lists, incident detail, and incident analytics.
The typed API domain module owns requests and event normalization.
Incident action invalidation covers incident lists, detail, and analytics.
Range queries use API bounds rather than translated display labels.
The Server owns metric values and historical evidence.
UI components retain permission gates and refresh intervals.
