// Scheduled aggregation. One cron trigger runs every five minutes and does a
// small, bounded slice of work, because a Free plan cron invocation has 10 ms
// of CPU. A day's job is resumable: its phase, cursor and partial aggregate
// live in one row of the jobs table.
//
// Day D's reliability windows arrive during D+1 (each Server reports at its
// own time of day), so day D is aggregated on D+2.
import {
  contribute,
  contributeReliabilityInstallation,
  emptyAggregate,
  type Aggregate,
} from "./aggregate";
import { all, batch, first, run } from "./db";
import { buildPublished, type TrendPoint } from "./statistics";

export const MINUTES_PER_DAY = 1440;
export const INSTALLATION_RETENTION_DAYS = 30;
export const WINDOW_RETENTION_DAYS = 7;
const HISTORY_DAYS = 90;

export function dayNumber(date: Date): number {
  return Math.floor(date.getTime() / 86_400_000);
}

type Phase = "snapshots" | "windows" | "finalize" | "cleanup" | "done";
type Partial = { snapshot: Aggregate; reliability: Aggregate };

export type Settings = {
  minContributors: number;
  snapshotBatch: number;
  windowBatch: number;
};

export function settingsFrom(env: Env): Settings {
  const number = (value: string | undefined, fallback: number, max: number) => {
    const parsed = Number.parseInt(value ?? "", 10);
    return Number.isFinite(parsed) && parsed > 0
      ? Math.min(parsed, max)
      : fallback;
  };
  return {
    minContributors: number(env.MIN_CONTRIBUTORS, 10, 1000),
    snapshotBatch: number(env.SNAPSHOT_BATCH, 100, 1000),
    windowBatch: number(env.WINDOW_BATCH, 200, 2000),
  };
}

export async function activeWithinDays(db: D1Database): Promise<number> {
  const row = await first<{ interval_hours: number }>(
    db.prepare("SELECT interval_hours FROM config WHERE id = 1"),
  );
  return Math.max(7, Math.ceil((row?.interval_hours ?? 24) / 24) + 1);
}

/** Runs one slice of the current day's job. Returns the phase it worked on. */
export async function runScheduled(env: Env, now: Date): Promise<Phase> {
  const settings = settingsFrom(env);
  const db = env.DB;
  const target = dayNumber(now) - 2;
  const job = await first<{ phase: Phase; cursor: string; partial: string }>(
    db
      .prepare("SELECT phase, cursor, partial FROM jobs WHERE day = ?")
      .bind(target),
  );
  if (!job) {
    const partial: Partial = {
      snapshot: emptyAggregate(),
      reliability: emptyAggregate(),
    };
    await run(
      db
        .prepare(
          "INSERT INTO jobs (day, phase, cursor, partial, updated_at) VALUES (?, 'snapshots', '', ?, ?) ON CONFLICT(day) DO NOTHING",
        )
        .bind(target, JSON.stringify(partial), now.getTime()),
    );
    return "snapshots";
  }
  if (job.phase === "done") return "done";
  const partial = JSON.parse(job.partial) as Partial;
  const save = (phase: Phase, cursor: string) =>
    run(
      db
        .prepare(
          "UPDATE jobs SET phase = ?, cursor = ?, partial = ?, updated_at = ? WHERE day = ?",
        )
        .bind(phase, cursor, JSON.stringify(partial), now.getTime(), target),
    );

  switch (job.phase) {
    case "snapshots": {
      const within = await activeWithinDays(db);
      const results = await all<{
        id: string;
        categories: number;
        snapshot: string;
      }>(
        db
          .prepare(
            "SELECT id, categories, snapshot FROM installations WHERE id > ? AND last_seen_day > ? ORDER BY id LIMIT ?",
          )
          .bind(job.cursor, target - within, settings.snapshotBatch),
      );
      for (const row of results) {
        const sections = JSON.parse(row.snapshot) as {
          installation?: unknown;
          features?: unknown;
        };
        const categories = categoryNames(row.categories);
        contribute(
          partial.snapshot,
          "installation",
          sections.installation,
          categories,
        );
        if (sections.features !== undefined) {
          // The same installation, so it is not counted twice.
          contribute(
            partial.snapshot,
            "features",
            sections.features,
            categories,
            false,
          );
        }
      }
      const last = results.at(-1);
      await save(
        results.length < settings.snapshotBatch ? "windows" : "snapshots",
        results.length < settings.snapshotBatch ? "" : (last?.id ?? ""),
      );
      return "snapshots";
    }
    case "windows": {
      const results = await all<{
        installation_id: string;
        sections: string;
      }>(
        db
          .prepare(
            "SELECT installation_id, json_group_array(json(data)) AS sections FROM windows WHERE installation_id > ?1 AND day = ?2 GROUP BY installation_id ORDER BY installation_id LIMIT ?3",
          )
          .bind(job.cursor, target, settings.windowBatch),
      );
      for (const row of results)
        contributeReliabilityInstallation(
          partial.reliability,
          JSON.parse(row.sections) as unknown[],
        );
      const last = results.at(-1);
      const done = results.length < settings.windowBatch;
      await save(
        done ? "finalize" : "windows",
        done || !last ? "" : last.installation_id,
      );
      return "windows";
    }
    case "finalize": {
      const trend: TrendPoint = {
        day: "",
        installations: partial.snapshot.installations,
        registeredScreens: sum(
          partial.snapshot,
          "installation.screens.registered",
        ),
        activeScreens: sum(partial.snapshot, "installation.screens.active1d"),
      };
      await batch(db, [
        db
          .prepare(
            "INSERT OR REPLACE INTO daily (day, kind, data) VALUES (?, 'snapshot', ?)",
          )
          .bind(target, JSON.stringify(partial.snapshot)),
        db
          .prepare(
            "INSERT OR REPLACE INTO daily (day, kind, data) VALUES (?, 'reliability', ?)",
          )
          .bind(target, JSON.stringify(partial.reliability)),
        db
          .prepare(
            "INSERT OR REPLACE INTO daily (day, kind, data) VALUES (?, 'trend', ?)",
          )
          .bind(target, JSON.stringify(trend)),
      ]);
      const results = await all<{ day: number; data: string }>(
        db
          .prepare(
            "SELECT day, data FROM daily WHERE kind = 'trend' AND day > ? AND day <= ? ORDER BY day",
          )
          .bind(target - HISTORY_DAYS, target),
      );
      const history = results.map((row) => {
        const point = JSON.parse(row.data) as TrendPoint;
        const snapshot = emptyAggregate();
        snapshot.installations = point.installations;
        snapshot.metrics["installation.screens.registered"] = {
          kind: "integer",
          sum: point.registeredScreens ?? 0,
          installations: point.installations,
          adopted: 0,
        };
        snapshot.metrics["installation.screens.active1d"] = {
          kind: "integer",
          sum: point.activeScreens ?? 0,
          installations: point.installations,
          adopted: 0,
        };
        return { day: row.day, snapshot };
      });
      const published = buildPublished({
        day: target,
        snapshot: partial.snapshot,
        reliability: partial.reliability,
        history,
        k: settings.minContributors,
        activeWithinDays: await activeWithinDays(db),
        now,
      });
      await run(
        db
          .prepare(
            "INSERT OR REPLACE INTO published (id, day, generated_at, data) VALUES (1, ?, ?, ?)",
          )
          .bind(target, now.getTime(), JSON.stringify(published)),
      );
      // The partial aggregate now lives in daily; drop it from the job row.
      partial.snapshot = emptyAggregate();
      partial.reliability = emptyAggregate();
      await save("cleanup", "");
      return "finalize";
    }
    case "cleanup": {
      const today = dayNumber(now);
      await batch(db, [
        db
          .prepare("DELETE FROM windows WHERE day < ?")
          .bind(today - WINDOW_RETENTION_DAYS),
        db
          .prepare("DELETE FROM installations WHERE last_seen_day < ?")
          .bind(today - INSTALLATION_RETENTION_DAYS),
        db
          .prepare("DELETE FROM jobs WHERE day < ?")
          .bind(today - INSTALLATION_RETENTION_DAYS),
        db.prepare("DELETE FROM usage WHERE day < ?").bind(today - 400),
        db
          .prepare("DELETE FROM retired_installations WHERE day < ?")
          .bind(today - 1),
      ]);
      await save("done", "");
      return "cleanup";
    }
  }
  return job.phase;
}

function sum(aggregate: Aggregate, id: string): number {
  const metric = aggregate.metrics[id];
  return metric?.kind === "integer" ? metric.sum : 0;
}

const CATEGORY_BITS: [string, number][] = [
  ["installation", 1],
  ["reliability", 2],
  ["features", 4],
];

export function categoryBits(categories: string[]): number {
  return CATEGORY_BITS.reduce(
    (bits, [name, bit]) => (categories.includes(name) ? bits | bit : bits),
    0,
  );
}

export function categoryNames(bits: number): string[] {
  return CATEGORY_BITS.filter(([, bit]) => (bits & bit) !== 0).map(
    ([name]) => name,
  );
}
