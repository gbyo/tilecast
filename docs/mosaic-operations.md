# Mosaic operations

## ML-DSA-65 rollout

Deploy and qualify the collector before releasing a Server that sends
ML-DSA-65. Keep `webcrypto_modern_algorithms` enabled in all Worker
environments. Legacy Servers continue to send Ed25519 reports to this
collector. After a Server rotates its identity, recover the collector with
ML-DSA-65 support and the current D1 key bindings.

The pinned local workerd verified Go-generated signatures. On macOS ARM64,
20 batches of 1000 verifications measured 0.27 ms median and 0.32 ms p95 per
verification, using batch averages and including header parsing, body hashing,
and key import. Rotation needs two verifications. The Worker dry run reported
40.95 KiB compressed. Compare actual staging CPU and errors with the
[Workers Free limits](https://developers.cloudflare.com/workers/platform/limits/)
before activation. Local measurements exclude D1 request work and production
runtime overhead.

This document gives the procedures to deploy, monitor, recover, and shut down
the Mosaic collector in `apps/mosaic/`. The contract is in
[Mosaic](mosaic.md). The cost model is in
[Mosaic capacity model](mosaic-capacity.md).

The collector is not deployed. Released Servers send reports only to
`https://mosaic.tilecast.org`. Until a maintainer completes this procedure,
that address does not answer, and Servers back off without effect on any
other feature.

Do not create paid resources or enable billing. Every resource here is on the
Cloudflare Free plan.

## Environments

| Environment | Worker                             | Hostname                      | D1 database      |
| ----------- | ---------------------------------- | ----------------------------- | ---------------- |
| Local       | `tilecast-mosaic` (`wrangler dev`) | `localhost:8787`              | local `mosaic`   |
| Staging     | `tilecast-mosaic-staging`          | `mosaic-staging.tilecast.org` | `mosaic-staging` |
| Production  | `tilecast-mosaic`                  | `mosaic.tilecast.org`         | `mosaic`         |

## Bindings and secrets

| Name                             | Kind                    | Purpose                                                                         |
| -------------------------------- | ----------------------- | ------------------------------------------------------------------------------- |
| `DB`                             | D1 binding              | The collector database.                                                         |
| `IP_LIMITER`                     | Rate limit, 30 a minute | Requests for each client address.                                               |
| `REGISTRATION_LIMITER`           | Rate limit, 5 a minute  | New identifiers for each client address.                                        |
| `INSTALLATION_LIMITER`           | Rate limit, 4 a minute  | Requests for each installation.                                                 |
| `ENVIRONMENT`                    | Variable                | `development`, `staging` or `production`.                                       |
| `MIN_CONTRIBUTORS`               | Variable                | Minimum installations for a published value. 10 in production.                  |
| `SNAPSHOT_BATCH`, `WINDOW_BATCH` | Variables               | Rows in one aggregation slice.                                                  |
| `ACCESS_TEAM_DOMAIN`             | Variable                | The Cloudflare Access team domain, for example `tilecast.cloudflareaccess.com`. |
| `ACCESS_AUD`                     | Variable                | The Access application audience tag.                                            |
| `CLOUDFLARE_API_TOKEN`           | Secret, optional        | Read-only Account Analytics token for the quota panel.                          |
| `CLOUDFLARE_ACCOUNT_ID`          | Secret, optional        | Account for the quota panel.                                                    |
| `D1_DATABASE_ID`                 | Secret, optional        | Database for the quota panel.                                                   |

`ACCESS_JWKS` is for local development and tests only. The Worker ignores it
outside the `development` environment.

Keep the database IDs, the account ID, and the tokens out of the repository.
Put the database IDs into `wrangler.jsonc` only in the deployment checkout or
in the deployment workflow environment. Do not commit them.

## Local development

```sh
cd apps/mosaic
npm ci
npm run migrate:local
npm run dev
```

Point a development Server at the local collector:

```sh
TILECAST_MOSAIC_ENDPOINT=http://127.0.0.1:8787 make dev-server
```

A release build ignores `TILECAST_MOSAIC_ENDPOINT`.

## Deploy

Do these steps once for each environment. The commands use staging. For
production, use `mosaic` and `--env production`.

1. Sign in to the Cloudflare account that owns `tilecast.org`:

   ```sh
   cd apps/mosaic
   npx wrangler login
   ```

2. Create the database:

   ```sh
   npx wrangler d1 create mosaic-staging
   ```

   Put the returned `database_id` in the `staging` section of `wrangler.jsonc`
   in the deployment checkout.

3. Apply the migrations:

   ```sh
   npx wrangler d1 migrations apply mosaic-staging --remote --env staging
   ```

4. Make sure that each `namespace_id` of the rate limits is not used by another Worker in the account. Change it if it is.

5. Deploy. The custom domain route creates the DNS record and the certificate:

   ```sh
   npm run deploy:staging
   ```

6. Check the result:

   ```sh
   curl -s https://mosaic-staging.tilecast.org/healthz
   curl -s https://mosaic-staging.tilecast.org/v1/statistics
   ```

   The first command returns `{"data":{"status":"ok"}}`. The second returns
   `{"data":{"status":"not_available"}}` until the first aggregation day.

7. Point a development Server at staging with `TILECAST_MOSAIC_ENDPOINT=https://mosaic-staging.tilecast.org`. Enable Mosaic in Studio and select **Send report now**. Settings > System shows `Sent`.

## Protect the maintainer interface

1. In Cloudflare Zero Trust, create a self-hosted Access application for `mosaic.tilecast.org/maintainer`. Add a policy that allows only the maintainers.
2. Copy the application audience (AUD) tag.
3. Set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` for the environment in `wrangler.jsonc` and deploy again.
4. Open `https://mosaic.tilecast.org/maintainer`. Access asks you to sign in. The page loads.
5. Check the Worker check: request `/maintainer/api/summary` without the Access cookie, for example from a `curl` command. The result must be `403`.

Without both variables, every maintainer route returns `503
maintainer_disabled`.

For the optional quota panel, create a token with the **Account Analytics:
Read** permission only. Then set the secrets:

```sh
npx wrangler secret put CLOUDFLARE_API_TOKEN --env production
npx wrangler secret put CLOUDFLARE_ACCOUNT_ID --env production
npx wrangler secret put D1_DATABASE_ID --env production
```

## Observability settings

`wrangler.jsonc` sets `observability.enabled` to `false` in every environment.
Do not enable Workers Logs, traces, Tail Workers, or Logpush for this Worker.
Request headers contain installation identifiers, and logs keep client
addresses. Use the Cloudflare dashboard metrics (request counts, status codes,
CPU time) and the D1 metrics. They contain no request content.

## Monitor quota

Check these values every week, and every day after a Server release:

- The maintainer interface: accepted reports, new installations, and the Cloudflare quota table.
- The D1 database metrics in the dashboard: rows read, rows written, and size. Compare them with the capacity model.
- The Worker metrics: requests, errors, CPU time of the cron trigger.

Act at these levels:

| Value           | Level                              | Action                                                                       |
| --------------- | ---------------------------------- | ---------------------------------------------------------------------------- |
| D1 rows written | Above 60,000 a day                 | Increase the reporting interval in the maintainer interface.                 |
| Worker requests | Above 60,000 a day                 | Increase the reporting interval. Check for abuse in the status code metrics. |
| D1 size         | Above 300 MB                       | Increase the interval. Consider a shorter window retention.                  |
| Cron CPU        | Near 10 ms                         | Decrease `SNAPSHOT_BATCH` and `WINDOW_BATCH`.                                |
| Aggregation     | `published` date older than 3 days | Change the trigger to every minute.                                          |

A new interval reaches each Server with its next accepted report.

## Back up and recover

D1 Time Travel keeps 7 days of history on the Free plan.

To recover from a bad migration or bad data:

1. Pause ingestion in the maintainer interface.
2. Find the restore point:

   ```sh
   npx wrangler d1 time-travel info mosaic --env production --timestamp=<RFC 3339 time>
   ```

3. Restore:

   ```sh
   npx wrangler d1 time-travel restore mosaic --env production --bookmark=<bookmark>
   ```

4. Resume ingestion.

A restore can bring back data that installations deleted after the restore
point. After a restore, ask the deletion requests that arrived after the
restore point to be repeated. Servers with a pending deletion retry on their
own until the collector confirms it.

Do not export the database to a file that leaves Cloudflare. The `daily` table
holds no installation identifiers. To keep long-term statistics outside D1,
export only `daily` and `published`:

```sh
npx wrangler d1 execute mosaic --env production --remote \
  --command "SELECT day, kind, data FROM daily" --json > mosaic-daily.json
```

## Roll back

1. List the deployments:

   ```sh
   npx wrangler deployments list --env production
   ```

2. Roll back to the previous version:

   ```sh
   npx wrangler rollback --env production
   ```

A rollback does not undo a D1 migration. Migrations must stay compatible with
the previous Worker version for one release. If a migration must be undone,
use Time Travel.

## Pause and shut down

To pause ingestion: select **Pause ingestion** in the maintainer interface.
The collector answers `503 ingestion_paused` with `Retry-After: 86400`.
Servers keep their pending report and try again a day later.

To shut the collector down permanently:

1. Pause ingestion.
2. Publish a Server release that removes the reporter, or that sets the reporting off by default.
3. Wait for the release to reach most installations.
4. Delete the Worker and its route:

   ```sh
   npx wrangler delete --env production
   ```

5. Delete the database. The project keeps only an export of `daily` if it decides to keep historical statistics.

   ```sh
   npx wrangler d1 delete mosaic
   ```

After the Worker is deleted, Servers that still report get no answer and back
off to one attempt a day. They have no other effect.

## Public statistics

The public statistics page is not part of this change. When it is built, it
must not request the collector for each visitor. Each request is a Worker
request against the daily limit. Publish a static copy of
`/v1/statistics` with the documentation site on a schedule instead. The
statistics deployment is independent of Tilecast releases.
