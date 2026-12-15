---
name: tilecast-api
description: Implement or audit Tilecast Server REST API, Go domain services, PostgreSQL migrations, authentication, capability authorization, generated OpenAPI clients, and Player protocol changes.
---

# Change a Server API

Read [API](../../../docs/api.md), [Access control](../../../docs/access-control.md), and [Architecture](../../../docs/architecture.md). For Player or pairing, read [Player protocol](../../../docs/player-protocol.md) and [Device credential security](../../../docs/device-credential-security.md).

1. Identify the route, principal type, capability and object-scope rule, domain service, transaction boundary, data model and consumers. Trace Studio, CLI, generated clients and Players as applicable. Keep HTTP handlers thin and request/response types separate from database rows.
2. Preserve session/CSRF, OAuth/PAT ceilings, Player credentials, installation identity, and pairing boundaries. Enforce authorization on the Server including list, detail, mutation, bulk and indirect service calls. Use the existing predicate and capability vocabulary; do not compare role names as permissions.
3. Preserve strict decoding, bounded requests, typed response envelopes and stable error codes. Test unauthorized, malformed, missing/inaccessible, boundary-size, concurrent and replay cases as relevant. Keep credentials out of logs, URLs and fixtures.
   For plugin-defined operations, check [Plugin Manifest API 3](../../../docs/plugin-api-v3.md) and the host-owned route, revision, capability and target-scope machinery before introducing a parallel API. For phone-assisted pairing, follow [Phone setup](../../../docs/phone-setup.md): address delivery does not authorize enrollment, and manual entry remains available.
4. For persistence changes, reserve the migration sequence with `npm run plugins:migration -- core <name>` (or the owning plugin ID); preserve previously shipped migration bytes, add reversible Goose sections per AGENTS.md, and test existing data and upgrade behavior with isolated databases.
5. Edit `docs/openapi/core.yaml` or the owning plugin fragment, not generated `docs/openapi.yaml`. Use `npm run plugins:generate` and `make generate` for generated clients. Run `make generated-check`, `npm run openapi:lint`, and `BASE_SHA=<base-ref> npm run openapi:compat` against the fetched real PR base; check for a skipped comparison. Keep older consumers working.

Run focused domain, HTTP route/request parity, database integration and relevant client tests. Use the Player protocol fixture corpus for wire changes. Exercise concurrent updates, existing data, revoked credentials and mixed-version consumers when affected. Use `tilecast-security` for a trust-boundary change. Report intentional compatibility changes, migration implications and checks not run.
