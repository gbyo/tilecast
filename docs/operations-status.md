# Operational status for native clients

The `/api/v1/operations/*` endpoints give native clients a compact view of the
fleet. Every endpoint reads, except the Display Group command. The Apple Watch app, its complications and Smart Stack
widgets, and Player update Live Activities use them. Tilecast Studio does not
use them. Studio keeps its own endpoints.

The projections do not make a second health, playback, or incident model. The
Server composes each response from the authority that owns the value:

| Value                                                                                            | Authority                                                               |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Screen status (`online`, `recent`, `stale`, `offline`, `disabled`, `revoked`, `awaiting_player`) | `internal/devices/status.go`                                            |
| Playback health                                                                                  | `activityreport.ClassifyScreen` through `activityreport.CurrentScreens` |
| Fleet playback counts                                                                            | `activityreport.FleetHealth`, the same counts as Studio Overview        |
| Attention                                                                                        | `internal/opstatus.Attention`, the rule of Studio Overview              |
| Expected playback                                                                                | the playback plan inspector (`internal/playbackplan`)                   |
| Default content                                                                                  | the screen assignment (`internal/playlists`)                            |
| Temporary content                                                                                | Quick Present overrides (`internal/presentations`)                      |
| Takeovers                                                                                        | Takeover records and the shared suspension rule                         |
| Incidents                                                                                        | the incident records of [Activity](activity.md)                         |
| Commands                                                                                         | persistent Player commands                                              |
| Player update progress                                                                           | `screen_update_states`, counted by `opstatus.DeploymentCounts`          |

## Authentication and authorization

Every operations endpoint is a management route behind `requireUser`. A
request can use an enrolled Studio session or a bearer credential with `read`
scope. See [Management authentication](api.md#management-authentication).

- Every `GET` endpoint needs `screen.read` and `read` scope, except
  `GET /api/v1/operations/content`, which needs `playlist.read` or
  `layout.read`. `POST /api/v1/operations/groups/{id}/commands` needs
  `screen.manage` and `write` scope.
- Responses carry `Cache-Control: no-store`, because each one depends on the
  account and its screen access.
- Each response contains only the screens, Display Groups, incidents, and
  deployments inside the screen access of the caller. The rules are the rules
  of [Access control](access-control.md).
- `GET /api/v1/operations/screens/{id}` applies the screen object rule. A
  screen outside the screen access of the caller answers `404`.
- Incidents appear only when the caller holds `activity.read`.
- The `permissions` object tells the client which actions to offer. The Server
  still checks each action on its own endpoint.

## Open schemas

Each schema in the OpenAPI contract is open. A client must ignore a property
that it does not know. A string vocabulary, for example a status or a reason,
can get new values. A client must show a neutral state for a value that it does
not know. It must not fail to decode the response.

## Endpoints

### Fleet

`GET /api/v1/operations/fleet` returns:

- `installationId` and `installationName`.
- `screens`: the total, the number of online screens, and the count for each
  computed status. `online` counts live Player connections in the presence hub.
- `playback`: the fleet playback counts.
- `recap`: the one-sentence summary of Studio Overview, as facts. `kind` is
  one of `allOnline`, `mostOnline`, `someOnline`, `fewOnline`, `noneOnline`,
  `allOnlineHealthyPlayback`, `allOnlineNoHealthyPlayback`, `singleScreen`,
  `singleScreenHealthyPlayback`, and `singleScreenNoHealthyPlayback`.
  `attention.kind` is `none`, `exact`, or `atLeast`. The count is a floor
  (`atLeast`) when the caller cannot read Activity, because incidents are not
  included. The object is absent when the caller can reach no screen. The
  client chooses and translates the words.
- `attention`: the total number of screens that need attention, and the first
  20 screens in the order of Studio Overview.
- `incidents`: the number of active incidents, the count for each severity, and
  the first 10 active incidents. The object is absent without `activity.read`.
- `operations`: the number of active Quick Present overrides, the number of
  active Takeovers, and the deployments that are active or that ended in the
  last 24 hours.

The screen total, the status counts, and attention read every screen inside the
screen access of the caller, not only the first 500 that Studio lists. The
attention rule reads every active incident. Only the incident list in the
response has a limit.

### Screens

`GET /api/v1/operations/screens` returns every screen with its computed status,
playback health, last contact, now-playing name, synchronization group, and
attention reasons. Each screen also has `preview`, the state of its latest
screenshot, read for all rows in one query. It also returns the Display
Groups that the caller can reach, with their members inside the screen
access of the caller.

`GET /api/v1/operations/screens/{id}` returns one screen:

- `actual`: the presentation and content that the Player reports.
- `expected`: what the playback plan selects now, its source, and the next
  evaluation time. A screen without manifest state has the source `none`.
- `upcoming`: at most three later changes.
- `defaultContent`: the content assigned directly to the screen. Content that
  the screen inherits from a Display Group is part of `expected`, and the
  field is absent when the screen has no direct assignment.
- `overrides`: Quick Present overrides and Takeovers that reach the screen.
  `shown` is `false` for a Takeover that a stronger Takeover suspends, and for
  a Quick Present override that the playback plan does not select, for example
  one under a Takeover. `endable` is `true` only when the caller can assign
  content and the cancel route accepts the caller, which needs access to every
  screen that the override affects. A Takeover must also be an `operator`
  Takeover. An `emergency` or `life_safety` Takeover is never endable from
  these clients.
- `preview`: the metadata of the latest screenshot. A screenshot is a still
  image with a capture time. The object has `status`, `imageAvailable`,
  `capturedAt`, `width`, `height`, `failureStatus`, `protected`,
  `captureAvailable`, and `captureReason`. `protected` is `true` when the
  Player reported protected content; the image route then refuses.
  `captureAvailable` is `false` when a capture request cannot reach the
  Player, and `captureReason` says why: `no_active_credential`,
  `screen_disabled`, `protected_content`, `unsupported_by_player`, or
  `not_connected`.
- `presentations`: the Studio presentations that a native client can open for
  the screen, each with `id`, `path`, `available`, and, when it is not
  available, a `reason`. `watch_live` is Studio's Live Stream. It needs write
  scope, and its reason is the preview's `captureReason` when the Player
  cannot stream. `show_now` is Studio's Quick Present for the screen, present
  only when the caller can assign content. A client ignores an `id` it does
  not know, and opens only a `path` below `/__native/modal`. The paths are in
  `packages/api-schema/operations/studio-paths.json`.
- `incidents`, and the five most recent `commands`.
- `commandActions`: the Player command catalog entries that the screen's
  platform supports, with localized text, availability, confirmation, and
  parameters. See [Native screen management](native-screen-management.md).
- `actions`: each quick action with `available` and, when it is not available,
  a `reason`: `permission_denied`, `no_active_credential`, `screen_disabled`,
  `unsupported_by_player`, `command_limit_reached` when the screen has the
  maximum number of pending commands, or `unsupported_by_display`.

### Overview

`GET /api/v1/operations/overview` returns the parts of Studio Overview that
the fleet response does not have. The native Overview reads it together with
the fleet response and content health. Each part uses the rule of Studio, on
the Server:

- `accountId`: the identifier of the signed-in account. A client uses it to
  keep local Overview preferences apart for each account. It is not a
  credential.
- `overrides`: the active Show Now sessions that the caller can see and the
  active Takeovers that reach a screen inside the screen access of the
  caller. Takeovers come first, then the newest. The list has at most 20
  items. `overridesTotal` is the full count. A Takeover has its `class`.
- `upcoming`: the next five times at which an enabled schedule of the caller
  starts or ends, by the rule of Studio Overview, with the default time zone
  of the installation. Each item names at most three targets and has
  `targetCount`. The rule does not resolve priority between overlapping
  schedules. The object is absent without `schedule.read`.
- `recommendations`: the recommendations of Studio Overview. Each item has
  `id`, the `studioPath` to open, an optional `count`, and `subject`.
  `subject` names the affected set. A client that keeps a dismissal stores
  the `id` and the `subject`, and shows the recommendation again when the
  `subject` changes. A fact that the caller cannot read is unknown, and its
  recommendation is absent. For example, the backup recommendation needs
  `system.backups` and `admin` scope.
- `setup`: the first-run checklist, with the steps `screen`, `content`,
  `assign`, and `playback`. The object is absent when every step is complete.
- `presentations`: `add_screen`, guided screen pairing, with its native
  presentation path. It is unavailable with the reason `permission_denied`
  when the caller cannot pair screens.

The endpoint needs `screen.read` and `read` scope.

### Content

`GET /api/v1/operations/content` lists at most 50 playlists and at most 50
Layouts. The optional `search` parameter filters by name and has at most 120
characters. The optional `type` parameter is `playlist` or `layout`. Other
values answer `422 content_type_invalid`. `ready` is `true` for a playlist whose
published version has items and for a Layout with a published revision. A draft
in the editor does not change it. Ready items come first, before the limit of
50 applies, so newer items that cannot play do not hide a ready match. The
Server validates the content again when an action uses it.

### Activity

`GET /api/v1/operations/activity` returns at most 40 items from the last 24
hours, newest first:

- incidents that were opened, acknowledged, or recovered (with `activity.read`),
- commands that failed or expired,
- Player update deployments that ended or were cancelled.

The time of an incident is when it recovered, when it was acknowledged, or else
when it last failed. The 24-hour window, the order, and the limit all use that
time. The time of a cancelled deployment is the time of the cancellation, and
`completedAt` of a cancelled deployment has the same value. Studio Activity
keeps the full history.

### Deployment progress

`GET /api/v1/operations/deployments/{id}` returns one deployment, and its
counts and target list come from one database snapshot, with counts of
its target screens: `targets`, `completed`, `inProgress`, `failed`, `blocked`,
and `cancelled`. The counts add up to `targets`. `completed` includes
`succeeded` and `already_current`. `blocked` includes `waiting_for_permission`,
`waiting_for_user`, and `incompatible`. `terminal` is `true` when the deployment
is completed or cancelled. `updatedAt` is the time of the newest screen state
change. A client must show the counts. It must not calculate a percentage. An
unknown deployment, or a deployment with no target inside the screen access of
the caller, answers `404 deployment_not_found`.

### Display Groups

`GET /api/v1/operations/groups/{id}` returns one Display Group: its summary,
its member rows in the same shape as the screen list, including `preview`,
its overrides and recent commands, each group action with its
`fingerprint`, and `presentations`. The group's `presentations` has
`show_now`, Studio's Quick Present for the group, when the caller can assign
content.

### Display Group commands

`POST /api/v1/operations/groups/{id}/commands` queues one command for each
eligible member. The request has `type`, the `fingerprint` of the action in
the group projection, and an `idempotencyKey`. The group decision and the
member plan are read in one transaction, so the plan is the set that the
decision covered.

The Server stores the accepted plan under the key for 24 hours, and the
outcome of each member when all members were processed. A repeated request with
the key returns that plan and those outcomes. It does not queue commands for
members that joined later, does not queue a command again after command history
was cleaned up, and reports a member that the queue limit refused as `failed`.
A request that completed only some members resumes the stored plan. A key
belongs to one group, command, fingerprint, and caller. A request with the key
and a different command, fingerprint, or caller answers `409
group_action_conflict`. A new key with a fingerprint that no longer matches
answers `409 group_preview_stale`. An identify command carries a
`durationSeconds` of at most 30 and at most the configured maximum.

## Shared corpora

`packages/api-schema/operations/fleet-attention.json` holds the cases of the
attention rule. The Go test in `internal/opstatus` and the Studio test of
`deriveAttention` run the same cases. Change the rule, the corpus, and both
implementations in one change.

The rules of the Overview also have shared corpora in the same directory:

| Corpus                  | Go                         | Studio                                      |
| ----------------------- | -------------------------- | ------------------------------------------- |
| `overview-recap.json`   | `opstatus.DeriveRecap`     | `deriveRecap` in `components/overview/`     |
| `upcoming-changes.json` | `opstatus.UpcomingChanges` | `upcomingChanges` in `components/overview/` |
| `guidance.json`         | `opstatus.Guidance`        | `deriveGuidance` in `guidance/model.ts`     |

The same rule applies: change a rule, its corpus, and both implementations in
one change. Screens of equal rank sort by lowercase name in
Unicode code point order, then by name. Neither implementation uses locale
collation.
