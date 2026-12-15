// Maintainer interface. Every route here is behind a Cloudflare Access
// application, and the Worker verifies the Access JWT itself: a hidden path
// or the Access proxy alone is not the boundary. With no Access audience
// configured the interface is off (it fails closed).
//
// The interface shows project-level aggregates only. It never returns an
// installation identifier, a key, or a single installation's report.
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  jwtVerify,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from "jose";
import colorsCSS from "../../../packages/design-tokens/colors.css";
import semanticCSS from "../../../packages/design-tokens/semantic.css";
import typographyCSS from "../../../packages/design-tokens/typography.css";
import {
  emptyAggregate,
  mergeAggregates,
  type Aggregate,
  type RowsAggregate,
} from "./aggregate";
import { resetConfigCache } from "./config";
import { error, json } from "./http";
import { dayNumber, settingsFrom } from "./jobs";
import { metricsById } from "./registry";
import { dayString } from "./statistics";
import { PAGE_HTML, PAGE_CSS, PAGE_JS } from "./maintainer-page";
import { releaseHealth } from "./release-health";

const MAX_RANGE_DAYS = 31;
let remoteKeys: { team: string; keys: JWTVerifyGetKey } | null = null;

async function authorized(request: Request, env: Env): Promise<boolean> {
  const team = env.ACCESS_TEAM_DOMAIN;
  const audience = env.ACCESS_AUD;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team || !audience || !token) return false;
  let keys: JWTVerifyGetKey;
  if (env.ENVIRONMENT === "development" && env.ACCESS_JWKS) {
    // Local development and tests supply a key set instead of fetching
    // the team's. Ignored in staging and production.
    keys = createLocalJWKSet(JSON.parse(env.ACCESS_JWKS) as JSONWebKeySet);
  } else {
    if (remoteKeys?.team !== team) {
      remoteKeys = {
        team,
        keys: createRemoteJWKSet(
          new URL(`https://${team}/cdn-cgi/access/certs`),
        ),
      };
    }
    keys = remoteKeys.keys;
  }
  try {
    await jwtVerify(token, keys, {
      issuer: `https://${team}`,
      audience,
      algorithms: ["RS256"],
    });
    return true;
  } catch {
    return false;
  }
}

export async function handleMaintainer(
  request: Request,
  env: Env,
): Promise<Response> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    return error(
      503,
      "maintainer_disabled",
      "The maintainer interface is not configured.",
    );
  }
  if (!(await authorized(request, env)))
    return error(
      403,
      "forbidden",
      "Cloudflare Access authorization is required.",
    );
  const url = new URL(request.url);
  const page = {
    "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  };
  switch (`${request.method} ${url.pathname}`) {
    case "GET /maintainer":
    case "GET /maintainer/":
      return new Response(PAGE_HTML, {
        headers: {
          ...page,
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    case "GET /maintainer/app.js":
      return new Response(PAGE_JS, {
        headers: {
          ...page,
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    case "GET /maintainer/app.css":
      return new Response(
        `${colorsCSS}\n${semanticCSS}\n${typographyCSS}\n${PAGE_CSS}`,
        {
          headers: {
            ...page,
            "Content-Type": "text/css; charset=utf-8",
            "Cache-Control": "no-store",
          },
        },
      );
    case "GET /maintainer/api/summary":
      return summary(url, env);
    case "GET /maintainer/api/config":
      return json(200, { data: await readConfig(env) });
    case "POST /maintainer/api/config":
      return updateConfig(request, env);
    case "GET /maintainer/api/quota":
      return quota(env);
  }
  return error(404, "not_found", "No route matches this request.");
}

async function readConfig(env: Env) {
  const row = await env.DB.prepare(
    "SELECT ingestion_enabled, interval_hours, max_daily_reports, updated_at FROM config WHERE id = 1",
  ).first<{
    ingestion_enabled: number;
    interval_hours: number;
    max_daily_reports: number;
    updated_at: number;
  }>();
  return {
    ingestionEnabled: row?.ingestion_enabled === 1,
    intervalHours: row?.interval_hours ?? 24,
    maxDailyReports: row?.max_daily_reports ?? 20000,
    updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

async function updateConfig(request: Request, env: Env): Promise<Response> {
  // Access cookies ride on cross-site requests; a JSON body and a matching
  // Origin keep another site from changing the collector.
  const origin = request.headers.get("Origin");
  if (
    origin !== new URL(request.url).origin ||
    !request.headers.get("Content-Type")?.startsWith("application/json")
  ) {
    return error(403, "forbidden", "Send JSON from the maintainer interface.");
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return error(400, "invalid_json", "The request is not valid JSON.");
  }
  const allowed = new Set([
    "ingestionEnabled",
    "intervalHours",
    "maxDailyReports",
  ]);
  if (
    typeof body !== "object" ||
    body === null ||
    Object.keys(body).some((key) => !allowed.has(key))
  ) {
    return error(400, "invalid_request", "Unknown field.");
  }
  const current = await readConfig(env);
  const next = { ...current };
  if ("ingestionEnabled" in body) {
    if (typeof body["ingestionEnabled"] !== "boolean")
      return error(
        400,
        "invalid_request",
        "ingestionEnabled must be a boolean.",
      );
    next.ingestionEnabled = body["ingestionEnabled"];
  }
  if ("intervalHours" in body) {
    const value = body["intervalHours"];
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 24 ||
      value > 720
    ) {
      return error(
        400,
        "invalid_request",
        "intervalHours must be between 24 and 720.",
      );
    }
    next.intervalHours = value;
  }
  if ("maxDailyReports" in body) {
    const value = body["maxDailyReports"];
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 1_000_000
    ) {
      return error(
        400,
        "invalid_request",
        "maxDailyReports must be between 0 and 1000000.",
      );
    }
    next.maxDailyReports = value;
  }
  await env.DB.prepare(
    "UPDATE config SET ingestion_enabled = ?, interval_hours = ?, max_daily_reports = ?, updated_at = ? WHERE id = 1",
  )
    .bind(
      next.ingestionEnabled ? 1 : 0,
      next.intervalHours,
      next.maxDailyReports,
      Date.now(),
    )
    .run();
  resetConfigCache();
  return json(200, { data: await readConfig(env) });
}

function parseDay(value: string | null, fallback: number): number | null {
  if (value === null || value === "") return fallback;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const millis = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(millis) ? Math.floor(millis / 86_400_000) : null;
}

/** Keeps rows whose family and version match the filter. */
function filterRows(
  aggregate: Aggregate,
  family: string,
  version: string,
): Aggregate {
  if (!family && !version) return aggregate;
  for (const [id, metric] of Object.entries(aggregate.metrics)) {
    if (metric.kind !== "rows") continue;
    const dimensions = metricsById.get(id)?.dimensions ?? [];
    const familyIndex = dimensions.findIndex(
      (dimension) => dimension.name === "family",
    );
    const versionIndex = dimensions.findIndex(
      (dimension) => dimension.type === "version",
    );
    const rows: RowsAggregate["rows"] = {};
    for (const [key, row] of Object.entries(metric.rows)) {
      if (family && familyIndex >= 0 && row.dimensions[familyIndex] !== family)
        continue;
      if (
        version &&
        versionIndex >= 0 &&
        row.dimensions[versionIndex] !== version
      )
        continue;
      rows[key] = row;
    }
    metric.rows = rows;
  }
  return aggregate;
}

async function summary(url: URL, env: Env): Promise<Response> {
  const today = dayNumber(new Date());
  const to = parseDay(url.searchParams.get("to"), today - 2);
  const from = parseDay(url.searchParams.get("from"), (to ?? today) - 13);
  const family = url.searchParams.get("family") ?? "";
  const version = url.searchParams.get("version") ?? "";
  if (
    to === null ||
    from === null ||
    from > to ||
    to - from >= MAX_RANGE_DAYS ||
    family.length > 40 ||
    version.length > 40
  ) {
    return error(
      400,
      "invalid_range",
      `Choose a range of at most ${MAX_RANGE_DAYS} days.`,
    );
  }
  const [daily, usage, published] = await env.DB.batch<{
    day: number;
    kind?: string;
    data?: string;
    accepted?: number;
    registered?: number;
    deleted?: number;
    generated_at?: number;
  }>([
    env.DB.prepare(
      "SELECT day, kind, data FROM daily WHERE day >= ? AND day <= ? AND kind IN ('reliability', 'trend') ORDER BY day",
    ).bind(from, to),
    env.DB.prepare(
      "SELECT day, accepted, registered, deleted FROM usage WHERE day >= ? AND day <= ? ORDER BY day",
    ).bind(from, today),
    env.DB.prepare("SELECT day, generated_at FROM published WHERE id = 1"),
  ]);
  const reliability = emptyAggregate();
  const dailyPlayback: { day: string; aggregate: Aggregate }[] = [];
  const trend: unknown[] = [];
  const families = new Set<string>();
  const versions = new Set<string>();
  for (const row of daily?.results ?? []) {
    if (row.kind === "trend") {
      trend.push({
        day: dayString(row.day),
        ...(JSON.parse(row.data ?? "{}") as object),
      });
      continue;
    }
    const aggregate = JSON.parse(row.data ?? "{}") as Aggregate;
    const playback = aggregate.metrics["reliability.playback"];
    if (playback?.kind === "rows") {
      for (const item of Object.values(playback.rows)) {
        if (item.dimensions[0]) families.add(item.dimensions[0]);
        if (item.dimensions[1]) versions.add(item.dimensions[1]);
      }
    }
    // A selected release still needs its preceding release as comparison.
    if (playback)
      dailyPlayback.push({
        day: dayString(row.day),
        aggregate: {
          ...aggregate,
          metrics: { "reliability.playback": structuredClone(playback) },
        },
      });
    const diagnostics = aggregate.metrics["reliability.failureDiagnostics"];
    if (diagnostics?.kind === "rows") {
      for (const item of Object.values(diagnostics.rows)) {
        if (item.dimensions[0]) families.add(item.dimensions[0]);
        if (item.dimensions[1]) versions.add(item.dimensions[1]);
      }
    }
    mergeAggregates(reliability, filterRows(aggregate, family, version));
  }
  const latestSnapshot = await env.DB.prepare(
    "SELECT day, data FROM daily WHERE kind = 'snapshot' AND day <= ? ORDER BY day DESC LIMIT 1",
  )
    .bind(to)
    .first<{ day: number; data: string }>();
  return json(200, {
    data: {
      range: { from: dayString(from), to: dayString(to) },
      filters: { family, version },
      options: {
        families: [...families].sort(),
        versions: [...versions].sort(),
      },
      minContributors: settingsFrom(env).minContributors,
      reliability,
      releaseHealth: releaseHealth(
        dailyPlayback,
        dayString(from),
        dayString(to),
        family,
        version,
        settingsFrom(env).minContributors,
      ),
      snapshot: latestSnapshot
        ? {
            day: dayString(latestSnapshot.day),
            aggregate: JSON.parse(latestSnapshot.data) as Aggregate,
          }
        : null,
      trend,
      usage: (usage?.results ?? []).map((row) => ({
        day: dayString(row.day),
        accepted: row.accepted,
        registered: row.registered,
        deleted: row.deleted,
      })),
      published: published?.results[0]
        ? {
            day: dayString(published.results[0].day),
            generatedAt: new Date(
              published.results[0].generated_at ?? 0,
            ).toISOString(),
          }
        : null,
      config: await readConfig(env),
    },
  });
}

/**
 * Account quota usage from the Cloudflare GraphQL Analytics API, when a
 * read-only Analytics token is configured as a secret. Without it the
 * interface shows the collector's own counters only.
 */
async function quota(env: Env): Promise<Response> {
  if (
    !env.CLOUDFLARE_API_TOKEN ||
    !env.CLOUDFLARE_ACCOUNT_ID ||
    !env.D1_DATABASE_ID
  ) {
    return json(200, { data: { configured: false } });
  }
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 86_400_000);
  const query = `query ($account: string!, $start: Date!, $end: Date!, $database: string!, $script: string!) {
    viewer { accounts(filter: { accountTag: $account }) {
      d1: d1AnalyticsAdaptiveGroups(limit: 10, filter: { date_geq: $start, date_leq: $end, databaseId: $database }, orderBy: [date_ASC]) {
        sum { readQueries writeQueries rowsRead rowsWritten } dimensions { date } }
      storage: d1StorageAdaptiveGroups(limit: 1, filter: { date_geq: $start, date_leq: $end, databaseId: $database }, orderBy: [date_DESC]) {
        max { databaseSizeBytes } dimensions { date } }
      workers: workersInvocationsAdaptive(limit: 10, filter: { date_geq: $start, date_leq: $end, scriptName: $script }, orderBy: [date_ASC]) {
        sum { requests errors } dimensions { date } }
    } } }`;
  try {
    const response = await fetch(
      "https://api.cloudflare.com/client/v4/graphql",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query,
          variables: {
            account: env.CLOUDFLARE_ACCOUNT_ID,
            database: env.D1_DATABASE_ID,
            script: env.WORKER_SCRIPT_NAME ?? "tilecast-mosaic",
            start: start.toISOString().slice(0, 10),
            end: end.toISOString().slice(0, 10),
          },
        }),
      },
    );
    if (!response.ok)
      return json(200, { data: { configured: true, available: false } });
    const body = (await response.json()) as {
      data?: { viewer?: { accounts?: unknown[] } };
    };
    return json(200, {
      data: {
        configured: true,
        available: true,
        limits: {
          workerRequestsPerDay: 100_000,
          d1RowsReadPerDay: 5_000_000,
          d1RowsWrittenPerDay: 100_000,
          d1DatabaseBytes: 500 * 1024 * 1024,
        },
        usage: body.data?.viewer?.accounts?.[0] ?? null,
      },
    });
  } catch {
    return json(200, { data: { configured: true, available: false } });
  }
}
