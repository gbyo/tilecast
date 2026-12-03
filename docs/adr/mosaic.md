# ADR: Mosaic project telemetry

Status: accepted for implementation. The collector is not deployed. See
[Mosaic](../mosaic.md) for the contract.

## Context

The Tilecast project cannot see how many installations and screens exist,
which Player platforms people use, or whether a release made playback or
updates worse. Tilecast is self-hosted, so the project has no service logs to
read. Operators run Tilecast in schools, libraries, and other organizations
that must know what leaves their network.

The project needs a reporting system with these properties:

- No data leaves an installation until an administrator decides.
- Tilecast stays fully self-hostable. An air-gapped installation works normally.
- The data is bounded, aggregate, and reviewable before it leaves.
- The collector runs on the Cloudflare Free plan.

## Decision

1. The Server, not the Player, reports. Players already send telemetry to their own Server. One report for each installation each day keeps the collector load proportional to installations, not screens.
2. One installation-level consent record with three categories. Installation statistics is the parent of the two other categories. The Server enforces the rules.
3. One machine-readable metric registry, `apps/mosaic/contract/metrics.json`, is the outbound allowlist and the inbound schema. The Server and the collector run the same validation rules on it. A report can contain only registered metrics.
4. A Mosaic-only identity uses a random identifier and a signing key from the Go standard library. The collector uses trust on first use. The [request signature protocol](../mosaic.md#request-signature) specifies ML-DSA-65 and the Ed25519 transition.
5. A Cloudflare Worker with D1 as the store. Rows are kept per installation, not per metric or event. Reliability data is stored as fixed, non-overlapping windows.
6. Aggregation runs in bounded cron slices, because a Free plan cron invocation has 10 ms of CPU.
7. Public statistics are one precomputed, suppressed document. Maintainers get project-level aggregates through Cloudflare Access.

## Options that were not chosen

- **Player reports directly.** Rejected. It multiplies requests by the number of screens, adds a network destination to every Player, and needs Player consent paths.
- **A shared secret in each Server to authenticate reports.** Rejected. Every distributed Server could read the secret, so it proves nothing.
- **Cloudflare KV as the installation store.** Rejected. The Free plan allows 1,000 KV writes a day, much less than one write for each daily report.
- **Workers Analytics Engine as the authoritative store.** Rejected. Its retention and deletion behavior does not support deletion of one installation's data on request.
- **Durable Objects for each installation.** Rejected. It adds storage objects without a benefit over D1 rows, and aggregation must still read every installation.
- **Hono for routing.** Not used. The collector has six routes, and the Setup Relay uses plain `fetch` handlers. Hono would add a dependency without removing code.
- **Zod for request validation.** Not used. A Zod schema would duplicate the registry. The registry-driven validator keeps one source of truth for both sides.
- **An analytics framework (for example a hosted product analytics service).** Rejected. It needs a proprietary service, collects much more than Mosaic needs, and cannot enforce the registry.

## Dependencies

- Collector: `jose` (MIT) verifies Cloudflare Access JWTs. It is the standard JOSE library for Workers. Writing JWT and JWKS handling by hand was rejected.
- Collector tooling: `wrangler`, `@cloudflare/vitest-plugin`, `vitest`, and `@cloudflare/workers-types`, at the versions that the Setup Relay uses.
- Server: Go standard library only (`crypto/ed25519`, `crypto/rand`, `net/http`).
- Studio: existing dependencies only.

## Reused designs

These projects informed the design. No code was copied from them.

- Home Assistant analytics: opt-in categories with a required base category, a Worker collector, and queued aggregation into a published document.
- Go telemetry: a reviewed, versioned allowlist of collected data, and upload only after an explicit opt-in.
- kOlapsis/shm: an Ed25519 key for each instance, registered on first use, for signed snapshots.
- duyet/telemetry: daily rollups in D1 instead of a row for each event.

## Consequences

- Statistics describe participating installations only, and fabricated installations can affect them.
- New metrics need a registry change, a review, and a collector deployment before a Server release sends them.
- Several requested measurements need new Server or Player instrumentation first. The registry lists them in `notInstrumented`.
- The public statistics page is a separate change. It must use a static copy of the published document.
