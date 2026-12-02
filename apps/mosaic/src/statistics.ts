// Public statistics. Built once per aggregation day from the daily
// aggregates and stored as one row, so public traffic never runs a query per
// visitor. Only metrics marked public in the registry appear, and every value
// passes the minimum-contributor threshold.
import {
  suppress,
  type Aggregate,
  type CountsAggregate,
  type Entry,
  type HistogramAggregate,
  type IntegerAggregate,
  type RowsAggregate,
  type ValueAggregate,
} from "./aggregate";
import { metricsById, registry } from "./registry";

export type TrendPoint = {
  day: string;
  installations: number;
  registeredScreens: number | null;
  activeScreens: number | null;
};

export type PublishedStatistics = {
  status: "ok" | "insufficient_data";
  day: string;
  generatedAt: string;
  minimumInstallations: number;
  coverage: {
    participatingInstallations: number;
    activeWithinDays: number;
    reliabilityInstallations: number;
    featureInstallations: number;
    note: string;
  };
  overview?: {
    installations: number;
    registeredScreens: number;
    activeScreens1d: number;
    activeScreens30d: number;
  };
  trend: TrendPoint[];
  distributions: Record<string, Entry[]>;
  adoption: Record<
    string,
    { installations: number; adopted: number; total: number }
  >;
  reliability: {
    playback: {
      family: string;
      installations: number;
      observedHours: number;
      healthyShare: number;
      stalledShare: number;
      blackShare: number;
    }[];
    updates: {
      family: string;
      channel: string;
      installations: number;
      succeeded: number;
      failed: number;
      successRate: number | null;
    }[];
    devices: {
      family: string;
      installations: number;
      screens: number;
      safeModeShare: number | null;
    }[];
  };
};

export const COVERAGE_NOTE =
  "Statistics describe participating installations only: installations whose administrators enabled Mosaic and whose servers reported recently. They do not describe every Tilecast installation.";

export function dayString(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

function integer(aggregate: Aggregate, id: string): number {
  return (aggregate.metrics[id] as IntegerAggregate | undefined)?.sum ?? 0;
}

export function buildPublished(input: {
  day: number;
  snapshot: Aggregate;
  reliability: Aggregate;
  history: { day: number; snapshot: Aggregate }[];
  k: number;
  activeWithinDays: number;
  now: Date;
}): PublishedStatistics {
  const { snapshot, reliability, k } = input;
  const published: PublishedStatistics = {
    status: snapshot.installations >= k ? "ok" : "insufficient_data",
    day: dayString(input.day),
    generatedAt: input.now.toISOString(),
    minimumInstallations: k,
    coverage: {
      participatingInstallations:
        snapshot.installations >= k ? snapshot.installations : 0,
      activeWithinDays: input.activeWithinDays,
      reliabilityInstallations:
        reliability.installations >= k ? reliability.installations : 0,
      featureInstallations:
        (snapshot.categories["features"] ?? 0) >= k
          ? (snapshot.categories["features"] ?? 0)
          : 0,
      note: COVERAGE_NOTE,
    },
    trend: input.history
      .filter((point) => point.snapshot.installations >= k)
      .map((point) => ({
        day: dayString(point.day),
        installations: point.snapshot.installations,
        registeredScreens: integer(
          point.snapshot,
          "installation.screens.registered",
        ),
        activeScreens: integer(point.snapshot, "installation.screens.active1d"),
      })),
    distributions: {},
    adoption: {},
    reliability: { playback: [], updates: [], devices: [] },
  };
  if (published.status !== "ok") return published;

  published.overview = {
    installations: snapshot.installations,
    registeredScreens: integer(snapshot, "installation.screens.registered"),
    activeScreens1d: integer(snapshot, "installation.screens.active1d"),
    activeScreens30d: integer(snapshot, "installation.screens.active30d"),
  };

  for (const [id, aggregate] of Object.entries(snapshot.metrics)) {
    const metric = metricsById.get(id);
    if (!metric?.public || metric.retention !== "snapshot") continue;
    switch (aggregate.kind) {
      case "values":
        published.distributions[id] = suppress(valueEntries(aggregate), k);
        break;
      case "counts":
        published.distributions[id] = countEntries(aggregate).filter(
          (entry) => entry.installations >= k,
        );
        break;
      case "integer":
        if (aggregate.adopted >= k) {
          published.adoption[id] = {
            installations: aggregate.installations,
            adopted: aggregate.adopted,
            total: aggregate.sum,
          };
        }
        break;
      case "histogram":
        if (aggregate.installations >= k)
          published.distributions[id] = histogramEntries(
            aggregate,
            metric.bounds ?? [],
          );
        break;
      case "rows":
        published.distributions[id] = rowEntries(aggregate, id).filter(
          (entry) => entry.installations >= k,
        );
        break;
    }
  }

  const playback = reliability.metrics["reliability.playback"] as
    RowsAggregate | undefined;
  if (playback) {
    const byFamily = new Map<
      string,
      {
        installations: number;
        observed: number;
        healthy: number;
        stalled: number;
        black: number;
      }
    >();
    for (const row of Object.values(playback.rows)) {
      const family = row.dimensions[0] ?? "unknown";
      const entry = byFamily.get(family) ?? {
        installations: 0,
        observed: 0,
        healthy: 0,
        stalled: 0,
        black: 0,
      };
      entry.installations = playback.groupInstallations?.[family] ?? 0;
      entry.observed += (row.measures["observed"] as number | undefined) ?? 0;
      entry.healthy += (row.measures["healthy"] as number | undefined) ?? 0;
      entry.stalled += (row.measures["stalled"] as number | undefined) ?? 0;
      entry.black += (row.measures["black"] as number | undefined) ?? 0;
      byFamily.set(family, entry);
    }
    for (const [family, entry] of byFamily) {
      if (entry.installations < k || entry.observed === 0) continue;
      published.reliability.playback.push({
        family,
        installations: entry.installations,
        observedHours: Math.round(entry.observed / 3600),
        healthyShare: entry.healthy / entry.observed,
        stalledShare: entry.stalled / entry.observed,
        blackShare: entry.black / entry.observed,
      });
    }
  }
  const updates = reliability.metrics["reliability.updates"] as
    RowsAggregate | undefined;
  if (updates) {
    const grouped = new Map<
      string,
      {
        family: string;
        channel: string;
        installations: number;
        succeeded: number;
        failed: number;
      }
    >();
    for (const row of Object.values(updates.rows)) {
      const [family = "unknown", , channel = "stable"] = row.dimensions;
      const key = `${family}|${channel}`;
      const entry = grouped.get(key) ?? {
        family,
        channel,
        installations: 0,
        succeeded: 0,
        failed: 0,
      };
      const outcomes =
        (row.measures["outcomes"] as Record<string, number> | undefined) ?? {};
      entry.installations = updates.groupInstallations?.[key] ?? 0;
      entry.succeeded += outcomes["succeeded"] ?? 0;
      entry.failed += outcomes["failed"] ?? 0;
      grouped.set(key, entry);
    }
    for (const entry of grouped.values()) {
      if (entry.installations < k) continue;
      const attempts = entry.succeeded + entry.failed;
      published.reliability.updates.push({
        ...entry,
        successRate: attempts > 0 ? entry.succeeded / attempts : null,
      });
    }
  }
  const devices = reliability.metrics["reliability.devices"] as
    RowsAggregate | undefined;
  if (devices) {
    for (const row of Object.values(devices.rows)) {
      if (row.installations < k) continue;
      const reporting =
        (row.measures["rendererReporting"] as number | undefined) ?? 0;
      published.reliability.devices.push({
        family: row.dimensions[0] ?? "unknown",
        installations: row.installations,
        screens: (row.measures["screens"] as number | undefined) ?? 0,
        safeModeShare:
          reporting > 0
            ? ((row.measures["safeMode"] as number | undefined) ?? 0) /
              reporting
            : null,
      });
    }
  }
  return published;
}

function valueEntries(aggregate: ValueAggregate): Entry[] {
  return Object.entries(aggregate.values).map(([value, installations]) => ({
    value,
    installations,
  }));
}

function countEntries(aggregate: CountsAggregate): Entry[] {
  return Object.entries(aggregate.keys).map(([value, entry]) => ({
    value,
    installations: entry.installations,
    amount: entry.sum,
  }));
}

function histogramEntries(
  aggregate: HistogramAggregate,
  bounds: number[],
): Entry[] {
  return aggregate.buckets.map((amount, index) => ({
    value:
      index < bounds.length
        ? `<=${bounds[index]}`
        : `>${bounds[bounds.length - 1]}`,
    installations: aggregate.installations,
    amount,
  }));
}

function rowEntries(aggregate: RowsAggregate, id: string): Entry[] {
  const metric = metricsById.get(id);
  const firstMeasure = metric?.measures?.find(
    (measure) => measure.type === "integer",
  )?.name;
  return Object.values(aggregate.rows).map((row) => ({
    value: row.dimensions.join(" "),
    installations: row.installations,
    ...(firstMeasure
      ? { amount: (row.measures[firstMeasure] as number | undefined) ?? 0 }
      : {}),
  }));
}

function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Flat CSV of the published distributions and adoption figures. */
export function toCSV(published: PublishedStatistics): string {
  const lines = [
    ["day", "metric", "value", "installations", "amount"].join(","),
  ];
  for (const [metric, entries] of Object.entries(published.distributions)) {
    for (const entry of entries) {
      lines.push(
        [published.day, metric, entry.value, entry.installations, entry.amount]
          .map(csvCell)
          .join(","),
      );
    }
  }
  for (const [metric, entry] of Object.entries(published.adoption)) {
    lines.push(
      [published.day, metric, "adopted", entry.adopted, entry.total]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}

export const registryVersion = registry.schema;
