// Mosaic collector. Accepts signed, registry-validated reports from Tilecast
// Servers, keeps bounded per-installation state in D1, and publishes
// suppressed aggregate statistics. See docs/mosaic.md.
//
// Rejected requests never write to the database: an abusive client costs
// Worker requests, not D1 writes.
import { dayNumber, categoryBits, runScheduled, MINUTES_PER_DAY } from "./jobs";
import { handleMaintainer } from "./maintainer";
import {
  MAX_REPORT_BYTES,
  parseMinute,
  validateReport,
  ValidationError,
} from "./registry";
import {
  PQ_ALGORITHM,
  PQ_KEY_PATTERN,
  PQ_SIGNATURE_PATTERN,
  readHeaders,
  verify,
} from "./signature";
import { readConfig, type Config } from "./config";
import { batch, first } from "./db";
import { error, json } from "./http";
import { toCSV, type PublishedStatistics } from "./statistics";

const MAX_DELETE_BYTES = 256;
const MAX_ROTATION_BYTES = 3 * 1024;
const STATISTICS_MAX_AGE = 3600;

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/healthz") {
      return request.method === "GET"
        ? json(200, { data: { status: "ok" } })
        : methodNotAllowed("GET");
    }
    if (path === "/v1/reports")
      return request.method === "POST"
        ? ingest(request, env)
        : methodNotAllowed("POST");
    if (path === "/v1/delete")
      return request.method === "POST"
        ? remove(request, env)
        : methodNotAllowed("POST");
    if (path === "/v1/rotate-key")
      return request.method === "POST"
        ? rotateKey(request, env)
        : methodNotAllowed("POST");
    if (
      path === "/v1/statistics" ||
      path === "/v1/statistics.json" ||
      path === "/v1/statistics.csv"
    ) {
      if (request.method === "OPTIONS")
        return new Response(null, { status: 204, headers: publicHeaders() });
      return request.method === "GET"
        ? statistics(request, env, ctx, path.endsWith(".csv"))
        : methodNotAllowed("GET");
    }
    if (path === "/maintainer" || path.startsWith("/maintainer/"))
      return handleMaintainer(request, env);
    return error(404, "not_found", "No route matches this request.");
  },

  async scheduled(controller, env, ctx): Promise<void> {
    ctx.waitUntil(
      runScheduled(env, new Date(controller.scheduledTime)).catch(() => {
        // A failed slice is retried by the next trigger from its saved cursor.
      }),
    );
  },
} satisfies ExportedHandler<Env>;

async function limited(limiter: RateLimit, key: string): Promise<boolean> {
  return !(await limiter.limit({ key })).success;
}

function clientKey(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}

/** Seconds until a spread-out point after the next UTC midnight, when daily quotas reset. */
function untilQuotaReset(now: number): number {
  const midnight = (Math.floor(now / 86_400_000) + 1) * 86_400_000;
  const spread = Math.floor(Math.random() * 6 * 3600);
  return Math.ceil((midnight - now) / 1000) + spread;
}

async function readCapped(
  request: Request,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (!Number.isFinite(declared) || declared > limit) return null;
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function ingest(request: Request, env: Env): Promise<Response> {
  const now = Date.now();
  if (await limited(env.IP_LIMITER, clientKey(request))) return rateLimited(60);
  const body = await readCapped(request, MAX_REPORT_BYTES);
  if (body === null)
    return error(
      413,
      "report_too_large",
      `Reports are limited to ${MAX_REPORT_BYTES} bytes.`,
    );
  const headers = readHeaders(request.headers, Math.floor(now / 1000));
  if (!headers.ok) {
    return headers.code === "clock_skew"
      ? error(
          401,
          "clock_skew",
          "The request timestamp is too far from the collector clock.",
        )
      : error(401, "invalid_signature", "The request signature is not valid.");
  }
  if (!(await verify(headers.value, "POST", "/v1/reports", body))) {
    return error(
      401,
      "invalid_signature",
      "The request signature is not valid.",
    );
  }
  let report;
  try {
    report = validateReport(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          body,
        ),
      ),
    );
  } catch (cause) {
    if (cause instanceof ValidationError)
      return error(
        400,
        "invalid_report",
        `The report is not valid at ${cause.path}.`,
      );
    return error(400, "invalid_json", "The report is not valid JSON.");
  }
  if (report.installationId !== headers.value.installationId) {
    return error(
      400,
      "identity_mismatch",
      "The report belongs to another installation.",
    );
  }
  const start = parseMinute(report.window.start) ?? 0;
  const end = parseMinute(report.window.end) ?? 0;
  if (end * 60_000 > now + 10 * 60_000)
    return error(
      400,
      "invalid_report",
      "The report window ends in the future.",
    );
  if (await limited(env.INSTALLATION_LIMITER, report.installationId))
    return rateLimited(3600);

  let config: Config;
  try {
    config = await readConfig(env.DB, now);
  } catch {
    return unavailable(now);
  }
  if (!config.ingestionEnabled) {
    return error(
      503,
      "ingestion_paused",
      "Mosaic is not accepting reports right now.",
      { "Retry-After": "86400" },
      config.intervalHours,
    );
  }
  const today = dayNumber(new Date(now));
  try {
    const [existing, usage, retired] = await batch<{
      public_key?: string;
      last_report_id?: string;
      accepted?: number;
      retired?: number;
    }>(env.DB, [
      env.DB.prepare(
        "SELECT public_key, last_report_id FROM installations WHERE id = ?",
      ).bind(report.installationId),
      env.DB.prepare("SELECT accepted FROM usage WHERE day = ?").bind(today),
      env.DB.prepare(
        "SELECT 1 AS retired FROM retired_installations WHERE id = ?",
      ).bind(report.installationId),
    ]);
    if (retired?.results.length)
      return error(
        409,
        "identity_conflict",
        "This reporting identity was retired.",
      );
    const installation = existing?.results[0];
    if (installation && installation.public_key !== headers.value.publicKey) {
      return error(
        409,
        "identity_conflict",
        "Another key is registered for this installation.",
      );
    }
    if (installation && installation.last_report_id === report.reportId) {
      return json(200, {
        data: { status: "duplicate", intervalHours: config.intervalHours },
      });
    }
    if ((usage?.results[0]?.accepted ?? 0) >= config.maxDailyReports) {
      return error(
        503,
        "capacity_reached",
        "Mosaic reached its daily capacity.",
        { "Retry-After": String(untilQuotaReset(now)) },
        config.intervalHours,
      );
    }
    if (
      !installation &&
      (await limited(env.REGISTRATION_LIMITER, clientKey(request)))
    )
      return rateLimited(3600);

    const snapshot = JSON.stringify({
      installation: report.installation,
      features: report.features,
    });
    const statements = [
      env.DB.prepare(
        `INSERT INTO installations (id, public_key, first_seen_day, last_seen_day, last_report_id, window_end, categories, snapshot)
         SELECT ?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7
         WHERE NOT EXISTS (SELECT 1 FROM retired_installations WHERE id = ?1)
         ON CONFLICT(id) DO UPDATE SET last_seen_day = excluded.last_seen_day, last_report_id = excluded.last_report_id,
           window_end = excluded.window_end, categories = excluded.categories, snapshot = excluded.snapshot
         WHERE excluded.window_end >= installations.window_end AND installations.public_key = excluded.public_key`,
      ).bind(
        report.installationId,
        headers.value.publicKey,
        today,
        report.reportId,
        end,
        categoryBits(report.categories),
        snapshot,
      ),
      env.DB.prepare(
        `INSERT INTO usage (day, accepted, registered)
         SELECT ?1, 1, ?2 WHERE EXISTS (SELECT 1 FROM installations WHERE id = ?3 AND public_key = ?4)
         ON CONFLICT(day) DO UPDATE SET accepted = accepted + 1, registered = registered + excluded.registered`,
      ).bind(
        today,
        installation ? 0 : 1,
        report.installationId,
        headers.value.publicKey,
      ),
    ];
    if (report.reliability !== undefined && start < end) {
      // A window that overlaps one already accepted is a retry or a resend:
      // it is ignored so nothing is counted twice.
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO windows (installation_id, start_minute, end_minute, day, report_id, data)
           SELECT ?1, ?2, ?3,
             CASE WHEN ?4 < ?7 - 2 OR EXISTS (SELECT 1 FROM jobs WHERE day = ?4) THEN ?7 ELSE ?4 END,
             ?5, ?6
           WHERE EXISTS (SELECT 1 FROM installations WHERE id = ?1 AND public_key = ?8)
             AND NOT EXISTS (SELECT 1 FROM windows WHERE installation_id = ?1 AND start_minute < ?3 AND end_minute > ?2)`,
        ).bind(
          report.installationId,
          start,
          end,
          Math.floor((end - 1) / MINUTES_PER_DAY),
          report.reportId,
          JSON.stringify(report.reliability),
          today,
          headers.value.publicKey,
        ),
      );
    }
    const written = await batch(env.DB, statements);
    if (!written[1]?.meta.changes)
      return error(
        409,
        "identity_conflict",
        "This reporting identity is no longer available.",
      );
  } catch {
    return unavailable(now);
  }
  return json(202, {
    data: { status: "accepted", intervalHours: config.intervalHours },
  });
}

async function remove(request: Request, env: Env): Promise<Response> {
  const now = Date.now();
  if (await limited(env.IP_LIMITER, clientKey(request))) return rateLimited(60);
  const body = await readCapped(request, MAX_DELETE_BYTES);
  if (body === null)
    return error(413, "request_too_large", "The request is too large.");
  const headers = readHeaders(request.headers, Math.floor(now / 1000));
  if (!headers.ok) {
    return headers.code === "clock_skew"
      ? error(
          401,
          "clock_skew",
          "The request timestamp is too far from the collector clock.",
        )
      : error(401, "invalid_signature", "The request signature is not valid.");
  }
  if (!(await verify(headers.value, "POST", "/v1/delete", body))) {
    return error(
      401,
      "invalid_signature",
      "The request signature is not valid.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return error(400, "invalid_json", "The request is not valid JSON.");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Object.keys(parsed).length !== 1 ||
    (parsed as { installationId?: unknown }).installationId !==
      headers.value.installationId
  ) {
    return error(
      400,
      "invalid_request",
      "Send only the installation identifier.",
    );
  }
  try {
    const row = await first<{ public_key: string }>(
      env.DB.prepare("SELECT public_key FROM installations WHERE id = ?").bind(
        headers.value.installationId,
      ),
    );
    if (row && row.public_key !== headers.value.publicKey)
      return error(
        401,
        "invalid_signature",
        "The request signature is not valid.",
      );
    const id = headers.value.installationId;
    const key = headers.value.publicKey;
    const day = dayNumber(new Date(now));
    const results = await batch(env.DB, [
      env.DB.prepare(
        `INSERT OR IGNORE INTO retired_installations (id, day)
         SELECT ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM installations WHERE id = ?1 AND public_key <> ?3)`,
      ).bind(id, day, key),
      env.DB.prepare(
        `DELETE FROM windows WHERE installation_id = ?1
         AND EXISTS (SELECT 1 FROM retired_installations WHERE id = ?1)
         AND EXISTS (SELECT 1 FROM installations WHERE id = ?1 AND public_key = ?2)`,
      ).bind(id, key),
      env.DB.prepare(
        `INSERT INTO usage (day, deleted) SELECT ?1, 1
         WHERE EXISTS (SELECT 1 FROM installations WHERE id = ?2 AND public_key = ?3)
         ON CONFLICT(day) DO UPDATE SET deleted = deleted + 1`,
      ).bind(day, id, key),
      env.DB.prepare(
        "DELETE FROM installations WHERE id = ? AND public_key = ?",
      ).bind(id, key),
    ]);
    if (!results[3]?.meta.changes) {
      if (row && !results[0]?.meta.changes)
        return error(
          401,
          "invalid_signature",
          "The request signature is not valid.",
        );
      return error(
        404,
        "not_found",
        "No data is retained for this installation.",
      );
    }
  } catch {
    return unavailable(now);
  }
  return json(200, { data: { deleted: true } });
}

async function rotateKey(request: Request, env: Env): Promise<Response> {
  const now = Date.now();
  if (await limited(env.IP_LIMITER, clientKey(request))) return rateLimited(60);
  const previous = readHeaders(request.headers, Math.floor(now / 1000));
  const proof = request.headers.get("Mosaic-New-Signature") ?? "";
  if (
    !previous.ok ||
    previous.value.algorithm !== "Ed25519" ||
    !PQ_SIGNATURE_PATTERN.test(proof)
  ) {
    return error(
      401,
      "invalid_signature",
      "The key rotation signature is not valid.",
    );
  }
  const body = await readCapped(request, MAX_ROTATION_BYTES);
  if (body === null)
    return error(413, "request_too_large", "The request is too large.");

  let rotation: { installationId?: unknown; publicKey?: unknown } | null;
  try {
    rotation = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body),
    );
  } catch {
    return error(400, "invalid_json", "The request is not valid JSON.");
  }
  const id = previous.value.installationId;
  if (
    !rotation ||
    typeof rotation !== "object" ||
    Object.keys(rotation).length !== 2 ||
    rotation.installationId !== id ||
    typeof rotation.publicKey !== "string" ||
    !PQ_KEY_PATTERN.test(rotation.publicKey)
  ) {
    return error(
      400,
      "invalid_request",
      "Send the installation identifier and the new public key.",
    );
  }
  const next = {
    ...previous.value,
    algorithm: PQ_ALGORITHM,
    publicKey: rotation.publicKey,
    signature: proof,
  } as const;
  if (
    !(await verify(previous.value, "POST", "/v1/rotate-key", body)) ||
    !(await verify(next, "POST", "/v1/rotate-key", body))
  ) {
    return error(
      401,
      "invalid_signature",
      "The key rotation signature is not valid.",
    );
  }
  if (await limited(env.INSTALLATION_LIMITER, id)) return rateLimited(3600);

  try {
    // Only the registered Ed25519 key can authorize the change. A concurrent
    // delete or competing rotation wins at most once. Keep all report state.
    const changed = await first(
      env.DB.prepare(
        `UPDATE installations SET public_key = ?1 WHERE id = ?2 AND public_key = ?3
       AND NOT EXISTS (SELECT 1 FROM retired_installations WHERE id = ?2) RETURNING id`,
      ).bind(next.publicKey, id, previous.value.publicKey),
    );
    if (changed) return json(200, { data: { algorithm: PQ_ALGORITHM } });
    const current = await first<{ public_key: string | null; retired: number }>(
      env.DB.prepare(
        `SELECT (SELECT public_key FROM installations WHERE id = ?1) AS public_key,
       EXISTS (SELECT 1 FROM retired_installations WHERE id = ?1) AS retired`,
      ).bind(id),
    );
    if (
      current?.retired ||
      (current?.public_key && current.public_key !== next.publicKey)
    ) {
      return error(
        409,
        "identity_conflict",
        "This reporting identity cannot change to that key.",
      );
    }
    if (current?.public_key === next.publicKey)
      return json(200, { data: { algorithm: PQ_ALGORITHM } });
    return error(
      404,
      "identity_expired",
      "No data is retained for this installation.",
    );
  } catch {
    return unavailable(now);
  }
}

async function statistics(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  csv: boolean,
): Promise<Response> {
  const cache = caches.default;
  const key = new Request(
    new URL(
      csv ? "/v1/statistics.csv" : "/v1/statistics",
      request.url,
    ).toString(),
  );
  const cached = await cache.match(key);
  if (cached) return cached;
  let published: PublishedStatistics | null = null;
  try {
    const row = await first<{ data: string }>(
      env.DB.prepare("SELECT data FROM published WHERE id = 1"),
    );
    published = row ? (JSON.parse(row.data) as PublishedStatistics) : null;
  } catch {
    return error(
      503,
      "unavailable",
      "Statistics are temporarily unavailable.",
      { "Retry-After": "3600", ...publicHeaders() },
    );
  }
  const headers = {
    ...publicHeaders(),
    "Cache-Control": `public, max-age=${STATISTICS_MAX_AGE}`,
  };
  let response: Response;
  if (csv) {
    response = new Response(
      published ? toCSV(published) : "day,metric,value,installations,amount\n",
      {
        headers: {
          ...headers,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="mosaic-statistics.csv"',
        },
      },
    );
  } else {
    response = json(
      200,
      { data: published ?? { status: "not_available" } },
      headers,
    );
  }
  ctx.waitUntil(cache.put(key, response.clone()));
  return response;
}

function publicHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET",
    "Access-Control-Max-Age": "86400",
  };
}

function unavailable(now: number): Response {
  // Usually a daily D1 quota. Spread the retries over the hours after it resets.
  return error(503, "unavailable", "Mosaic is temporarily unavailable.", {
    "Retry-After": String(untilQuotaReset(now)),
  });
}

function rateLimited(seconds: number): Response {
  return error(429, "rate_limited", "Too many requests.", {
    "Retry-After": String(seconds),
  });
}

function methodNotAllowed(allow: string): Response {
  return error(405, "method_not_allowed", `Use ${allow}.`, { Allow: allow });
}
