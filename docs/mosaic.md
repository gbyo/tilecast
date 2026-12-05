# Mosaic

Mosaic is Tilecast's usage and reliability reporting. When an administrator
enables Mosaic, Tilecast Server sends one bounded, aggregate report about once
a day to the Tilecast project. The project uses the reports to measure
adoption, find release regressions, and decide which platforms and features to
support.

Mosaic is optional. It is independent of every other Tilecast feature. Activity,
proof of play, Player monitoring, local diagnostics, and screen health operate
the same way when Mosaic is off. An air-gapped installation operates normally
and sends nothing.

Related documents:

- [ADR: Mosaic](adr/mosaic.md) records the decisions and the rejected options.
- [`apps/mosaic/contract/metrics.json`](../apps/mosaic/contract/metrics.json)
  is the metric registry and the machine-readable data inventory.
- [Mosaic operations](mosaic-operations.md) gives the deployment, monitoring,
  recovery, and shutdown procedures for the collector.
- [Mosaic capacity model](mosaic-capacity.md) gives the measured costs and the
  Cloudflare Free plan budget.

## Architecture

```text
Player ──(existing telemetry, Activity)──▶ Tilecast Server ──(1 signed report/day)──▶ Mosaic collector
                                              │                                        (Cloudflare Worker + D1)
                                              └─ consent, aggregation, schedule          │
                                                                                         ├─ daily aggregation (cron)
                                                                                         ├─ GET /v1/statistics (cached)
                                                                                         └─ /maintainer (Cloudflare Access)
```

1. Players send their existing telemetry to their own Server. Players never
   contact Mosaic.
2. The Server builds one report from records that it already keeps. The report
   contains only fields that the metric registry describes.
3. The Server signs the report with a Mosaic-only ML-DSA-65 key and sends it over
   HTTPS to `https://mosaic.tilecast.org/v1/reports`.
4. The collector verifies the signature, validates the report against the same
   registry, and stores one snapshot row and at most one reliability window row
   for the installation.
5. A scheduled job aggregates each UTC day into project-level aggregates. It
   then builds one published statistics document with small groups suppressed.
6. Public readers get the published document. Maintainers get the
   unsuppressed project-level aggregates through Cloudflare Access.

| Area                                          | Location                                                           |
| --------------------------------------------- | ------------------------------------------------------------------ |
| Metric registry                               | `apps/mosaic/contract/metrics.json`                                |
| Server consent, collection, schedule, signing | `apps/server/internal/mosaic/`                                     |
| Server API                                    | `apps/server/internal/httpapi/mosaic.go`, `/api/v1/system/mosaic*` |
| Server state                                  | migration `00138_mosaic.sql`, table `mosaic_state`                 |
| Studio consent dialog and settings            | `apps/dashboard/src/mosaic/`                                       |
| Collector                                     | `apps/mosaic/`                                                     |

## Consent

### Categories

Mosaic has three categories:

| Category                    | ID             | Contents                                                        |
| --------------------------- | -------------- | --------------------------------------------------------------- |
| Installation statistics     | `installation` | Software versions, screen counts and platforms.                 |
| Reliability and performance | `reliability`  | Playback stability, hardware compatibility and update outcomes. |
| Feature usage               | `features`     | Aggregate counts of widgets, plugins and other features.        |

Installation statistics is the parent category. These rules apply:

- Installation statistics alone is a valid choice.
- Installation statistics with one or both of the other categories is a valid choice.
- A dependent category cannot be on while installation statistics is off.
- When an administrator turns off installation statistics, the Server turns off both dependent categories.
- When an administrator turns installation statistics on again, the dependent categories stay off until an administrator turns them on.

The Server enforces these rules in `Categories.Validate` and in a database
`CHECK` constraint. Studio applies the same rules to its controls. A request
that breaks a rule gets `422 mosaic_dependent_category`.

### States

`mosaic_state.consent` has three values:

| State      | Meaning                        | Reports |
| ---------- | ------------------------------ | ------- |
| `pending`  | No administrator has decided.  | None    |
| `enabled`  | Installation statistics is on. | Yes     |
| `declined` | Every category is off.         | None    |

A new installation and an upgraded installation both start in `pending`. The
consent dialog shows all three categories selected. This selection is a
recommendation (`recommended` in the API). The Server does not store it as a
choice.

These events do not change the state: closing the dialog, signing in,
installing an update, or not answering. Only `PUT
/api/v1/system/mosaic/preferences` changes the state.

An update never resets a decision. The migration creates the row once. Later
migrations must not change `consent` or the category columns.

### Policy versions

`metrics.json` has a `policy` number. Each metric records the policy version
that introduced it. The Server stores the policy version that the
administrator accepted in `mosaic_state.policy_version`.

- The Server leaves out each metric whose `introduced.policy` is greater than the accepted version.
- The collector refuses a report that contains such a metric.
- A version dimension with `namedVersionPolicy` permits only `other` until the administrator accepts that policy. The collector refuses named versions before that policy.
- When the registry policy is greater than the accepted version and reporting is on, the API sets `reviewRequired`. Studio then asks an administrator to review the change.
- An ordinary preference save does not change the accepted policy. To start reporting, or to accept a new policy, the administrator must submit `reviewedPolicyVersion` from the consent dialog. It must match the current registry policy.
- Stopping reporting clears the accepted policy. An administrator can stop reporting without a policy review.
- A declined installation is not asked again.

A material change to the collected data or to its purpose must increase
`policy`.

### Failure diagnostics (policies 2 and 3)

Reliability and performance reporting includes bounded counts of Activity
failure events, failure codes and recovery stall reasons, grouped by Player
family (policy 2). Policy 3 also permits grouping by the producing release
when known, including Activity event counts in playback rows. These distinguish frozen video, missing first render,
silent layout zones, unresponsive renderers and recovery escalation. These
counts describe observations, not unique process crashes. Edge WPE, Android
WebView and Windows WebView2 additionally report host-observed process
failures as a separate Activity event. Known causes include crashes, memory
limit or out-of-memory exits, termination, launch failure and
unresponsiveness, according to each host's available evidence. Android
system kills are not assumed to be out-of-memory. Players store release metadata
when they record events, before upload. Until acceptance of policy 3, the Server
sends Activity counts with version `other`. Historical events without this metadata
and excess release rows use version `other` (Unknown version). The Server does
not infer a release from a later heartbeat.

Only fixed registry vocabulary values are transmitted. Unknown nonempty
codes and reasons become other; missing values are omitted. Raw error
messages, stack traces, arbitrary metadata, content identifiers and individual
event times are never transmitted. The new metric is maintainer-only and is
excluded from public statistics. Accepting the expanded policy restarts the
reliability observation window so no newly eligible historical observations
are shared before acceptance. The existing report preview displays the new
metric when available. Deploy the updated collector before policy-3 Servers.

### Prompt and concurrency

The first account with `system.manage` that opens Studio calls
`POST /api/v1/system/mosaic/prompt`. The Server sets `prompted_at` with a
conditional update, so only one caller gets `show: true`. Other administrators
do not see the dialog. Settings > System shows a pending installation and lets
an administrator decide later.

Studio does not show the dialog in these conditions:

- The account does not have `system.manage`.
- Demo Mode is on.
- The current route is an immersive editor.
- `TILECAST_MOSAIC_DISABLED` is set.

Every preference change sends the `revision` that Studio read. If the stored
revision is different, the Server returns `409 mosaic_preferences_changed` and
keeps the stored decision. Studio then shows the current decision.
The consent dialog also sends the policy version that was current when it
opened. If that version is not current, or a request starts reporting without
this acknowledgement, the Server returns `409 mosaic_policy_review_required`.
An unrelated category change does not accept a new policy or restart the
reliability observation window.

The Server records `mosaic.preferences_updated`,
`mosaic.report_requested`, and `mosaic.deletion_requested` in the audit log.

## Deployment policy

`TILECAST_MOSAIC_DISABLED=true` overrides every stored preference:

- The Server makes no Mosaic network request.
- The prompt is not shown.
- The preferences API returns `409 mosaic_disabled_by_deployment`.
- Studio shows that the deployment disabled Mosaic.

These builds never report, whatever the stored state:

- Development builds (`version.IsRelease()` is false). CI, tests, and local builds are development builds.
- Demo Mode installations.

A release build sends reports only to `https://mosaic.tilecast.org`. The
address is compiled into the Server. A release build ignores
`TILECAST_MOSAIC_ENDPOINT`. A development build uses
`TILECAST_MOSAIC_ENDPOINT` to test against a local or staging collector. The
value must be an HTTPS origin or a loopback HTTP origin.

## Reporting

### Identity

When an administrator first enables reporting, the Server generates:

- a 128-bit random installation identifier, encoded as 22 base64url characters, and
- a 32-byte signing seed from Go `crypto/rand`.

Neither value comes from the Tilecast installation ID, a Player ID, a machine
ID, a hostname, hardware, an account, or an address. The Server stores the key
seed in `mosaic_state.signing_key`. No API response, settings export, preview,
or log contains the seed.
The Server uses HKDF-SHA-256 to derive the ML-DSA-65 seed for this purpose.
An upgraded Server can restore the same public key from a backup made before
rotation. Restore those backups into a Server that supports ML-DSA-65.

### Request signature

The Server signs reports and deletions with ML-DSA-65. The collector also
accepts these legacy headers from older Servers:

| Header                | Value                                             |
| --------------------- | ------------------------------------------------- |
| `Mosaic-Installation` | The installation identifier.                      |
| `Mosaic-Key`          | The Ed25519 public key, base64url, 43 characters. |
| `Mosaic-Timestamp`    | Unix seconds.                                     |
| `Mosaic-Signature`    | Ed25519 signature, base64url, 86 characters.      |

The signed message is:

```text
mosaic-v1\n<METHOD>\n<PATH>\n<UNIX_SECONDS>\n<lowercase hex SHA-256 of the body>
```

The collector uses trust on first use. The first key that reports an
identifier registers that identifier. The collector then refuses any other key
for it with `409 identity_conflict`. When a report or deletion reaches a
record that still holds the Ed25519 key, the upgraded Server tries key
rotation and retries the original request with ML-DSA-65. It never sends
reports or deletions signed with Ed25519. A conflict where neither key matches
uses the existing identity conflict handling.

The collector also accepts ML-DSA-65 with `Mosaic-Algorithm: ML-DSA-65`.
The public key and signature are unpadded base64url encodings of the raw
FIPS 204 values. They have 2603 and 4412 characters, respectively. The
signed prefix is `mosaic-v2\n<installation identifier>` in place of `mosaic-v1`.
The other signed fields stay in the same order.

To rotate a retained identity, send `POST /v1/rotate-key` with the
`installationId` and `publicKey` JSON fields. Sign these exact bytes with the
registered Ed25519 key in the usual headers for this path. Put the new
ML-DSA-65 signature of the same request and timestamp in `Mosaic-New-Signature`.
The collector changes the stored key only if it still matches the old key.
The snapshot, first-seen date, and reliability windows stay with the same
identifier. A retry that proves possession of the installed ML-DSA key
returns success. Report and deletion requests for retained rotated identities
must verify with that key. An expired record follows the existing retention
policy. A retired identity cannot rotate or register again while retained.

The collector refuses a timestamp more than 600 seconds from its clock with
`401 clock_skew`. Because the signature covers the method, the path, and the
body, a captured request cannot be used against another endpoint or with
another body.

The signature proves that one installation sent a series of reports. It does
not prove that the installation is a real Tilecast installation. Anyone can
create identities and send valid fabricated reports. Public statistics are
therefore an estimate. Mosaic does not embed a shared secret in the Server,
because every distributed Server could read it.

### Schedule

- Each installation has a random time of day, `report_offset_minutes`, between 01:00 and 23:00 UTC. Installations that update together do not report together.
- The Server reports once at that time each UTC day, with a jitter of up to 10 minutes.
- The collector can return `intervalHours` between 24 and 720. The Server clamps the value to that range. The collector cannot enable a category, change consent, ask for a metric, run a command, or change the destination. The HTTP client does not follow redirects.
- A worker checks the schedule once a minute. The check reads one row.

### Windows

Window-based counters use fixed UTC windows. A window ends at the most recent
UTC midnight. It starts where the last accepted window ended. It never starts
more than 7 days before its end. Older data is dropped, so an offline Server
never builds a backlog. The first window is the previous UTC day.

A category's counters start at the later of the window start and the time the
category was enabled, rounded up to a five-minute rollup boundary. Nothing from
before consent is counted. If consent started during the window, the report
sets `reliability.coverage.partial`. If a category has no time inside the
window, the report leaves out its window counters.

### Transmission

1. The Server claims a two-minute lease on `mosaic_state`. With several Server replicas on one database, only the replica that holds the lease sends.
2. The Server stores one pending report: an identifier and a window. A retry uses the same identifier and window.
3. The Server builds the report, validates it against the registry, and checks the 32 KiB size limit.
4. The Server reads the consent revision again. If it changed, the Server cancels the report.
5. The Server sends the report with a 30-second limit.

Preference changes cancel a request in progress in the same process. Any
preference change clears the pending report. The next report is built from the
new choice. A report that contains a category that is now off is never sent.

### Responses

| Collector response      | Server action                                               | Status                  |
| ----------------------- | ----------------------------------------------------------- | ----------------------- |
| `2xx`                   | Records success and schedules the next day.                 | `sent`                  |
| `429`                   | Waits for `Retry-After` (1 minute to 7 days) plus a jitter. | `rate_limited`          |
| `503 ingestion_paused`  | Waits for `Retry-After` plus a jitter.                      | `paused_by_collector`   |
| `409 identity_conflict` | Generates a new identity and retries later.                 | `identity_reset`        |
| `401 clock_skew`        | Backs off.                                                  | `clock_skew`            |
| Other `4xx`             | Drops the report and waits for the next day.                | `rejected`              |
| `5xx` or no connection  | Keeps the report and backs off.                             | `collector_unavailable` |

Backoff is exponential with full jitter. It starts at 15 minutes and stops
growing at 24 hours. It is never shorter than one minute. A collector failure
has no effect on startup, playback, or any other Server work. Logs record a
category, never a response body, an address, or a payload value.

### Manual report

`POST /api/v1/system/mosaic/report` sends a report at once. The Server allows
one manual report each hour. A manual report uses a new report identifier. If
its window was already accepted, the collector updates the snapshot and does
not count the window again.

### Preview

`GET /api/v1/system/mosaic/preview` builds the next report with the same code
that sends it, and validates it with the same registry. The preview contains
the real installation identifier when one exists. It never contains the key.
`?categories=` previews another selection. The consent dialog uses this before
an administrator decides.

### Deletion

`POST /api/v1/system/mosaic/deletion`:

1. Moves the current identity to the deletion columns. The installation no longer uses it.
2. Sends a signed `POST /v1/delete`.
3. If the collector is not available, keeps the request and retries with backoff.

If reporting stays on, the next report uses a new identity. The collector
cannot link the new identity to the deleted one. Deletion removes the
installation's snapshot and reliability windows. A short-lived retirement record containing only the random reporting identifier and deletion day prevents in-flight reports from recreating deleted data; cleanup removes it after one full UTC day. Published daily aggregates
that already include the installation are not changed. Cloudflare D1 Time
Travel can restore a database to any point in the last 7 days on the Free
plan, so deleted rows remain in that recovery history for up to 7 days.

### Backups and clones

The Server backup includes `mosaic_state` with the key seed.

- A restored backup on the same installation continues with the same identity. The collector treats a resent window as a duplicate.
- A backup restored on a second, separate installation is a clone. Both installations then report under one identity. The collector keeps the newest snapshot and the first window for each day. To separate a clone, an administrator deletes submitted data on the clone. The clone then gets a new identity.

## Report schema

A report is one JSON object:

```json
{
  "schema": 1,
  "policy": 1,
  "installationId": "3q2-7wAAAAAAAAAAAAAAAA",
  "reportId": "Vb3-LqAAAAAAAAAAAAAAAA",
  "window": { "start": "2026-11-29T00:00:00Z", "end": "2026-11-30T00:00:00Z" },
  "categories": ["installation", "reliability", "features"],
  "installation": { "server": { "version": "0.27.0", "channel": "stable" } },
  "reliability": { "coverage": { "screens": 12, "partial": false } },
  "features": { "content": { "layouts": 8 } }
}
```

Every field below `installation`, `reliability`, and `features` is a metric
in the registry. The metric ID is the field path. Each metric has one type:

| Type        | Value                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `enum`      | One string from a vocabulary.                                                                                                  |
| `version`   | A release version, `X.Y.Z` or `X.Y.Z-beta.N`.                                                                                  |
| `boolean`   | `true` or `false`.                                                                                                             |
| `integer`   | A whole number inside `min` and `max`.                                                                                         |
| `counts`    | An object. Keys come from a vocabulary. Values are bounded whole numbers.                                                      |
| `histogram` | An array with one count for each bucket. Bucket `i` holds values at or below `bounds[i]`. The last bucket holds larger values. |
| `rows`      | A list of at most `maxRows` objects. Each row has unique dimension values and optional measures.                               |

Values that are not in a vocabulary become `other`, or the Server drops them
when the vocabulary has no `other`. A version that is not a release version
becomes `other`. The Server names a marketplace package only when it was
installed from the marketplace and its identifier is in the official catalog.
It sends only the count of every other package.

Mosaic does not collect the organization MFA requirement or whether automatic
backups are enabled. The optional reliability category retains only bounded
counts of successful and failed backup jobs to detect backup regressions.

The Server and the collector both refuse:

- an unknown field at any level,
- a value outside its bounds or vocabulary,
- a fraction, `NaN`, or an infinite number,
- a section for a category that the report does not list,
- a dependent category without installation statistics,
- a metric that the report's policy version does not cover,
- a window that is longer than 7 days, not a whole UTC minute, or ends in the future,
- a body larger than 32,768 bytes.

The registry's row and key limits keep the largest possible valid report below
the size limit. `TestWorstCaseReportFitsTheSizeLimit` builds that report and
checks the bound.

Policy 2 increases the hard limit from 16 KiB to 32 KiB to allow all bounded
failure diagnostics by Player family at the same time as the existing metrics.
The target report size remains 5 KiB. The collector still checks the body size
before it reads the full body, and the metric allowlist and individual limits
remain in effect. The larger body limit does not enable additional fields.

### Missing, unknown and zero

- A missing metric means not observed, not supported, or unknown. It never means zero.
- `0` means the Server observed the measure and counted no occurrences.
- A row measure is present only when at least one contributing record reported it.
- Coverage fields (`reliability.coverage.screens`, the `screens` measure of each row) are the denominators for rates.

## Metric registry

The registry is `apps/mosaic/contract/metrics.json`. The Server embeds a
byte-identical copy in `apps/server/internal/mosaic/metrics.json`.
`TestRegistryMatchesContract` fails when the two copies differ.

Each metric records: `id`, `category`, `type`, bounds, `description`,
`purpose`, `source`, `unit`, `aggregation`, `availability`, `retention`,
`public`, and `introduced`. The registry also lists measurements that are not
collected yet in `notInstrumented`, with the reason.

The vocabularies for Widgets, Data Sources, bundled plugins, and Player
capabilities are allowlists of public first-party identifiers.
`TestVocabulariesCoverReleaseCatalog` fails when a release Widget, Data
Source, bundled plugin, or Player capability is missing from them.

### Changing the registry

A new or changed metric must follow this procedure:

1. Add or change the metric in `apps/mosaic/contract/metrics.json` with every documentation field.
2. If the change adds data or changes its purpose, increase `policy`. Set `introduced.policy` for new metrics, or `namedVersionPolicy` for new release attribution in a version dimension.
3. Copy the file to `apps/server/internal/mosaic/metrics.json`.
4. Add the collection in `apps/server/internal/mosaic/collect.go`.
5. Get a review from a maintainer who did not write the change. The reviewer checks the privacy rules in this document.
6. Deploy the collector before a Server release that sends the metric. An older collector refuses a report with an unknown field.

## What Mosaic never collects

No report and no collector table contains:

- user names, email addresses, user IDs, or account activity,
- organization names, screen names, internal screen IDs, or group names,
- hostnames, domains, configured URLs, IP addresses, MAC addresses, Wi-Fi SSIDs,
- hardware serial numbers, machine IDs, EDID data, or arbitrary hardware strings,
- credentials, API keys, tokens, or environment variable contents,
- filesystem paths,
- media, images, screenshots, frame fingerprints, or luminance values,
- content names, layout names, or displayed text,
- raw logs, stack traces, or error messages,
- private plugin identifiers or plugin configuration,
- location.

These values can exist in the Server's own telemetry. The registry allowlist
keeps them out of the report. `TestReportIsSentOnceSignedAndSanitized` seeds
such values and checks that none reaches a report.

Cloudflare processes connection metadata, such as the client IP address, to
serve each request. The collector uses the client address only as a
rate-limit key for the length of the limit window. It does not store the
address. The Worker has no invocation logs, traces, or Logpush. Reports are
pseudonymous, not anonymous: an installation identifier links the reports of
one installation.

## Collector

### API

| Route                    | Access            | Purpose                                                                     |
| ------------------------ | ----------------- | --------------------------------------------------------------------------- |
| `POST /v1/reports`       | Signed            | Accepts a report.                                                           |
| `POST /v1/delete`        | Signed            | Deletes an installation's retained data. Body: `{"installationId": "..."}`. |
| `GET /v1/statistics`     | Public            | Published statistics document.                                              |
| `GET /v1/statistics.csv` | Public            | Published distributions as CSV.                                             |
| `GET /healthz`           | Public            | Health. No database access.                                                 |
| `/maintainer/*`          | Cloudflare Access | Maintainer page and API.                                                    |

No route returns a single installation's report or identifier.

Successful report responses:

```json
{ "data": { "status": "accepted", "intervalHours": 24 } }
{ "data": { "status": "duplicate", "intervalHours": 24 } }
```

Errors use the Tilecast envelope `{ "error": { "code": "...", "message": "..." } }`.

### Ingestion order

The collector does the cheap checks first. A rejected request never writes to
the database.

1. Rate limit by client address (30 requests a minute).
2. Body size limit, before the body is read in full.
3. Header format and timestamp.
4. Ed25519 and ML-DSA-65 signatures and retention of the same identity through rotation.
5. JSON parse and registry validation.
6. Rate limit by installation (4 a minute), and for a new identifier, a registration limit by client address (5 a minute).
7. Kill switch and daily capacity.
8. One batch: upsert the snapshot, insert the window if it does not overlap a stored window, and count the report.

A report with the same `reportId` as the stored report is a duplicate. The
collector reads one row and writes nothing. A window that overlaps a stored
window is not stored, so a retry or a resend is never counted twice. A newer
snapshot replaces the stored snapshot completely, so a category that the
administrator turned off leaves the snapshot with the next report.

Workers rate limits apply per Cloudflare location. They are not exact global
counters. The daily capacity in `config.max_daily_reports` is a global limit.

### Storage

All tables are `WITHOUT ROWID` and have no secondary indexes. A write touches
one stored row.

| Table           | Rows                                                                        | Retention                                      |
| --------------- | --------------------------------------------------------------------------- | ---------------------------------------------- |
| `installations` | One for each installation: the latest installation and feature snapshot.    | 30 days after last contact, or until deletion. |
| `windows`       | One for each installation and day: the reliability section.                 | 7 days.                                        |
| `daily`         | Three for each day: snapshot aggregate, reliability aggregate, trend point. | Kept. No installation identifiers.             |
| `published`     | One: the published statistics.                                              | Replaced daily.                                |
| `jobs`          | One for each aggregation day.                                               | 30 days.                                       |
| `config`        | One: kill switch, interval, daily capacity.                                 | Kept.                                          |
| `usage`         | One for each day: accepted, new, and deleted counts.                        | 400 days.                                      |

### Aggregation

One cron trigger runs every five minutes. Each run does one bounded slice,
because a Free plan invocation has 10 ms of CPU. The job for day D starts on
D+2, because Servers send day D's window during D+1.

A late reliability window whose original day has already started aggregation (or is older than the current target) is assigned to the UTC day it is accepted instead. Its original start and end remain unchanged for overlap detection. It contributes to the next open daily job rather than being silently discarded or rewriting an already published day. Daily reliability figures are therefore aggregation-day statistics, not exact calendar-day observations when reports are delayed.

1. `snapshots`: reads 100 installations that reported in the active period and merges them.
2. `windows`: reads windows of day D in batches of 200 distinct installations and merges them, counting each installation once per group.
3. `finalize`: writes the daily aggregates and the published statistics.
4. `cleanup`: deletes expired windows, installations, jobs, and usage rows.

The job row holds the phase, the cursor, and the partial aggregate. A failed
slice runs again from the saved cursor.

The active period is 7 days, or one day more than the reporting interval when
the interval is longer.

## Statistical methodology

- Categorical metrics count installations for each value.
- Integer metrics are summed. The aggregate also counts the installations that reported the metric and the installations with a value above zero (adoption).
- Counts metrics are summed for each key. The aggregate counts the installations with a value above zero for each key.
- Histograms are merged bucket by bucket. They are never converted to averages.
- Rows are merged for each set of dimension values. Measures are summed.
- Native Players capture their release family and version with each sample, including offline samples. The Server retains a bounded release-specific playback breakdown alongside its ordinary five-minute rollup. Legacy or unrecognized samples and overflow use version `other` (shown as Unknown version); historical data is never labeled with the latest heartbeat version. Activity events use their observation-time release when valid, but remain counts, not per-release rates. Update outcomes still use the actual target release. The playback row bound is 12 (previously 4); deploy the updated collector before distributing a Server that emits the expanded breakdown.
- Rates use pooled sums: healthy share is the sum of healthy seconds divided by the sum of observed seconds. Mosaic never averages ratios, averages, or percentiles.

Some Player telemetry is already a five-minute average or percentile. Mosaic
does not merge those values. It counts the five-minute rollups in fixed
buckets of the value. For example, `reliability.connectivity.dns` counts
rollups by their 95th percentile DNS time. That count is a valid distribution
of rollups. It is not a distribution of individual DNS lookups.

### Suppression

`MIN_CONTRIBUTORS` is the minimum number of installations for a published
value. It is 10 in production.

- If fewer installations than the minimum report, the published document has `status: insufficient_data` and no figures.
- A value that fewer installations than the minimum report is merged into `other`.
- If only one rare value would go into `other`, the smallest published value also goes into `other`. The total then does not reveal the rare value.
- A single rare value with nothing to merge with is not published.
- Multi-valued count metrics and rows publish only individual entries with at least the minimum number of distinct contributors; they do not pool overlapping groups into an `other` total.
- Integer adoption totals are published only when at least the minimum number of installations report a positive value.
- Reliability summaries are published only for groups with at least the minimum number of installations.

Published statistics describe participating installations only. They do not
describe every Tilecast installation. Installations that turned Mosaic off,
air-gapped installations, and development builds are not included.

### Public statistics

`GET /v1/statistics` returns the published document. Each response is cached
at the Cloudflare location for one hour, so public requests do not query D1.
Each request still counts as a Worker request. A public page must therefore
show a static copy of the document, published on a schedule, and not request
the collector for each visitor. The public page is not part of this change.

## Maintainer interface

`/maintainer` is a page that the Worker serves. Every route below
`/maintainer` requires a Cloudflare Access JWT. The Worker verifies the JWT
signature, issuer, audience, and expiry itself, with `jose`. A hidden path is
not a boundary. Without `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, the interface
returns `503 maintainer_disabled`.

The interface shows:

- release health: comparison of each family's latest release with observed playback (or selected release with playback) against the preceding release with playback in the same channel, and trends by aggregation date,
- release regressions: playback health, renderer crashes and jank for each Player family and version; renderer failure event counts,
- update outcomes for each family, target version and channel, with the failure stage,
- hardware and renderer state for each family,
- observation coverage for each reliability metric,
- installation and feature adoption distributions,
- ingestion counts and the published statistics date,
- the kill switch, the reporting interval, and the daily capacity,
- account quota usage from the Cloudflare GraphQL Analytics API, when a read-only token is configured.

Filters: date range (at most 31 days), Player family, version. The interface
returns project-level aggregates only. A configuration change must come from
the interface's own origin with a JSON body.

Release health compares the selected range of aggregation dates (UTC). An
aggregation bucket contains complete report windows. The collector assigns a
window to its last UTC day or, for late windows, to the arrival day. A bucket
can include playback from before the selected dates. Both releases must have
at least 100 observed playback hours across two buckets with playback and the
configured minimum row contributor count in at least one such bucket.
Select a longer date range for slower reporting intervals.
A warning appears if the renderer crash rate doubles with at least five excess
crashes, or if the healthy share decreases by at least one percentage point.
These are screening rules, not statistical proof or automatic release gates.
Row contributors can include event-only reports and are not distinct
installations across the full range. Crash counts from telemetry buckets with
zero observed hours contribute to the pooled rates, but not to the playback
bucket minimum or release selection. The individual bucket has no rate.
Activity-only rows and unknown versions do not enter comparisons.
The maintainer endpoint calculates the comparisons
from existing daily aggregates. It does not collect extra metrics or retain
individual records.

## Not instrumented

`notInstrumented` in the registry lists the requested measurements that the
Server does not record durably today. The list includes GPU and DRM
capability categories, out-of-memory events, update rollbacks and Legacy to
Edge migration outcomes, network error categories beyond HTTP status class,
Server API and database error counts, offline playback coverage, Studio host
use, and layout zone counts. Each one needs a Server or Player change before
Mosaic can report it.
