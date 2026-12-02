// Registry-driven aggregation. Every metric type has one merge rule:
// categorical values count installations; integers and counts are summed and
// track how many installations contributed; histograms merge bucket by
// bucket. Nothing averages a percentile or an average.
import {
  metricsById,
  registry,
  type FieldSpec,
  type MetricSpec,
} from "./registry";

export type ValueAggregate = { kind: "values"; values: Record<string, number> };
export type IntegerAggregate = {
  kind: "integer";
  sum: number;
  installations: number;
  adopted: number;
};
export type CountsAggregate = {
  kind: "counts";
  keys: Record<string, { sum: number; installations: number }>;
  installations: number;
};
export type HistogramAggregate = {
  kind: "histogram";
  buckets: number[];
  installations: number;
};
export type RowMeasures = Record<
  string,
  number | number[] | Record<string, number>
>;
export type RowsAggregate = {
  kind: "rows";
  groupInstallations?: Record<string, number>;
  rows: Record<
    string,
    { dimensions: string[]; installations: number; measures: RowMeasures }
  >;
};
export type MetricAggregate =
  | ValueAggregate
  | IntegerAggregate
  | CountsAggregate
  | HistogramAggregate
  | RowsAggregate;

export type Aggregate = {
  installations: number;
  categories: Record<string, number>;
  partialWindows: number;
  metrics: Record<string, MetricAggregate>;
};

export function emptyAggregate(): Aggregate {
  return { installations: 0, categories: {}, partialWindows: 0, metrics: {} };
}

function at(section: unknown, path: string[]): unknown {
  let current = section;
  for (const part of path) {
    if (
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current)
    )
      return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/**
 * Adds one installation's section (a snapshot, or a reliability window) to
 * an aggregate. Absent metrics are skipped: missing never counts as zero.
 */
export function contribute(
  aggregate: Aggregate,
  category: string,
  section: unknown,
  categories: string[],
  countInstallation = true,
): void {
  if (countInstallation) {
    aggregate.installations += 1;
    for (const name of categories)
      aggregate.categories[name] = (aggregate.categories[name] ?? 0) + 1;
  }
  for (const metric of registry.metrics) {
    if (metric.category !== category) continue;
    const value = at(section, metric.id.split(".").slice(1));
    if (value === undefined) continue;
    if (metric.id === "reliability.coverage.partial" && value === true)
      aggregate.partialWindows += 1;
    addMetric(aggregate, metric, value);
  }
}

function addMetric(
  aggregate: Aggregate,
  metric: MetricSpec,
  value: unknown,
): void {
  const existing = aggregate.metrics[metric.id];
  switch (metric.type) {
    case "enum":
    case "version":
    case "boolean": {
      const target = (existing as ValueAggregate | undefined) ?? {
        kind: "values",
        values: {},
      };
      const key = String(value);
      target.values[key] = (target.values[key] ?? 0) + 1;
      aggregate.metrics[metric.id] = target;
      return;
    }
    case "integer": {
      const target = (existing as IntegerAggregate | undefined) ?? {
        kind: "integer",
        sum: 0,
        installations: 0,
        adopted: 0,
      };
      const number = value as number;
      target.sum += number;
      target.installations += 1;
      if (number > 0) target.adopted += 1;
      aggregate.metrics[metric.id] = target;
      return;
    }
    case "counts": {
      const target = (existing as CountsAggregate | undefined) ?? {
        kind: "counts",
        keys: {},
        installations: 0,
      };
      target.installations += 1;
      for (const [key, raw] of Object.entries(
        value as Record<string, number>,
      )) {
        const entry = (target.keys[key] ??= { sum: 0, installations: 0 });
        entry.sum += raw;
        if (raw > 0) entry.installations += 1;
      }
      aggregate.metrics[metric.id] = target;
      return;
    }
    case "histogram": {
      const target = (existing as HistogramAggregate | undefined) ?? {
        kind: "histogram",
        buckets: new Array<number>((metric.bounds ?? []).length + 1).fill(0),
        installations: 0,
      };
      (value as number[]).forEach((count, index) => {
        target.buckets[index] = (target.buckets[index] ?? 0) + count;
      });
      target.installations += 1;
      aggregate.metrics[metric.id] = target;
      return;
    }
    case "rows": {
      const target = (existing as RowsAggregate | undefined) ?? {
        kind: "rows",
        rows: {},
      };
      for (const row of value as Record<string, unknown>[]) {
        const dimensions = (metric.dimensions ?? []).map((dimension) =>
          String(row[dimension.name]),
        );
        const key = dimensions.join("|");
        const entry = (target.rows[key] ??= {
          dimensions,
          installations: 0,
          measures: {},
        });
        entry.installations += 1;
        for (const measure of metric.measures ?? []) {
          if (measure.name in row)
            mergeMeasure(entry.measures, measure, row[measure.name]);
        }
      }
      aggregate.metrics[metric.id] = target;
      return;
    }
  }
}

function mergeMeasure(
  measures: RowMeasures,
  field: FieldSpec,
  value: unknown,
): void {
  switch (field.type) {
    case "integer":
      measures[field.name] =
        ((measures[field.name] as number | undefined) ?? 0) + (value as number);
      return;
    case "histogram": {
      const current =
        (measures[field.name] as number[] | undefined) ??
        new Array<number>((field.bounds ?? []).length + 1).fill(0);
      (value as number[]).forEach((count, index) => {
        current[index] = (current[index] ?? 0) + count;
      });
      measures[field.name] = current;
      return;
    }
    case "counts": {
      const current =
        (measures[field.name] as Record<string, number> | undefined) ?? {};
      for (const [key, count] of Object.entries(
        value as Record<string, number>,
      ))
        current[key] = (current[key] ?? 0) + count;
      measures[field.name] = current;
      return;
    }
    default:
      return;
  }
}

/**
 * Merge all windows from one installation for one aggregation day, counting
 * that installation at most once per metric row and public reliability group.
 * The intermediate identifier never enters the aggregate.
 */
export function contributeReliabilityInstallation(
  aggregate: Aggregate,
  sections: unknown[],
): void {
  const one = emptyAggregate();
  for (const section of sections)
    contribute(one, "reliability", section, ["reliability"]);
  one.installations = 1;
  one.categories["reliability"] = 1;
  for (const [id, metric] of Object.entries(one.metrics)) {
    switch (metric.kind) {
      case "values":
        for (const key of Object.keys(metric.values)) metric.values[key] = 1;
        break;
      case "integer":
        metric.installations = 1;
        metric.adopted = metric.sum > 0 ? 1 : 0;
        break;
      case "histogram":
        metric.installations = 1;
        break;
      case "counts":
        metric.installations = 1;
        for (const entry of Object.values(metric.keys))
          entry.installations = entry.sum > 0 ? 1 : 0;
        break;
      case "rows":
        metric.groupInstallations = {};
        for (const row of Object.values(metric.rows)) {
          row.installations = 1;
          const group =
            id === "reliability.updates"
              ? `${row.dimensions[0]}|${row.dimensions[2]}`
              : (row.dimensions[0] ?? "unknown");
          metric.groupInstallations[group] = 1;
        }
        break;
    }
  }
  mergeAggregates(aggregate, one);
}

/** Merges two aggregates, as for a date range of reliability windows. */
export function mergeAggregates(into: Aggregate, from: Aggregate): Aggregate {
  into.installations += from.installations;
  into.partialWindows += from.partialWindows;
  for (const [name, count] of Object.entries(from.categories))
    into.categories[name] = (into.categories[name] ?? 0) + count;
  for (const [id, source] of Object.entries(from.metrics)) {
    const metric = metricsById.get(id);
    const target = into.metrics[id];
    if (!metric) continue;
    if (!target) {
      into.metrics[id] = structuredClone(source);
      continue;
    }
    if (source.kind === "values" && target.kind === "values") {
      for (const [key, count] of Object.entries(source.values))
        target.values[key] = (target.values[key] ?? 0) + count;
    } else if (source.kind === "integer" && target.kind === "integer") {
      target.sum += source.sum;
      target.installations += source.installations;
      target.adopted += source.adopted;
    } else if (source.kind === "counts" && target.kind === "counts") {
      target.installations += source.installations;
      for (const [key, entry] of Object.entries(source.keys)) {
        const current = (target.keys[key] ??= { sum: 0, installations: 0 });
        current.sum += entry.sum;
        current.installations += entry.installations;
      }
    } else if (source.kind === "histogram" && target.kind === "histogram") {
      target.installations += source.installations;
      source.buckets.forEach((count, index) => {
        target.buckets[index] = (target.buckets[index] ?? 0) + count;
      });
    } else if (source.kind === "rows" && target.kind === "rows") {
      if (source.groupInstallations) {
        const groups = (target.groupInstallations ??= {});
        for (const [key, count] of Object.entries(source.groupInstallations))
          groups[key] = (groups[key] ?? 0) + count;
      }
      for (const [key, row] of Object.entries(source.rows)) {
        const current = target.rows[key];
        if (!current) {
          target.rows[key] = structuredClone(row);
          continue;
        }
        current.installations += row.installations;
        for (const measure of metric.measures ?? []) {
          if (measure.name in row.measures)
            mergeMeasure(current.measures, measure, row.measures[measure.name]);
        }
      }
    }
  }
  return into;
}

// ---------------------------------------------------------------------------
// Suppression

export type Entry = { value: string; installations: number; amount?: number };

/**
 * Publishes only values reported by at least `k` installations. Rarer values
 * are merged into "other". When that would leave exactly one rare value in
 * "other", the smallest published value joins it too (complementary
 * suppression), so a rare value cannot be recovered from the total.
 */
export function suppress(entries: Entry[], k: number): Entry[] {
  const sorted = [...entries].sort(
    (a, b) =>
      b.installations - a.installations || a.value.localeCompare(b.value),
  );
  const kept = sorted.filter(
    (entry) => entry.installations >= k && entry.value !== "other",
  );
  const hidden = sorted.filter(
    (entry) => entry.installations < k || entry.value === "other",
  );
  const rareCategories = hidden.filter(
    (entry) => entry.value !== "other",
  ).length;
  if (
    rareCategories === 1 &&
    kept.length > 0 &&
    !hidden.some((entry) => entry.value === "other")
  ) {
    const smallest = kept.pop();
    if (smallest) hidden.push(smallest);
  }
  if (hidden.length === 0) return kept;
  const other: Entry = { value: "other", installations: 0 };
  let amount: number | undefined;
  for (const entry of hidden) {
    other.installations += entry.installations;
    if (entry.amount !== undefined) amount = (amount ?? 0) + entry.amount;
  }
  if (amount !== undefined) other.amount = amount;
  // A single installation's private value must never be published alone.
  if (
    hidden.length === 1 &&
    hidden[0]?.value !== "other" &&
    other.installations < k
  )
    return kept;
  return [...kept, other];
}
