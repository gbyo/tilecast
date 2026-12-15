import { env, exports } from "cloudflare:workers";
import { importJWK, SignJWT, type JWK } from "jose";
import { beforeEach, describe, expect, it } from "vitest";
import { resetConfigCache } from "../src/config";
import { newInstallation, ORIGIN, report, send } from "./helpers";

const TEAM = "https://tilecast.cloudflareaccess.com";

async function token(
  overrides: { audience?: string; issuer?: string; expires?: string } = {},
): Promise<string> {
  const key = await importJWK(
    JSON.parse(env.TEST_ACCESS_PRIVATE_JWK) as JWK,
    "RS256",
  );
  return new SignJWT({ email: "maintainer@example.org" })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer(overrides.issuer ?? TEAM)
    .setAudience(overrides.audience ?? "mosaic-test-audience")
    .setIssuedAt()
    .setExpirationTime(overrides.expires ?? "5m")
    .sign(key);
}

function get(path: string, jwt?: string): Promise<Response> {
  return exports.default.fetch(`${ORIGIN}${path}`, {
    headers: jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {},
  });
}

beforeEach(async () => {
  await env.DB.prepare(
    "UPDATE config SET ingestion_enabled = 1, interval_hours = 24, max_daily_reports = 20000",
  ).run();
  resetConfigCache();
});

describe("maintainer interface", () => {
  it("requires a valid Access token for every route", async () => {
    for (const path of [
      "/maintainer",
      "/maintainer/app.js",
      "/maintainer/api/summary",
      "/maintainer/api/config",
      "/maintainer/api/quota",
    ]) {
      expect((await get(path)).status).toBe(403);
      expect((await get(path, "not-a-jwt")).status).toBe(403);
    }
    expect(
      (
        await get(
          "/maintainer/api/summary",
          await token({ audience: "another-app" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await get(
          "/maintainer/api/summary",
          await token({ issuer: "https://attacker.cloudflareaccess.com" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (await get("/maintainer/api/summary", await token({ expires: "1s ago" })))
        .status,
    ).toBe(403);
    const page = await get("/maintainer", await token());
    expect(page.status).toBe(200);
    expect(page.headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors 'none'",
    );
    const css = await get("/maintainer/app.css", await token());
    expect(await css.text()).toContain("--tc-bg-surface");
  });

  it("returns aggregates without installation identifiers", async () => {
    const installation = await newInstallation();
    await send(installation, "/v1/reports", report(installation));
    const response = await get("/maintainer/api/summary", await token());
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(installation.id);
    expect(text).not.toContain(installation.publicKey);
    expect(
      (
        await get(
          "/maintainer/api/summary?from=2026-01-01&to=2026-06-01",
          await token(),
        )
      ).status,
    ).toBe(400);
    expect(
      await (await get("/maintainer/api/quota", await token())).json(),
    ).toEqual({ data: { configured: false } });
  });

  it("changes collector controls only from its own origin", async () => {
    const jwt = await token();
    const post = (body: unknown, headers: Record<string, string>) =>
      exports.default.fetch(`${ORIGIN}/maintainer/api/config`, {
        method: "POST",
        headers: {
          "Cf-Access-Jwt-Assertion": jwt,
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    expect(
      (
        await post(
          { ingestionEnabled: false },
          { Origin: "https://evil.example" },
        )
      ).status,
    ).toBe(403);
    expect((await post({ intervalHours: 1 }, { Origin: ORIGIN })).status).toBe(
      400,
    );
    expect((await post({ unknown: 1 }, { Origin: ORIGIN })).status).toBe(400);
    const paused = await post(
      { ingestionEnabled: false, intervalHours: 72 },
      { Origin: ORIGIN },
    );
    expect(paused.status).toBe(200);
    const installation = await newInstallation();
    const refused = await send(
      installation,
      "/v1/reports",
      report(installation),
    );
    expect(refused.status).toBe(503);
    expect(
      (await post({ ingestionEnabled: true }, { Origin: ORIGIN })).status,
    ).toBe(200);
    const accepted = await send(
      installation,
      "/v1/reports",
      report(installation),
    );
    expect(
      ((await accepted.json()) as { data: { intervalHours: number } }).data
        .intervalHours,
    ).toBe(72);
  });

  it("keeps the preceding release when a version filter is selected", async () => {
    const rows = Object.fromEntries(
      ["1.5.0", "1.6.0"].map((version) => [
        version,
        {
          dimensions: ["edge", version],
          installations: 10,
          measures: {
            observed: 360000,
            healthy: 360000,
            rendererCrashes: version === "1.6.0" ? 3 : 0,
          },
        },
      ]),
    );
    const aggregate = {
      installations: 10,
      categories: { reliability: 10 },
      partialWindows: 0,
      metrics: { "reliability.playback": { kind: "rows", rows } },
    };
    for (const day of ["2026-12-01", "2026-12-02", "2026-12-03"]) {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO daily(day,kind,data) VALUES(?, 'reliability', ?)",
      )
        .bind(
          Date.parse(day + "T00:00:00Z") / 86400000,
          JSON.stringify(aggregate),
        )
        .run();
    }
    const response = await get(
      "/maintainer/api/summary?from=2026-12-01&to=2026-12-03&family=edge&version=1.6.0",
      await token(),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        releaseHealth: { comparisons: unknown[] };
        reliability: {
          metrics: Record<string, { rows: Record<string, unknown> }>;
        };
      };
    };
    expect(body.data.releaseHealth.comparisons).toMatchObject([
      { version: "1.6.0", baseline: "1.5.0", status: "potential_regression" },
    ]);
    expect(
      Object.values(
        body.data.reliability.metrics["reliability.playback"]!.rows,
      ),
    ).toMatchObject([{ dimensions: ["edge", "1.6.0"] }]);
  });
});
