import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { suppress } from "../src/aggregate";
import { resetConfigCache } from "../src/config";
import { runScheduled } from "../src/jobs";
import type { PublishedStatistics } from "../src/statistics";
import { newInstallation, ORIGIN, report, send, today } from "./helpers";

async function runUntilDone(now = new Date()): Promise<number> {
  for (let slice = 1; slice < 500; slice += 1) {
    if ((await runScheduled(env, now)) === "done") return slice;
  }
  throw new Error("aggregation did not finish");
}

async function published(): Promise<PublishedStatistics> {
  // The endpoint is cached for an hour; earlier tests' documents must not leak in.
  await caches.default.delete(new Request(`${ORIGIN}/v1/statistics`));
  const response = await exports.default.fetch(`${ORIGIN}/v1/statistics`);
  return ((await response.json()) as { data: PublishedStatistics }).data;
}

beforeEach(async () => {
  await env.DB.batch(
    [
      "installations",
      "windows",
      "usage",
      "daily",
      "published",
      "jobs",
      "retired_installations",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  resetConfigCache();
});

describe("suppression", () => {
  it("merges rare values and protects a lone rare value with complementary suppression", () => {
    expect(
      suppress(
        [
          { value: "a", installations: 10 },
          { value: "b", installations: 8 },
        ],
        3,
      ),
    ).toEqual([
      { value: "a", installations: 10 },
      { value: "b", installations: 8 },
    ]);
    // One rare value: the smallest published value joins "other".
    expect(
      suppress(
        [
          { value: "a", installations: 10 },
          { value: "b", installations: 8 },
          { value: "rare", installations: 1 },
        ],
        3,
      ),
    ).toEqual([
      { value: "a", installations: 10 },
      { value: "other", installations: 9 },
    ]);
    // Several rare values merge on their own.
    expect(
      suppress(
        [
          { value: "a", installations: 10 },
          { value: "r1", installations: 1 },
          { value: "r2", installations: 2 },
        ],
        3,
      ),
    ).toEqual([
      { value: "a", installations: 10 },
      { value: "other", installations: 3 },
    ]);
    // A lone rare value with nothing to hide behind is not published.
    expect(suppress([{ value: "rare", installations: 1 }], 3)).toEqual([]);
  });
});

describe("daily aggregation", () => {
  it("aggregates snapshots and windows into suppressed public statistics", async () => {
    const day = today() - 2;
    const versions = [
      "0.27.0",
      "0.27.0",
      "0.27.0",
      "0.27.0",
      "0.26.1",
      "0.26.1",
      "0.26.1",
      "0.25.0",
    ];
    // Pooled healthy share is (86000+86000+...+43200)/(7*86400), not the
    // mean of per-installation shares.
    const ids: string[] = [];
    for (const [index, version] of versions.entries()) {
      const installation = await newInstallation();
      ids.push(installation.id, installation.publicKey);
      const response = await send(
        installation,
        "/v1/reports",
        report(installation, {
          windowEndDay: day + 1,
          serverVersion: version,
          screens: index + 1,
          playback: [
            {
              family: "edge",
              version: "0.27.0",
              observed: index === 7 ? 43200 : 86400,
              healthy: index === 7 ? 0 : 86400,
            },
          ],
          updates: [
            { family: "edge", target: "0.27.0", succeeded: 9, failed: 1 },
          ],
        }),
      );
      expect(response.status).toBe(202);
    }
    const slices = await runUntilDone();
    expect(slices).toBeGreaterThan(3);
    const statistics = await published();
    expect(statistics.status).toBe("ok");
    expect(statistics.overview?.installations).toBe(8);
    expect(statistics.overview?.registeredScreens).toBe(36);
    // 0.25.0 has one installation: hidden, with 0.26.1 merged in beside it.
    expect(statistics.distributions["installation.server.version"]).toEqual([
      { value: "0.27.0", installations: 4 },
      { value: "other", installations: 4 },
    ]);
    const playback = statistics.reliability.playback.find(
      (row) => row.family === "edge",
    );
    expect(playback?.healthyShare).toBeCloseTo(
      (7 * 86400) / (7 * 86400 + 43200),
      6,
    );
    expect(playback?.observedHours).toBe(
      Math.round((7 * 86400 + 43200) / 3600),
    );
    const updates = statistics.reliability.updates.find(
      (row) => row.family === "edge",
    );
    expect(updates?.successRate).toBeCloseTo(0.9, 6);
    expect(statistics.coverage.reliabilityInstallations).toBe(8);
    // Published statistics never carry identifiers.
    const text = JSON.stringify(statistics);
    for (const id of ids) expect(text).not.toContain(id);
  });

  it("does not let multiple versions or zero-valued features satisfy suppression", async () => {
    const day = today() - 2;
    for (let index = 0; index < 4; index += 1) {
      const installation = await newInstallation();
      const data = report(installation, {
        windowEndDay: day + 1,
        playback:
          index === 0
            ? ["0.25.0", "0.26.0", "0.27.0"].map((version) => ({
                family: "edge",
                version,
                observed: 60,
                healthy: 60,
              }))
            : [],
        updates:
          index === 0
            ? ["0.25.0", "0.26.0", "0.27.0"].map((target) => ({
                family: "edge",
                target,
                succeeded: 1,
                failed: 0,
              }))
            : [],
      });
      data["features"] = { content: { layouts: index === 0 ? 7 : 0 } };
      expect((await send(installation, "/v1/reports", data)).status).toBe(202);
    }
    await runUntilDone();
    const statistics = await published();
    expect(statistics.status).toBe("ok");
    expect(statistics.reliability.playback).toEqual([]);
    expect(statistics.reliability.updates).toEqual([]);
    expect(statistics.adoption["features.content.layouts"]).toBeUndefined();
  });

  it("aggregates a signed late report in a future open job", async () => {
    const day = today();
    await runUntilDone();
    const installation = await newInstallation();
    expect(
      (
        await send(
          installation,
          "/v1/reports",
          report(installation, {
            windowEndDay: day - 1,
          }),
        )
      ).status,
    ).toBe(202);
    const stored = await env.DB.prepare(
      "SELECT day FROM windows WHERE installation_id = ?",
    )
      .bind(installation.id)
      .first<{ day: number }>();
    expect(stored?.day).toBe(day);
    await runUntilDone(new Date((day + 2) * 86_400_000));
    const daily = await env.DB.prepare(
      "SELECT data FROM daily WHERE day = ? AND kind = 'reliability'",
    )
      .bind(day)
      .first<{ data: string }>();
    expect(JSON.parse(daily?.data ?? "{}").installations).toBe(1);
  });

  it("publishes nothing below the minimum and treats missing reports as missing", async () => {
    const day = today() - 2;
    for (let i = 0; i < 2; i += 1) {
      const installation = await newInstallation();
      await send(
        installation,
        "/v1/reports",
        report(installation, {
          windowEndDay: day + 1,
          categories: ["installation"],
        }),
      );
    }
    await runUntilDone();
    const statistics = await published();
    expect(statistics.status).toBe("insufficient_data");
    expect(statistics.overview).toBeUndefined();
    expect(statistics.distributions).toEqual({});
    expect(statistics.coverage.reliabilityInstallations).toBe(0);
  });

  it("applies retention without scanning per report", async () => {
    const day = today();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO installations VALUES ('old-installation-id-xxxx', 'k', ?, ?, 'r', 0, 1, '{}')",
      ).bind(day - 60, day - 31),
      env.DB.prepare(
        "INSERT INTO installations VALUES ('new-installation-id-xxxx', 'k', ?, ?, 'r', 0, 1, '{}')",
      ).bind(day - 60, day - 1),
      env.DB.prepare(
        "INSERT INTO windows VALUES ('new-installation-id-xxxx', ?, ?, ?, 'r', '{}')",
      ).bind((day - 9) * 1440, (day - 8) * 1440, day - 9),
      env.DB.prepare(
        "INSERT INTO windows VALUES ('new-installation-id-xxxx', ?, ?, ?, 'r', '{}')",
      ).bind((day - 2) * 1440, (day - 1) * 1440, day - 2),
    ]);
    await runUntilDone();
    const installations = await env.DB.prepare(
      "SELECT id FROM installations",
    ).all<{ id: string }>();
    expect(installations.results.map((row) => row.id)).toEqual([
      "new-installation-id-xxxx",
    ]);
    const windows = await env.DB.prepare("SELECT day FROM windows").all<{
      day: number;
    }>();
    expect(windows.results.map((row) => row.day)).toEqual([day - 2]);
    // Once done, a trigger only reads the job row.
    expect(await runScheduled(env, new Date())).toBe("done");
  });
});
