# Mosaic collector

Mosaic is Tilecast's usage and reliability reporting. This package is the
collector: a Cloudflare Worker with a D1 database. It accepts signed reports
from Tilecast Servers, keeps bounded data for each installation, aggregates it
each day, and publishes suppressed statistics.

- [`docs/mosaic.md`](../../docs/mosaic.md) is the contract: consent, report schema, signing, storage, and statistics.
- [`contract/metrics.json`](contract/metrics.json) is the metric registry. The Server embeds a copy in `apps/server/internal/mosaic/metrics.json`. The two files must stay identical.
- [`docs/mosaic-operations.md`](../../docs/mosaic-operations.md) gives the deployment, recovery, and shutdown procedures.
- [`docs/mosaic-capacity.md`](../../docs/mosaic-capacity.md) gives the measured Free plan costs.

This package is not an npm workspace. It has its own lockfile, so the Workers
toolchain does not enter the root install.

```sh
npm ci
npm run typecheck
npm test               # runs in the Workers runtime through Miniflare
npm run workload       # the 5,000-installation synthetic workload only
npm run cpu-estimate   # CPU time of one aggregation slice, in Node
npm run check          # builds the Worker without a deploy
npm run migrate:local
npm run dev            # serves the collector on localhost:8787
```

After a change to `wrangler.jsonc`, run
`npx wrangler types --include-runtime=false` and commit
`worker-configuration.d.ts`.

The tests never contact Cloudflare or a deployed collector.
