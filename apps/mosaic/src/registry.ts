// Inbound validation against the Mosaic metric registry. The Server checks
// outgoing reports against a byte-identical copy of this file with the same
// rules (apps/server/internal/mosaic/registry.go). A report with any field
// the registry does not describe, or any value outside its bounds, is refused.
import registryDocument from "../contract/metrics.json";

export type FieldSpec = {
  name: string;
  type: "enum" | "version" | "packageId" | "integer" | "counts" | "histogram";
  vocabulary?: string;
  keys?: string | string[];
  allowOther?: boolean;
  namedVersionPolicy?: number;
  min?: number;
  max?: number;
  bounds?: number[];
};

export type MetricSpec = {
  id: string;
  category: string;
  type:
    | "enum"
    | "version"
    | "boolean"
    | "integer"
    | "counts"
    | "histogram"
    | "rows";
  vocabulary?: string;
  keys?: string | string[];
  min?: number;
  max?: number;
  bounds?: number[];
  maxRows?: number;
  dimensions?: FieldSpec[];
  measures?: FieldSpec[];
  public: boolean;
  retention: "snapshot" | "window";
  introduced: { schema: number; policy: number };
};

type Registry = {
  schema: number;
  policy: number;
  limits: { maxReportBytes: number };
  patterns: Record<string, string>;
  categories: { id: string; required?: boolean; requires?: string }[];
  vocabularies: Record<string, string[]>;
  metrics: MetricSpec[];
};

export const registry = registryDocument as unknown as Registry;
export const OTHER = "other";
export const MAX_REPORT_BYTES = registry.limits.maxReportBytes;
const MAX_WINDOW_MINUTES = 7 * 24 * 60;

const patterns = {
  id: new RegExp(registry.patterns["id"] ?? "^$"),
  version: new RegExp(registry.patterns["version"] ?? "^$"),
  packageId: new RegExp(registry.patterns["packageId"] ?? "^$"),
};

export function idPattern(): RegExp {
  return patterns.id;
}

export function resolveKeys(spec: {
  vocabulary?: string;
  keys?: string | string[];
}): string[] {
  if (spec.vocabulary) return registry.vocabularies[spec.vocabulary] ?? [];
  if (typeof spec.keys === "string")
    return registry.vocabularies[spec.keys] ?? [];
  return spec.keys ?? [];
}

type Tree = { children: Map<string, Tree>; metric?: MetricSpec };

const tree: Tree = { children: new Map() };
export const metricsById = new Map<string, MetricSpec>();
for (const metric of registry.metrics) {
  metricsById.set(metric.id, metric);
  let node = tree;
  for (const part of metric.id.split(".")) {
    let child = node.children.get(part);
    if (!child) {
      child = { children: new Map() };
      node.children.set(part, child);
    }
    node = child;
  }
  node.metric = metric;
}

export class ValidationError extends Error {
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(`${path}: ${reason}`);
  }
}

const ENVELOPE = new Set([
  "schema",
  "policy",
  "installationId",
  "reportId",
  "window",
  "categories",
  "installation",
  "reliability",
  "features",
]);

export type Report = {
  schema: number;
  policy: number;
  installationId: string;
  reportId: string;
  window: { start: string; end: string };
  categories: string[];
  installation?: Record<string, unknown>;
  reliability?: Record<string, unknown>;
  features?: Record<string, unknown>;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function whole(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value)
  );
}

/** Minutes since the epoch for a whole-minute RFC 3339 UTC instant. */
export function parseMinute(value: unknown): number | null {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(value)
  )
    return null;
  const millis = Date.parse(value);
  if (!Number.isFinite(millis)) return null;
  return millis / 60_000;
}

export function validateReport(value: unknown): Report {
  if (!isObject(value))
    throw new ValidationError("report", "must be an object");
  for (const key of Object.keys(value)) {
    if (!ENVELOPE.has(key))
      throw new ValidationError(key, "is not a registered field");
  }
  if (value["schema"] !== registry.schema)
    throw new ValidationError("schema", "is not supported");
  const policy = value["policy"];
  if (!whole(policy) || policy < 1 || policy > registry.policy) {
    throw new ValidationError("policy", "is not a known policy version");
  }
  for (const key of ["installationId", "reportId"]) {
    const id = value[key];
    if (typeof id !== "string" || !patterns.id.test(id)) {
      throw new ValidationError(key, "is not a valid identifier");
    }
  }
  const window = value["window"];
  if (!isObject(window) || Object.keys(window).length !== 2) {
    throw new ValidationError("window", "must have start and end");
  }
  const start = parseMinute(window["start"]);
  const end = parseMinute(window["end"]);
  if (
    start === null ||
    end === null ||
    start > end ||
    end - start > MAX_WINDOW_MINUTES
  ) {
    throw new ValidationError("window", "is out of range");
  }
  const categories = value["categories"];
  if (
    !Array.isArray(categories) ||
    categories.length === 0 ||
    categories.length > registry.categories.length
  ) {
    throw new ValidationError("categories", "must list enabled categories");
  }
  const listed = new Set<string>();
  for (const category of categories) {
    if (
      typeof category !== "string" ||
      listed.has(category) ||
      !tree.children.has(category)
    ) {
      throw new ValidationError(
        "categories",
        "contains an unknown or repeated category",
      );
    }
    listed.add(category);
  }
  for (const category of registry.categories) {
    if (category.required && !listed.has(category.id)) {
      throw new ValidationError("categories", `must include ${category.id}`);
    }
    if (
      category.requires &&
      listed.has(category.id) &&
      !listed.has(category.requires)
    ) {
      throw new ValidationError(
        "categories",
        `${category.id} requires ${category.requires}`,
      );
    }
  }
  for (const [name, child] of tree.children) {
    if (!(name in value)) continue;
    if (!listed.has(name))
      throw new ValidationError(
        name,
        "belongs to a category that is not enabled",
      );
    validateNode(name, child, value[name], policy);
  }
  return value as unknown as Report;
}

function validateNode(
  path: string,
  node: Tree,
  value: unknown,
  policy: number,
): void {
  if (node.metric) {
    if (node.metric.introduced.policy > policy) {
      throw new ValidationError(
        path,
        "was introduced after the accepted policy version",
      );
    }
    validateMetric(path, node.metric, value, policy);
    return;
  }
  if (!isObject(value)) throw new ValidationError(path, "must be an object");
  for (const [key, child] of Object.entries(value)) {
    const next = node.children.get(key);
    if (!next)
      throw new ValidationError(`${path}.${key}`, "is not a registered field");
    validateNode(`${path}.${key}`, next, child, policy);
  }
}

function validateMetric(
  path: string,
  metric: MetricSpec,
  value: unknown,
  policy: number,
): void {
  switch (metric.type) {
    case "enum":
      return validateEnum(path, resolveKeys(metric), value);
    case "version":
      return validateVersion(path, value, false);
    case "boolean":
      if (typeof value !== "boolean")
        throw new ValidationError(path, "must be a boolean");
      return;
    case "integer":
      return validateInteger(path, value, metric.min ?? 0, metric.max ?? 0);
    case "counts":
      return validateCounts(path, resolveKeys(metric), metric.max ?? 0, value);
    case "histogram":
      return validateHistogram(
        path,
        metric.bounds ?? [],
        metric.max ?? 0,
        value,
      );
    case "rows":
      return validateRows(path, metric, value, policy);
  }
}

function validateRows(
  path: string,
  metric: MetricSpec,
  value: unknown,
  policy: number,
): void {
  if (!Array.isArray(value) || value.length > (metric.maxRows ?? 0)) {
    throw new ValidationError(path, "must be a bounded list");
  }
  const fields = new Map<string, FieldSpec>();
  for (const field of [
    ...(metric.dimensions ?? []),
    ...(metric.measures ?? []),
  ])
    fields.set(field.name, field);
  const seen = new Set<string>();
  value.forEach((row: unknown, index) => {
    const rowPath = `${path}[${index}]`;
    if (!isObject(row)) throw new ValidationError(rowPath, "must be an object");
    for (const key of Object.keys(row)) {
      if (!fields.has(key))
        throw new ValidationError(
          `${rowPath}.${key}`,
          "is not a registered field",
        );
    }
    const identity: string[] = [];
    for (const dimension of metric.dimensions ?? []) {
      if (!(dimension.name in row))
        throw new ValidationError(
          `${rowPath}.${dimension.name}`,
          "is required",
        );
      validateField(
        `${rowPath}.${dimension.name}`,
        dimension,
        row[dimension.name],
      );
      if (
        policy < (dimension.namedVersionPolicy ?? 0) &&
        row[dimension.name] !== OTHER
      )
        throw new ValidationError(
          `${rowPath}.${dimension.name}`,
          "named versions require newer policy consent",
        );
      identity.push(row[dimension.name] as string);
    }
    const key = identity.join("\u0000");
    if (seen.has(key)) throw new ValidationError(rowPath, "repeats a row");
    seen.add(key);
    for (const measure of metric.measures ?? []) {
      if (measure.name in row)
        validateField(`${rowPath}.${measure.name}`, measure, row[measure.name]);
    }
  });
}

function validateField(path: string, field: FieldSpec, value: unknown): void {
  switch (field.type) {
    case "enum":
      return validateEnum(path, resolveKeys(field), value);
    case "version":
      return validateVersion(path, value, field.allowOther === true);
    case "packageId":
      if (typeof value !== "string" || !patterns.packageId.test(value)) {
        throw new ValidationError(path, "is not a package identifier");
      }
      return;
    case "integer":
      return validateInteger(path, value, field.min ?? 0, field.max ?? 0);
    case "counts":
      return validateCounts(path, resolveKeys(field), field.max ?? 0, value);
    case "histogram":
      return validateHistogram(path, field.bounds ?? [], field.max ?? 0, value);
  }
}

function validateVersion(
  path: string,
  value: unknown,
  allowOther: boolean,
): void {
  if (
    typeof value !== "string" ||
    !(patterns.version.test(value) || (allowOther && value === OTHER))
  ) {
    throw new ValidationError(path, "is not a release version");
  }
}

function validateEnum(path: string, allowed: string[], value: unknown): void {
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new ValidationError(path, "is not an allowed value");
  }
}

function validateInteger(
  path: string,
  value: unknown,
  min: number,
  max: number,
): void {
  if (!whole(value) || value < min || value > max)
    throw new ValidationError(path, "is out of range");
}

function validateCounts(
  path: string,
  allowed: string[],
  max: number,
  value: unknown,
): void {
  if (!isObject(value) || Object.keys(value).length > allowed.length) {
    throw new ValidationError(path, "must be an object of counts");
  }
  for (const [key, count] of Object.entries(value)) {
    if (!allowed.includes(key))
      throw new ValidationError(`${path}.${key}`, "is not an allowed key");
    if (!whole(count) || count < 0 || count > max)
      throw new ValidationError(`${path}.${key}`, "is out of range");
  }
}

function validateHistogram(
  path: string,
  bounds: number[],
  max: number,
  value: unknown,
): void {
  if (!Array.isArray(value) || value.length !== bounds.length + 1) {
    throw new ValidationError(path, "must have one count per bucket");
  }
  value.forEach((count: unknown, index) => {
    if (!whole(count) || count < 0 || count > max)
      throw new ValidationError(`${path}[${index}]`, "is out of range");
  });
}
