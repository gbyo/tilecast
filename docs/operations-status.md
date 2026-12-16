# Operational status for native clients

The `/api/v1/operations/*` endpoints give native clients a compact, read-only
view of the fleet. The Apple Watch app, its complications and Smart Stack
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

- Every endpoint needs `screen.read`, except `GET /api/v1/operations/content`,
  which needs `playlist.read` or `layout.read`.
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
- `attention`: the total number of screens that need attention, and the first
  20 screens in the order of Studio Overview.
- `incidents`: the number of active incidents, the count for each severity, and
  the first 10 active incidents. The object is absent without `activity.read`.
- `operations`: the number of active Quick Present overrides, the number of
  active Takeovers, and the deployments that are active or that ended in the
  last 24 hours.

The attention rule reads at most 200 active incidents, ordered by severity.
The incident counts include every active incident.

### Screens

`GET /api/v1/operations/screens` returns every screen with its computed status,
playback health, last contact, now-playing name, synchronization group, and
attention reasons. It also returns the Display Groups that the caller can
reach, with their members inside the screen access of the caller.

`GET /api/v1/operations/screens/{id}` returns one screen:

- `actual`: the presentation and content that the Player reports.
- `expected`: what the playback plan selects now, its source, and the next
  evaluation time. A screen without manifest state has the source `none`.
- `upcoming`: at most three later changes.
- `defaultContent`: the content assigned directly to the screen.
- `overrides`: Quick Present overrides and Takeovers that reach the screen.
  `shown` is `false` for a Takeover that a stronger Takeover suspends.
  `endable` is `true` only for a Quick Present override when the caller can
  assign content, and for an `operator` Takeover. An `emergency` or
  `life_safety` Takeover is never endable from these clients.
- `preview`: the metadata of the latest screenshot. A screenshot is a still
  image with a capture time.
- `incidents`, and the five most recent `commands`.
- `actions`: each quick action with `available` and, when it is not available,
  a `reason`: `permission_denied`, `no_active_credential`, `screen_disabled`,
  `unsupported_by_player`, or `unsupported_by_display`.

### Content

`GET /api/v1/operations/content` lists at most 50 playlists and at most 50
Layouts. The optional `search` parameter filters by name and has at most 120
characters. The optional `type` parameter is `playlist` or `layout`. Other
values answer `422 content_type_invalid`. `ready` is `true` for a playlist with
items and for a Layout with a published revision. Ready items come first. The
Server validates the content again when an action uses it.

### Activity

`GET /api/v1/operations/activity` returns at most 40 items from the last 24
hours, newest first:

- incidents that were opened, acknowledged, or recovered (with `activity.read`),
- commands that failed or expired,
- Player update deployments that ended.

Studio Activity keeps the full history.

### Deployment progress

`GET /api/v1/operations/deployments/{id}` returns one deployment with counts of
its target screens: `targets`, `completed`, `inProgress`, `failed`, `blocked`,
and `cancelled`. The counts add up to `targets`. `completed` includes
`succeeded` and `already_current`. `blocked` includes `waiting_for_permission`,
`waiting_for_user`, and `incompatible`. `terminal` is `true` when the deployment
is completed or cancelled. `updatedAt` is the time of the newest screen state
change. A client must show the counts. It must not calculate a percentage. An
unknown deployment, or a deployment with no target inside the screen access of
the caller, answers `404 deployment_not_found`.

## Shared attention corpus

`packages/api-schema/operations/fleet-attention.json` holds the cases of the
attention rule. The Go test in `internal/opstatus` and the Studio test of
`deriveAttention` run the same cases. Change the rule, the corpus, and both
implementations in one change.
