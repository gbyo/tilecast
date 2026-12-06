import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { resetConfigCache } from "../src/config";
import { meter, resetMeter } from "../src/db";
import { MAX_REPORT_BYTES } from "../src/registry";
import {
  newInstallation,
  ORIGIN,
  randomId,
  report,
  send,
  signedHeaders,
  today,
} from "./helpers";

async function count(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{
    n: number;
  }>();
  return row?.n ?? 0;
}

async function body(
  response: Response,
): Promise<{ data?: Record<string, unknown>; error?: { code: string } }> {
  return response.json();
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM installations"),
    env.DB.prepare("DELETE FROM windows"),
    env.DB.prepare("DELETE FROM usage"),
    env.DB.prepare("DELETE FROM retired_installations"),
    env.DB.prepare(
      "UPDATE config SET ingestion_enabled = 1, interval_hours = 24, max_daily_reports = 20000",
    ),
  ]);
  resetConfigCache();
});

describe("report ingestion", () => {
  it("rotates a retained identity once, with proof from both keys", async () => {
    const previous = await newInstallation();
    const next = { ...(await newInstallation("ML-DSA-65")), id: previous.id };
    const other = { ...(await newInstallation("ML-DSA-65")), id: previous.id };
    const document = report(previous);
    expect((await send(previous, "/v1/reports", document)).status).toBe(202);

    const path = "/v1/rotate-key";
    const rotation = JSON.stringify({
      installationId: previous.id,
      publicKey: next.publicKey,
    });
    const bytes = new TextEncoder().encode(rotation);
    const timestamp = Math.floor(Date.now() / 1000);
    const headers = await signedHeaders(previous, path, bytes, { timestamp });
    const signatures = await Promise.all(
      [next, other].map(
        async (identity) =>
          (await signedHeaders(identity, path, bytes, { timestamp }))[
            "Mosaic-Signature"
          ] ?? "",
      ),
    );
    const rotate = (proof: string) =>
      exports.default.fetch(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { ...headers, "Mosaic-New-Signature": proof },
        body: rotation,
      });
    expect((await rotate(signatures[1]!)).status).toBe(401);
    expect((await rotate(signatures[0]!)).status).toBe(200);
    expect((await rotate(signatures[0]!)).status).toBe(200);
    expect((await send(next, "/v1/reports", document)).status).toBe(200);
    const usage = await env.DB.prepare(
      "SELECT accepted, registered FROM usage",
    ).first();
    expect(usage).toEqual({ accepted: 1, registered: 1 });
    expect(await count("windows")).toBe(1);

    expect(
      (await send(previous, "/v1/delete", { installationId: previous.id }))
        .status,
    ).toBe(401);
    expect(
      (await send(next, "/v1/delete", { installationId: next.id })).status,
    ).toBe(200);
  });

  it("accepts a signed, valid report and stores one snapshot and one window", async () => {
    const installation = await newInstallation();
    const response = await send(
      installation,
      "/v1/reports",
      report(installation),
    );
    expect(response.status).toBe(202);
    expect(await body(response)).toEqual({
      data: { status: "accepted", intervalHours: 24 },
    });
    const stored = await env.DB.prepare(
      "SELECT public_key, categories, snapshot FROM installations WHERE id = ?",
    )
      .bind(installation.id)
      .first<{ public_key: string; categories: number; snapshot: string }>();
    expect(stored?.public_key).toBe(installation.publicKey);
    expect(stored?.categories).toBe(7);
    expect(JSON.parse(stored?.snapshot ?? "{}")).toHaveProperty(
      "installation.server.version",
      "0.27.0",
    );
    expect(await count("windows")).toBe(1);
  });

  it("treats a retried report as a duplicate without writing", async () => {
    const installation = await newInstallation();
    const document = report(installation);
    expect((await send(installation, "/v1/reports", document)).status).toBe(
      202,
    );
    resetMeter();
    const retry = await send(installation, "/v1/reports", document);
    expect(retry.status).toBe(200);
    expect((await body(retry)).data?.["status"]).toBe("duplicate");
    expect(meter.rowsWritten).toBe(0);
    expect(await count("windows")).toBe(1);
  });

  it("never counts an overlapping window twice, but keeps the newer snapshot", async () => {
    const installation = await newInstallation();
    expect(
      (
        await send(
          installation,
          "/v1/reports",
          report(installation, { screens: 4 }),
        )
      ).status,
    ).toBe(202);
    // A manual resend: new report ID, same window, newer snapshot.
    expect(
      (
        await send(
          installation,
          "/v1/reports",
          report(installation, { screens: 9 }),
        )
      ).status,
    ).toBe(202);
    // A longer window that overlaps the stored one.
    expect(
      (
        await send(
          installation,
          "/v1/reports",
          report(installation, { windowDays: 3, screens: 9 }),
        )
      ).status,
    ).toBe(202);
    expect(await count("windows")).toBe(1);
    const stored = await env.DB.prepare(
      "SELECT snapshot FROM installations WHERE id = ?",
    )
      .bind(installation.id)
      .first<{ snapshot: string }>();
    expect(
      JSON.parse(stored?.snapshot ?? "{}").installation.screens.registered,
    ).toBe(9);
  });

  it("removes a disabled category from the retained snapshot", async () => {
    const installation = await newInstallation();
    await send(installation, "/v1/reports", report(installation));
    await send(
      installation,
      "/v1/reports",
      report(installation, { categories: ["installation"] }),
    );
    const stored = await env.DB.prepare(
      "SELECT categories, snapshot FROM installations WHERE id = ?",
    )
      .bind(installation.id)
      .first<{ categories: number; snapshot: string }>();
    expect(stored?.categories).toBe(1);
    expect(JSON.parse(stored?.snapshot ?? "{}")).not.toHaveProperty("features");
  });

  it("rejects bad signatures, tampering, replays and clock skew without writing", async () => {
    const installation = await newInstallation();
    const document = report(installation);
    resetMeter();
    const tampered = await send(installation, "/v1/reports", document, {
      tamper: (text) => text.replace('"registered":4', '"registered":5'),
    });
    expect(tampered.status).toBe(401);
    expect((await body(tampered)).error?.code).toBe("invalid_signature");
    // A signature made for the deletion endpoint cannot be replayed here.
    expect(
      (
        await send(installation, "/v1/reports", document, {
          signPath: "/v1/delete",
        })
      ).status,
    ).toBe(401);
    // An old captured request is refused by its timestamp.
    const stale = await send(installation, "/v1/reports", document, {
      timestamp: Math.floor(Date.now() / 1000) - 3600,
    });
    expect((await body(stale)).error?.code).toBe("clock_skew");
    // The first key to report an identifier registers it (trust on first
    // use); any other key is then refused.
    const firstKey = await send(installation, "/v1/reports", document);
    expect(firstKey.status).toBe(202);
    const conflict = await send(
      { ...(await newInstallation()), id: installation.id },
      "/v1/reports",
      report(installation),
    );
    expect(conflict.status).toBe(409);
    expect((await body(conflict)).error?.code).toBe("identity_conflict");
    const missing = await exports.default.fetch(`${ORIGIN}/v1/reports`, {
      method: "POST",
      body: JSON.stringify(document),
    });
    expect(missing.status).toBe(401);
  });

  it("refuses unknown fields, out-of-range values and private strings", async () => {
    const installation = await newInstallation();
    resetMeter();
    const cases: Record<string, unknown>[] = [
      report(installation, { extra: { hostname: "school-server.local" } }),
      report(installation, { serverVersion: "Lobby screen" }),
      report(installation, { screens: -1 }),
      report(installation, { families: { "corp.private.player": 1 } }),
      report(installation, { widgets: { "my-private-widget": 1 } }),
      { ...report(installation), categories: ["reliability"] },
      { ...report(installation), installationId: randomId() },
      report(installation, { windowEndDay: today() + 2 }),
    ];
    for (const document of cases) {
      const response = await send(installation, "/v1/reports", document);
      expect(response.status).toBe(400);
    }
    expect(meter.rowsWritten).toBe(0);
    expect(await count("installations")).toBe(0);
  });

  it("refuses security and backup configuration without storing reports", async () => {
    const installation = await newInstallation();
    resetMeter();
    for (const management of [
      { mfaScope: "administrators" },
      { scheduledBackups: true },
    ]) {
      const document = { ...report(installation), features: { management } };
      const response = await send(installation, "/v1/reports", document);
      expect(response.status).toBe(400);
    }
    expect(meter.rowsWritten).toBe(0);
    expect(await count("installations")).toBe(0);
  });

  it("refuses oversized bodies before reading them", async () => {
    const installation = await newInstallation();
    const document = JSON.stringify({
      ...report(installation),
      policy: 2,
    });
    const big = document.padEnd(MAX_REPORT_BYTES + 1, " ");
    expect((await send(installation, "/v1/reports", big)).status).toBe(413);
    expect(await count("installations")).toBe(0);
    expect(
      (
        await send(
          installation,
          "/v1/reports",
          document.padEnd(MAX_REPORT_BYTES, " "),
        )
      ).status,
    ).toBe(202);
    const declared = await exports.default.fetch(`${ORIGIN}/v1/reports`, {
      method: "POST",
      headers: {
        "Content-Length": "999999",
        "CF-Connecting-IP": "203.0.113.9",
      },
      body: "{}",
    });
    expect(declared.status).toBe(413);
  });

  it("accepts family-only policy 2 diagnostics but requires policy 3 for named releases", async () => {
    const first = await newInstallation();
    const named = {
      family: "edge",
      version: "1.6.0",
      events: { "renderer.failure": 1 },
      failureCodes: { renderer_failure: 1 },
    };
    const diagnosticsReport = (policy: number, version: string) => ({
      ...report(first),
      policy,
      reliability: { failureDiagnostics: [{ ...named, version }] },
    });
    resetMeter();
    expect(
      (await send(first, "/v1/reports", diagnosticsReport(1, "other"))).status,
    ).toBe(400);
    expect(
      (await send(first, "/v1/reports", diagnosticsReport(2, named.version)))
        .status,
    ).toBe(400);
    expect(meter.rowsWritten).toBe(0);
    expect(
      (await send(first, "/v1/reports", diagnosticsReport(2, "other"))).status,
    ).toBe(202);
    const second = await newInstallation();
    const upgraded = {
      ...diagnosticsReport(3, named.version),
      installationId: second.id,
    };
    expect((await send(second, "/v1/reports", upgraded)).status).toBe(202);
    expect(await count("windows")).toBe(2);
  });

  it("pauses ingestion with the kill switch and caps daily reports", async () => {
    const first = await newInstallation();
    await env.DB.prepare("UPDATE config SET ingestion_enabled = 0").run();
    resetConfigCache();
    const paused = await send(first, "/v1/reports", report(first));
    expect(paused.status).toBe(503);
    expect((await body(paused)).error?.code).toBe("ingestion_paused");
    expect(Number(paused.headers.get("Retry-After"))).toBeGreaterThanOrEqual(
      3600,
    );

    await env.DB.prepare(
      "UPDATE config SET ingestion_enabled = 1, max_daily_reports = 1",
    ).run();
    resetConfigCache();
    expect((await send(first, "/v1/reports", report(first))).status).toBe(202);
    const second = await newInstallation();
    const capped = await send(second, "/v1/reports", report(second));
    expect(capped.status).toBe(503);
    expect((await body(capped)).error?.code).toBe("capacity_reached");
    // Retries are pushed past the next UTC midnight, never into a tight loop.
    const midnight = (Math.floor(Date.now() / 86_400_000) + 1) * 86_400;
    expect(
      Number(capped.headers.get("Retry-After")) + Math.floor(Date.now() / 1000),
    ).toBeGreaterThanOrEqual(midnight - 1);
  });

  it("returns the configured reporting interval", async () => {
    await env.DB.prepare("UPDATE config SET interval_hours = 168").run();
    resetConfigCache();
    const installation = await newInstallation();
    expect(
      (
        await body(
          await send(installation, "/v1/reports", report(installation)),
        )
      ).data?.["intervalHours"],
    ).toBe(168);
  });

  it("rate limits one client address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const installation = await newInstallation();
      statuses.push(
        (await send(installation, "/v1/reports", "{}", { ip: "192.0.2.77" }))
          .status,
      );
    }
    expect(statuses).toContain(429);
  });
});

describe("deletion", () => {
  it("deletes an installation's retained data only with its own key", async () => {
    const installation = await newInstallation();
    await send(installation, "/v1/reports", report(installation));
    const intruder = await newInstallation();
    const forged = await send(
      { ...intruder, id: installation.id },
      "/v1/delete",
      { installationId: installation.id },
    );
    expect(forged.status).toBe(401);
    expect(await count("installations")).toBe(1);
    const deleted = await send(installation, "/v1/delete", {
      installationId: installation.id,
    });
    expect(deleted.status).toBe(200);
    expect(await count("installations")).toBe(0);
    expect(await count("windows")).toBe(0);
    expect(
      (await send(installation, "/v1/reports", report(installation))).status,
    ).toBe(409);
    expect(await count("installations")).toBe(0);
    expect(await count("windows")).toBe(0);
    expect(
      (
        await send(installation, "/v1/delete", {
          installationId: installation.id,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await send(installation, "/v1/delete", {
          installationId: installation.id,
          extra: 1,
        })
      ).status,
    ).toBe(400);
  });
});

describe("public endpoints", () => {
  it("answers health and an empty statistics state", async () => {
    expect((await exports.default.fetch(`${ORIGIN}/healthz`)).status).toBe(200);
    await env.DB.prepare("DELETE FROM published").run();
    const statistics = await exports.default.fetch(
      `${ORIGIN}/v1/statistics?empty=1`,
    );
    expect(statistics.status).toBe(200);
    expect(statistics.headers.get("Cache-Control")).toContain("max-age");
    const csv = await exports.default.fetch(`${ORIGIN}/v1/statistics.csv`);
    expect(await csv.text()).toMatch(/^day,metric,value,installations,amount/);
    expect((await exports.default.fetch(`${ORIGIN}/v1/reports`)).status).toBe(
      405,
    );
    expect((await exports.default.fetch(`${ORIGIN}/nothing`)).status).toBe(404);
  });
});
