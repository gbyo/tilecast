// Deterministic synthetic workload: 5,000 installations report through the
// real request handler, then the daily job aggregates them. D1's own
// rows_read and rows_written figures (collected by src/db.ts) give the cost
// of each operation, which the capacity model in docs/mosaic-capacity.md
// extrapolates. No production infrastructure is contacted.
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { meter, resetMeter } from "../src/db";
import { runScheduled } from "../src/jobs";
import type { PublishedStatistics } from "../src/statistics";
import {
  dayIso,
  newInstallation,
  ORIGIN,
  send,
  today,
  type Installation,
} from "./helpers";

const INSTALLATIONS = 5000;

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)] as T;
}

/** A report shaped like a typical small-to-medium installation. */
function realisticReport(
  random: () => number,
  installation: Installation,
  endDay: number,
  reliability: boolean,
  features: boolean,
) {
  const screens = Math.max(1, Math.round(Math.exp(random() * 4)));
  const family = pick(random, [
    "edge",
    "edge",
    "android",
    "android",
    "electron-linux",
    "windows",
    "browser",
  ]);
  const version = pick(random, [
    "0.27.0",
    "0.27.0",
    "0.26.1",
    "0.26.0",
    "0.27.0-beta.3",
  ]);
  const categories = [
    "installation",
    ...(reliability ? ["reliability"] : []),
    ...(features ? ["features"] : []),
  ];
  const observed = screens * 86400;
  const healthy = Math.floor(observed * (0.95 + random() * 0.05));
  const document: Record<string, unknown> = {
    schema: 1,
    policy: 1,
    installationId: installation.id,
    reportId: installation.id.slice(0, 10) + "AAAAAAAAAAAA",
    window: { start: dayIso(endDay - 1), end: dayIso(endDay) },
    categories,
    installation: {
      server: {
        version,
        channel: version.includes("beta") ? "beta" : "stable",
        installMethod: "container",
        os: "linux",
        distribution: pick(random, ["debian", "ubuntu", "alpine"]),
        distributionMajor: 12,
        architecture: pick(random, ["amd64", "arm64"]),
        cpus: pick(random, ["2", "3-4", "5-8"]),
        memory: pick(random, ["2-4", "4-8", "8-16"]),
        databaseMajor: pick(random, [16, 17]),
        age: pick(random, ["7-30d", "30-90d", "90-365d"]),
        uptime: "1-7d",
      },
      screens: {
        registered: screens,
        active1d: screens,
        active7d: screens,
        active30d: screens,
        groups: Math.floor(screens / 4),
        size: screens > 20 ? "21-50" : screens > 5 ? "6-20" : "2-5",
      },
      players: {
        families: { [family]: screens },
        versions: [{ family, version: "0.27.0", screens }],
        resolutions: { "1920-2559": screens },
        capabilities: { "display.power": Math.floor(screens / 2) },
      },
    },
  };
  if (reliability) {
    document["reliability"] = {
      coverage: { screens, partial: false },
      playback: [
        {
          family,
          version: "0.27.0",
          screens,
          observed,
          healthy,
          stalled: observed - healthy,
          black: 0,
          droppedFrames: Math.floor(random() * 500),
          jankFrames: Math.floor(random() * 2000),
          rendererCrashes: random() < 0.05 ? 1 : 0,
          decoderInitFailures: 0,
          surfaceLost: 0,
          events: {
            "renderer.failure": random() < 0.05 ? 1 : 0,
            "connection.lost": Math.floor(random() * 3),
          },
        },
      ],
      connectivity: {
        connected: observed,
        disconnected: Math.floor(random() * 600),
        reconnects: Math.floor(random() * 5),
        requests: screens * 288 * 3,
        failures: Math.floor(random() * 4),
        roundTrip: [screens * 200, screens * 80, 8, 0, 0, 0],
        dns: [screens * 250, 30, 8, 0, 0, 0],
      },
      cache: {
        hits: screens * 100,
        misses: Math.floor(random() * 20),
        evictions: 0,
        integrityFailures: 0,
        downloadResumes: 0,
        downloadFailures: 0,
        downloadedMiB: Math.floor(random() * 2000),
      },
      devices: [
        {
          family,
          screens,
          rendererReporting: family === "edge" ? screens : 0,
          safeMode: 0,
          rendererRestarted: 0,
          unexpectedReboots: 0,
          thermal: { nominal: observed },
          networkLinks: { ethernet: screens },
          decoderPaths: { hardware: screens },
          refreshRates: { "50-61": screens },
          shutdownReasons: { clean: screens },
          startupFirstFrame: [0, screens, 0, 0, 0, 0],
        },
      ],
      updates:
        random() < 0.2
          ? [
              {
                family,
                target: "0.27.0",
                channel: "stable",
                outcomes: {
                  succeeded: screens,
                  failed: random() < 0.1 ? 1 : 0,
                },
              },
            ]
          : [],
      server: {
        mediaJobs: { succeeded: Math.floor(random() * 30), failed: 0 },
        backups: { succeeded: 1, failed: 0 },
        dataSources: { healthy: 3, failing: 0 },
      },
    };
  }
  if (features) {
    document["features"] = {
      content: {
        layouts: Math.floor(random() * 20),
        playlists: Math.floor(random() * 30),
        campaigns: 0,
        assets: {
          image: Math.floor(random() * 400),
          video: Math.floor(random() * 50),
          widget: Math.floor(random() * 30),
        },
        mediaSizes: [100, 50, 10, 1, 0],
        videoCodecs: { h264: 40, hevc: 2 },
        schedules: { weekly: Math.floor(random() * 10) },
      },
      widgets: { clock: 3, weather: 2, ticker: 1, "news-feed": 1 },
      dataSources: { rss: 2, weather: 1 },
      plugins: {
        bundled: { emergency_alerts: 1 },
        marketplace: [],
        private: 0,
      },
      management: {
        spanGroups: 0,
        locations: 1,
        presentationNetworks: 0,
        customRoles: 0,
        users: "2-5",
        mfaScope: "none",
        reviewPolicy: "off",
        scheduledBackups: true,
        snapshots: false,
        notifications: true,
        webhooks: 0,
        integrationTokens: 0,
        playerPolicies: 2,
        customFonts: 0,
      },
      usage: {
        commands: { playback: 3, diagnostics: 1 },
        publications: Math.floor(random() * 10),
        liveView: 1,
        takeovers: 0,
        proofOfPlay: screens,
        updateDeployments: 0,
      },
    };
  }
  return document;
}

describe("synthetic workload", () => {
  it("measures 5,000 daily reports, aggregation, publication and cleanup", async () => {
    const random = rng(20261130);
    const target = today() - 2;
    const sizes: number[] = [];
    const installations: Installation[] = [];

    resetMeter();
    for (let i = 0; i < INSTALLATIONS; i += 1) {
      const installation = await newInstallation();
      installations.push(installation);
      const document = realisticReport(
        random,
        installation,
        target + 1,
        random() < 0.75,
        random() < 0.6,
      );
      const text = JSON.stringify(document);
      sizes.push(new TextEncoder().encode(text).byteLength);
      const response = await send(installation, "/v1/reports", text);
      if (response.status !== 202)
        throw new Error(
          `report ${i}: ${response.status} ${await response.text()}`,
        );
    }
    const ingest = { ...meter };

    // Retries of 5% of reports, as after a network failure.
    resetMeter();
    const retryRandom = rng(7);
    let retries = 0;
    for (const installation of installations) {
      if (retryRandom() >= 0.05) continue;
      retries += 1;
      const document = realisticReport(
        rng(1),
        installation,
        target + 1,
        true,
        true,
      );
      document["reportId"] = installation.id.slice(0, 10) + "AAAAAAAAAAAA";
      const response = await send(installation, "/v1/reports", document);
      expect([200, 202]).toContain(response.status);
    }
    const retry = { ...meter };

    // Seven days of earlier windows, as retention would hold them, so the
    // job's scans and the cleanup delete run against realistic table sizes.
    await env.DB.prepare(
      "INSERT INTO windows SELECT installation_id, start_minute - 1440 * 8, end_minute - 1440 * 8, day - 8, report_id, data FROM windows",
    ).run();
    for (let back = 1; back <= 6; back += 1) {
      await env.DB.prepare(
        `INSERT INTO windows SELECT installation_id, start_minute - 1440 * ${back}, end_minute - 1440 * ${back}, day - ${back}, report_id, data FROM windows WHERE day = ?`,
      )
        .bind(target)
        .run();
    }

    const storage = await env.DB.prepare(
      "SELECT (SELECT sum(length(snapshot)) FROM installations) AS snapshots, (SELECT sum(length(data)) FROM windows WHERE day = ?) AS windows_day",
    )
      .bind(target)
      .first<{ snapshots: number; windows_day: number }>();

    resetMeter();
    let slices = 0;
    const phases: Record<
      string,
      { slices: number; rowsRead: number; rowsWritten: number }
    > = {};
    for (;;) {
      const before = { ...meter };
      const phase = await runScheduled(env, new Date());
      if (phase === "done") break;
      slices += 1;
      const entry = (phases[phase] ??= {
        slices: 0,
        rowsRead: 0,
        rowsWritten: 0,
      });
      entry.slices += 1;
      entry.rowsRead += meter.rowsRead - before.rowsRead;
      entry.rowsWritten += meter.rowsWritten - before.rowsWritten;
      if (slices > 2000) throw new Error("aggregation did not finish");
    }
    const aggregation = { ...meter };

    resetMeter();
    await caches.default.delete(new Request(`${ORIGIN}/v1/statistics`));
    for (let i = 0; i < 100; i += 1)
      await exports.default.fetch(`${ORIGIN}/v1/statistics`);
    const publicReads = { ...meter };
    const statistics = (
      (await (
        await exports.default.fetch(`${ORIGIN}/v1/statistics`)
      ).json()) as { data: PublishedStatistics }
    ).data;

    sizes.sort((a, b) => a - b);
    const average = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    const results = {
      installations: INSTALLATIONS,
      reportBytes: {
        average: Math.round(average),
        p95: sizes[Math.floor(sizes.length * 0.95)],
        max: sizes.at(-1),
      },
      perReport: {
        rowsRead: ingest.rowsRead / INSTALLATIONS,
        rowsWritten: ingest.rowsWritten / INSTALLATIONS,
        queries: ingest.queries / INSTALLATIONS,
      },
      perRetry: {
        retries,
        rowsRead: retry.rowsRead / retries,
        rowsWritten: retry.rowsWritten / retries,
      },
      aggregation: {
        slices,
        rowsRead: aggregation.rowsRead,
        rowsWritten: aggregation.rowsWritten,
        phases,
      },
      publicStatistics: {
        requests: 100,
        queries: publicReads.queries,
        rowsRead: publicReads.rowsRead,
      },
      storage: {
        snapshotBytes: storage?.snapshots,
        windowBytesPerDay: storage?.windows_day,
      },
    };
    console.log(`MOSAIC_WORKLOAD ${JSON.stringify(results)}`);

    expect(statistics.overview?.installations).toBe(INSTALLATIONS);
    expect(results.reportBytes.max).toBeLessThan(16384);
    expect(average).toBeLessThan(5120);
    // One cached statistics document serves all public requests.
    expect(publicReads.queries).toBeLessThanOrEqual(1);
    // Daily budget at 5,000 installations, including aggregation and cleanup.
    const dailyWrites =
      ingest.rowsWritten + retry.rowsWritten + aggregation.rowsWritten;
    const dailyReads =
      ingest.rowsRead + retry.rowsRead + aggregation.rowsRead + 288;
    expect(dailyWrites).toBeLessThan(25_000);
    expect(dailyReads).toBeLessThan(500_000);
  });
});
