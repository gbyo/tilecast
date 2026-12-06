import type { Aggregate } from "./aggregate";

// Conservative screening rules, not statistical confidence bounds.
const MIN_HOURS = 100;
const MIN_PLAYBACK_BUCKETS = 2;
const MIN_EXTRA_CRASHES = 5;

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
  const playback = points.filter((p) => p.observedSeconds > 0);
  return {
    observedHours: seconds / 3600,
    healthyShare: seconds > 0 ? healthy / seconds : null,
    crashesPer1000Hours: seconds > 0 ? (crashes * 3_600_000) / seconds : null,
    crashes,
    playbackBuckets: new Set(playback.map((p) => p.day)).size,
    peakPlaybackBucketContributors: Math.max(
      0,
      ...playback.map((p) => p.installations),
    ),
  };
}

type Totals = ReturnType<typeof summarize>;

function enough(totals: Totals, minContributors: number): boolean {
  return (
    totals.observedHours >= MIN_HOURS &&
    totals.playbackBuckets >= MIN_PLAYBACK_BUCKETS &&
    totals.peakPlaybackBucketContributors >= minContributors
  );
}

function healthyShareDropped(
  current: Observation[],
  baseline: Observation[],
): boolean {
  const counters = (points: Observation[]) =>
    points.reduce(
      (total, p) => ({
        observed: total.observed + BigInt(p.observedSeconds),
        healthy: total.healthy + BigInt(p.healthySeconds),
      }),
      { observed: 0n, healthy: 0n },
    );
  const next = counters(current);
  const previous = counters(baseline);
  // Ratios are displayed as numbers, but compare the integer counter
  // products exactly so a drop of precisely one percentage point qualifies.
  return (
    100n *
      (previous.healthy * next.observed - next.healthy * previous.observed) >=
    previous.observed * next.observed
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
    if (day < selectedFrom || day > to) continue;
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
        !Number.isInteger(observed) ||
        observed < 0 ||
        typeof healthy !== "number" ||
        !Number.isInteger(healthy) ||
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
  // A bucket can contain multi-day windows or late reports. Use the full
  // selected aggregation range so slower cadences can contribute, without
  // claiming we know which calendar days contained actual playback.
  const groups = new Map<string, Observation[]>();
  for (const p of points) {
    const key = `${p.family}/${p.version.includes("-beta.") ? "beta" : "stable"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }

  const comparisons = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, group]) => {
      const versions = [
        ...new Set(
          group.filter((p) => p.observedSeconds > 0).map((p) => p.version),
        ),
      ].sort(compareVersions);
      if (versions.length === 0) return [];
      const version = versionFilter || versions.at(-1)!;
      const index = versions.indexOf(version);
      if (index < 0) return [];
      const family = group[0]!.family;
      const baseline = versions[index - 1] ?? null;
      const currentPoints = group.filter((p) => p.version === version);
      const baselinePoints = group.filter((p) => p.version === baseline);
      const current = summarize(currentPoints);
      const previous = baseline ? summarize(baselinePoints) : null;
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
          if (healthyShareDropped(currentPoints, baselinePoints))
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
      installations: p.installations,
      ...summarize([p]),
    }));
  return {
    from: selectedFrom,
    to,
    minContributors,
    minHours: MIN_HOURS,
    minPlaybackBuckets: MIN_PLAYBACK_BUCKETS,
    comparisons,
    trend,
  };
}
