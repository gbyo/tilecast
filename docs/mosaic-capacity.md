# Mosaic capacity model

This document gives the Cloudflare cost of the Mosaic collector. The
measured values come from the synthetic workload in
`apps/mosaic/test/workload.test.ts`. The test runs 5,000 deterministic
installations through the real request handler and the real daily job, in
Miniflare with local D1. The test reads D1's own `rows_read` and
`rows_written` values for each query. No production service is contacted.

Run it again after a change to the schema, the queries, or the registry:

```sh
cd apps/mosaic
npx vitest run test/workload.test.ts --silent=false --reporter=verbose
```

## Free plan limits

Cloudflare documentation, read on 2026-11-30:

| Limit            | Free plan                                       |
| ---------------- | ----------------------------------------------- |
| Worker requests  | 100,000 a day, reset at 00:00 UTC               |
| Worker CPU       | 10 ms for each request and each cron invocation |
| Cron triggers    | 5 for each account                              |
| D1 rows read     | 5,000,000 a day                                 |
| D1 rows written  | 100,000 a day. An index write is an extra row.  |
| D1 database size | 500 MB                                          |
| D1 storage       | 5 GB for each account                           |
| D1 Time Travel   | 7 days                                          |

When D1 reaches a daily limit, every query fails until 00:00 UTC. Limits are
shared by every Worker and database in the account.

## Measured values (5,000 installations)

These measurements predate the removal of MFA scope and scheduled backup
configuration from the report. The workload now omits both fields; the
original measurements are retained as a baseline until the workload is rerun.

| Measurement                                | Value                                                     |
| ------------------------------------------ | --------------------------------------------------------- |
| Report size                                | 2,016 bytes average, 2,672 bytes p95, 2,739 bytes maximum |
| Largest valid report (original registry)   | 14,879 bytes                                              |
| Accepted report                            | 2.48 rows read, 2.74 rows written, 4.7 queries            |
| Retried report (duplicate)                 | 2 rows read, 0 rows written                               |
| Rejected report                            | 0 rows written                                            |
| Daily job, all slices                      | 73 slices: 69,724 rows read, 7,499 rows written           |
| Snapshot phase                             | 52 slices, 5,154 rows read                                |
| Window phase (7 days stored)               | 19 slices, 29,870 rows read                               |
| Cleanup phase (one day of windows deleted) | 34,692 rows read, 7,423 rows written                      |
| 100 public statistics requests             | 1 query, 1 row read                                       |
| Stored snapshot                            | about 990 bytes for each installation                     |
| Stored window                              | about 1,060 bytes for each window                         |

In the test, 75% of installations share reliability data and 60% share
feature usage.

The CPU time of one cron slice is an estimate. Workers do not advance the
clock during execution, so the test cannot measure it. `npm run cpu-estimate`
runs the same aggregation code in Node: a 100-installation snapshot slice took
1.5 ms and a 200-window slice took 1.4 ms on an Apple Silicon computer. A slice
on Cloudflare can be slower. The slice sizes `SNAPSHOT_BATCH` and
`WINDOW_BATCH` can be decreased without a code change.

## Daily totals

The model uses the measured values. Reports are daily unless the interval
column says otherwise. W is one window for each reliability-sharing
installation for each reporting day.

| Installations | Interval | Worker requests | D1 rows written | D1 rows read | Stored data | Cron slices |
| ------------- | -------- | --------------- | --------------- | ------------ | ----------- | ----------- |
| 5,000         | 24 h     | 5,500           | 21,000          | 83,000       | 33 MB       | 73          |
| 10,000        | 24 h     | 10,800          | 42,000          | 165,000      | 66 MB       | 145         |
| 20,000        | 24 h     | 21,300          | 85,000          | 330,000      | 130 MB      | 280         |
| 50,000        | 72 h     | 17,800          | 71,000          | 310,000      | 145 MB      | 565         |
| 100,000       | 168 h    | 15,300          | 61,000          | 325,000      | 180 MB      | 1,055       |

Notes on the model:

- Worker requests are reports, plus 5% retries, plus 288 cron runs. Public statistics requests are not included. They also count as Worker requests.
- Rows written are 2.74 for each report, plus the job: about 1.5 for each report received that day, most of it the cleanup delete.
- Rows read are 2.5 for each report, plus the job: about 1 for each active installation, plus about 2.45 for each stored window (the window scan and the cleanup scan).
- Stored data is about 1 KB for each installation snapshot, plus 7 days of windows at about 1.06 KB each.
- Every slice of the job must run inside one day. One trigger every 5 minutes gives 288 slices a day. At 20,000 installations the job needs 280 slices, so change the trigger to every minute (1,440 slices a day) before that size. Larger slices are possible after a CPU check.

At 20,000 daily installations, rows written are 85% of the Free plan. Other
Workers in the same account share that limit, so set `intervalHours` to 48 at
that size if the account has other D1 work. At 50,000 installations a daily
interval needs about 210,000 rows written, which is above the Free plan, so the
model uses 72 hours. At 100,000 installations a weekly interval (168 hours)
keeps every value inside the Free plan. Each reliability window then covers up
to 7 days.

## Protection against overload

- A rejected request writes nothing. Abuse costs Worker requests and CPU, not D1 writes.
- The per-address and per-installation rate limits stop most repeated traffic. They are per Cloudflare location, so they are not exact global limits.
- `config.max_daily_reports` is a global cap on accepted reports for each UTC day. The default is 20,000. After the cap, the collector answers `503 capacity_reached` with a `Retry-After` past the next UTC midnight plus a random spread of up to 6 hours.
- When D1 fails, for example at a daily limit, the collector answers `503` with the same spread. Servers honor `Retry-After` and add jitter, so a quota reset does not cause a retry storm.
- The kill switch (`config.ingestion_enabled`) stops ingestion at once and tells Servers to wait one day.
- The collector never enables billing or upgrades the account. No public service can guarantee availability or immunity to quota exhaustion.

## Assumptions to check after deployment

- The measured rows read and written come from local D1. Compare them with the D1 analytics of the deployed database during the first week.
- The CPU estimate comes from Node. Check the Worker CPU time in the Cloudflare dashboard for the cron trigger.
- Public statistics requests count as Worker requests. A public page must use a static copy.
