/** Which departures a board shows, and how long until each one leaves. */
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetDataset,
  type WidgetRecord,
  type WidgetResolution,
  type WidgetResources,
} from "@tilecast/widget-sdk";
import {
  boundText,
  fieldRef,
  formatWidgetValue,
  optionalBoolean,
  parseFontId,
} from "@tilecast/widget-kit";

export const TIME_STYLES = ["minutes", "time", "both"] as const;
export type TimeStyle = (typeof TIME_STYLES)[number];

export const CLOCK_FORMATS = ["locale", "12", "24"] as const;
export type ClockFormat = (typeof CLOCK_FORMATS)[number];

export interface DeparturesConfig {
  readonly dataSourceId: string;
  readonly heading: string;
  readonly timeStyle: TimeStyle;
  readonly format: ClockFormat;
  readonly maximumDepartures: number;
  /** Hides departures nobody at this screen can still reach. */
  readonly minimumMinutes: number;
  readonly showPlatform: boolean;
  readonly showAlerts: boolean;
  readonly showClock: boolean;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
  readonly accent: string | null;
}

export interface Departure {
  readonly id: string;
  readonly route: string;
  /** The agency's own route color, or null. */
  readonly color: string | null;
  readonly destination: string;
  readonly stop: string;
  readonly platform: string;
  /** Epoch milliseconds the vehicle is expected to leave. */
  readonly expected: number;
  /** Whole minutes behind the timetable; 0 when on time or unknown. */
  readonly delay: number;
  readonly cancelled: boolean;
}

export interface DeparturesData {
  readonly departures: readonly Departure[];
  readonly alerts: readonly string[];
  /** The one stop every departure leaves from, or "" for several stops. */
  readonly stop: string;
}

const MINUTE = 60_000;

function choice<T extends string>(
  value: unknown,
  options: readonly T[],
  fallback: T,
): T | null {
  if (value === undefined) return fallback;
  return options.includes(value as T) ? (value as T) : null;
}

function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number | null {
  if (value === undefined) return fallback;
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= maximum
    ? value
    : null;
}

export function parseDeparturesConfig(
  value: unknown,
): ConfigResult<DeparturesConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const dataSourceId = fieldRef(raw["dataSourceId"], 200);
  if (dataSourceId === null) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  const timeStyle = choice(raw["timeStyle"], TIME_STYLES, "minutes");
  const format = choice(raw["format"], CLOCK_FORMATS, "locale");
  if (timeStyle === null || format === null) {
    return { ok: false, problem: "timeStyle or format is not supported" };
  }
  const maximumDepartures = boundedInteger(raw["maximumDepartures"], 6, 1, 16);
  const minimumMinutes = boundedInteger(raw["minimumMinutes"], 0, 0, 60);
  if (maximumDepartures === null || minimumMinutes === null) {
    return { ok: false, problem: "a departure limit is out of range" };
  }
  const showPlatform = optionalBoolean(raw["showPlatform"], true);
  const showAlerts = optionalBoolean(raw["showAlerts"], true);
  const showClock = optionalBoolean(raw["showClock"], true);
  if (showPlatform === null || showAlerts === null || showClock === null) {
    return { ok: false, problem: "display toggles must be booleans" };
  }
  return {
    ok: true,
    config: {
      dataSourceId,
      heading: boundText(raw["heading"] ?? "", 120),
      timeStyle,
      format,
      maximumDepartures,
      minimumMinutes,
      showPlatform,
      showAlerts,
      showClock,
      emptyText: boundText(raw["emptyText"] ?? "", 200),
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

/**
 * The names each part of a departure goes by. The first is the Transit
 * source's own field; the others are what a spreadsheet timetable may use.
 * `ui.needs` in the manifest repeats the names that a source has to have.
 */
export const NAMES = {
  route: ["route", "line", "service"],
  color: ["routecolor", "color", "colour"],
  destination: ["headsign", "destination", "to", "title"],
  stop: ["stopname", "stop", "station"],
  platform: ["platform", "track", "gate", "bay"],
  expected: ["predictedtime", "expected", "expectedtime"],
  scheduled: ["scheduledtime", "scheduled", "departure", "departs", "time"],
  status: ["status"],
} as const;

type Part = keyof typeof NAMES;

function fieldKeys(dataset: WidgetDataset): Partial<Record<Part, string>> {
  const known = new Map<string, string>();
  for (const { key } of dataset.fields ?? []) {
    const name = key.toLowerCase().replace(/[^a-z]/gu, "");
    if (!known.has(name)) known.set(name, key);
  }
  const keys: Partial<Record<Part, string>> = {};
  for (const part of Object.keys(NAMES) as Part[]) {
    const match = NAMES[part].find((name) => known.has(name));
    if (match) keys[part] = known.get(match)!;
  }
  return keys;
}

function readDeparture(
  record: WidgetRecord,
  dataset: WidgetDataset,
  keys: Partial<Record<Part, string>>,
): Departure | null {
  const text = (part: Part, maximum: number) => {
    const key = keys[part];
    if (key === undefined) return "";
    const field = dataset.fields?.find((entry) => entry.key === key);
    return formatWidgetValue(record.values[key], field, {
      locale: "en",
      maximum,
    }).trim();
  };
  const time = (part: Part) => {
    const value = record.values[keys[part] ?? ""]?.datetime;
    return typeof value === "string" ? Date.parse(value) : Number.NaN;
  };
  const scheduled = time("scheduled");
  const predicted = time("expected");
  const expected = Number.isNaN(predicted) ? scheduled : predicted;
  const route = text("route", 24);
  const destination = text("destination", 120);
  if (Number.isNaN(expected) || (route === "" && destination === "")) {
    return null;
  }
  return {
    id: record.id,
    route,
    color: parseHexColor(text("color", 9)),
    destination,
    stop: text("stop", 80),
    platform: text("platform", 12),
    expected,
    delay: Number.isNaN(scheduled)
      ? 0
      : Math.max(0, Math.round((expected - scheduled) / MINUTE)),
    cancelled: /^cancel/iu.test(text("status", 24)),
  };
}

export function resolveDeparturesData(
  config: DeparturesConfig,
  resources: WidgetResources,
): WidgetResolution<DeparturesData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset =
    document.datasets.find(
      ({ id, kind }) => id === "departures" && kind === "records",
    ) ?? firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  // An expired feed must not read as "nothing leaves today".
  if (dataset.cache?.unavailable) return empty("source_unavailable");
  const keys = fieldKeys(dataset);
  if (
    (keys.route === undefined && keys.destination === undefined) ||
    (keys.expected === undefined && keys.scheduled === undefined)
  ) {
    return failure("incompatible_source");
  }
  const departures = (dataset.records ?? [])
    .map((record) => readDeparture(record, dataset, keys))
    .filter((departure) => departure !== null)
    .sort((a, b) => a.expected - b.expected);
  const alerts = document.datasets.find(({ id }) => id === "alerts");
  const stops = new Set(departures.map(({ stop }) => stop));
  return ready({
    departures,
    alerts: (alerts?.records ?? [])
      .map(({ values }) => boundText(values["headline"]?.text ?? "", 200))
      .filter((headline) => headline.trim() !== ""),
    stop: stops.size === 1 ? [...stops][0]! : "",
  });
}

/** Whole minutes left, rounded down so nobody arrives too late. */
export function minutesUntil(expected: number, nowMs: number): number {
  return Math.max(0, Math.floor((expected - nowMs) / MINUTE));
}

/** What the board shows now, in the order the vehicles leave. */
export function departuresAt(
  data: DeparturesData,
  config: Pick<DeparturesConfig, "maximumDepartures" | "minimumMinutes">,
  nowMs: number,
): readonly Departure[] {
  return data.departures
    .filter(
      ({ expected }) => expected >= nowMs + config.minimumMinutes * MINUTE,
    )
    .slice(0, config.maximumDepartures);
}

/** The next moment any minute count or the list itself changes. */
export function nextChange(
  data: DeparturesData,
  config: Pick<DeparturesConfig, "maximumDepartures" | "minimumMinutes">,
  nowMs: number,
): number | null {
  let next: number | null = null;
  for (const { expected } of departuresAt(data, config, nowMs)) {
    // Each count drops one millisecond after a whole minute remains.
    const change = expected - minutesUntil(expected, nowMs) * MINUTE + 1;
    if (change > nowMs && (next === null || change < next)) next = change;
  }
  return next;
}
