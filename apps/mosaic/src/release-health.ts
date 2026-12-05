import type { Aggregate } from "./aggregate";

// Conservative screening rules, not statistical confidence bounds.
const MIN_HOURS = 100;
const MIN_DAYS = 3;
const MIN_EXTRA_CRASHES = 5;
const LOOKBACK_DAYS = 7;

type Observation = {
  day: string;
  family: string;
  version: string;
  installations: number;
  observedSeconds: number;
  healthySeconds: number;
  rendererCrashes: number;
};

function versionParts(version: string): number[] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(version);
  return match
    ? [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        match[4] ? Number(match[4]) : Infinity,
      ]
    : null;
}

function compareVersions(a: string, b: string): number {
  const left = versionParts(a)!;
  const right = versionParts(b)!;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i]! < right[i]! ? -1 : 1;
  }
  return 0;
}

function summarize(points: Observation[]) {
  const seconds = points.reduce((sum, p) => sum + p.observedSeconds, 0);
  const healthy = points.reduce((sum, p) => sum + p.healthySeconds, 0);
  const crashes = points.reduce((sum, p) => sum + p.rendererCrashes, 0);
  return {
    observedHours: seconds / 3600,
    healthyShare: seconds > 0 ? healthy / seconds : null,
    crashesPer1000Hours: seconds > 0 ? (crashes * 3_600_000) / seconds : null,
    crashes,
    days: points.length,
    peakDailyContributors: Math.max(0, ...points.map((p) => p.installations)),
  };
}

type Totals = ReturnType<typeof summarize>;

function enough(totals: Totals, minContributors: number): boolean {
  return (
    totals.observedHours >= MIN_HOURS &&
    totals.days >= MIN_DAYS &&
    totals.peakDailyContributors >= minContributors
  );
}

// Use retained daily aggregates only: no new reports, D1 reads or identity
// data. Activity-only rows cannot contribute to an exposure-based rate.
export function releaseHealth(
  daily: { day: string; aggregate: Aggregate }[],
  selectedFrom: string,
  to: string,
  familyFilter: string,
  versionFilter: string,
  minContributors: number,
) {
  const points: Observation[] = [];
  for (const { day, aggregate } of daily) {
    const metric = aggregate.metrics["reliability.playback"];
    if (metric?.kind !== "rows") continue;
    for (const row of Object.values(metric.rows)) {
      const [family, version] = row.dimensions;
      if (
        !family ||
        !version ||
        family === "unknown" ||
        !versionParts(version) ||
        (familyFilter && family !== familyFilter)
      )
        continue;
      const { observed, healthy, rendererCrashes } = row.measures;
      if (
        typeof observed !== "number" ||
        observed <= 0 ||
        typeof healthy !== "number" ||
        healthy < 0 ||
        healthy > observed ||
        typeof rendererCrashes !== "number" ||
        rendererCrashes < 0
      )
        continue;
      points.push({
        day,
        family,
        version,
        installations: row.installations,
        observedSeconds: observed,
        healthySeconds: healthy,
        rendererCrashes,
      });
    }
  }
  const lookback = new Date(
    Date.parse(to + "T00:00:00Z") - (LOOKBACK_DAYS - 1) * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  const from = selectedFrom > lookback ? selectedFrom : lookback;
  const recent = points.filter((p) => p.day >= from);
  const groups = new Map<string, Observation[]>();
  for (const p of recent) {
    const key = `${p.family}/${p.version.includes("-beta.") ? "beta" : "stable"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }

  const comparisons = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, group]) => {
      const versions = [...new Set(group.map((p) => p.version))].sort(
        compareVersions,
      );
      const version = versionFilter || versions.at(-1)!;
      const index = versions.indexOf(version);
      if (index < 0) return [];
      const family = group[0]!.family;
      const baseline = versions[index - 1] ?? null;
      const current = summarize(group.filter((p) => p.version === version));
      const previous = baseline
        ? summarize(group.filter((p) => p.version === baseline))
        : null;
      const reasons: string[] = [];
      let status:
        | "no_baseline"
        | "insufficient_data"
        | "potential_regression"
        | "no_flagged_change" = "no_baseline";
      if (previous) {
        status = "insufficient_data";
        if (
          enough(current, minContributors) &&
          enough(previous, minContributors)
        ) {
          const expected =
            (previous.crashes * current.observedHours) / previous.observedHours;
          if (
            current.crashes >= 2 * expected &&
            current.crashes - expected >= MIN_EXTRA_CRASHES
          )
            reasons.push("Renderer crashes increased");
          if (previous.healthyShare! - current.healthyShare! >= 0.01)
            reasons.push(
              "Healthy playback fell by at least 1 percentage point",
            );
          status = reasons.length
            ? "potential_regression"
            : "no_flagged_change";
        }
      }
      return [
        { family, version, baseline, current, previous, status, reasons },
      ];
    });
  const trendKeys = new Set(
    comparisons.flatMap((c) =>
      [c.version, c.baseline]
        .filter(Boolean)
        .map((version) => `${c.family}/${version}`),
    ),
  );
  const trend = points
    .filter((p) => trendKeys.has(`${p.family}/${p.version}`))
    .map((p) => ({
      day: p.day,
      family: p.family,
      version: p.version,
      ...summarize([p]),
    }));
  return {
    from,
    to,
    minContributors,
    minHours: MIN_HOURS,
    minDays: MIN_DAYS,
    comparisons,
    trend,
  };
}
