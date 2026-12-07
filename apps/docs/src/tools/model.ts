// Shared shape of the signage calculators on /tools/.
//
// Each calculator is a Tool: groups of input fields and a pure calculate()
// that returns formatted results. This file and the tool files have no DOM
// and no Astro imports, so `node --test` runs them directly (tools.test.ts).
// render.ts turns a Result into HTML for both the build and the browser.

export type Values = Record<string, number | string>;

interface FieldBase {
  id: string;
  label: string;
  help?: string;
  /** Show the field only when this returns true for the current values. */
  when?: (values: Values) => boolean;
}

export interface NumberField extends FieldBase {
  kind: "number";
  /** Short unit shown after the input, such as "W" or "Mbit/s". */
  unit?: string;
  default: number;
  min: number;
  max: number;
  step: number;
  integer?: boolean;
}

export interface ChoiceOption {
  value: string;
  label: string;
}

export interface ChoiceField extends FieldBase {
  kind: "choice";
  default: string;
  options: ChoiceOption[];
  /** Radio buttons suit two or three short options; a list suits more. */
  display?: "radio" | "select";
}

export type Field = NumberField | ChoiceField;

export interface FieldGroup {
  title: string;
  fields: Field[];
}

export interface Metric {
  label: string;
  value: string;
  detail?: string;
}

export interface Table {
  caption: string;
  columns: string[];
  rows: string[][];
  /** A total row, rendered in the table footer. */
  total?: string[];
}

export interface Section {
  title: string;
  metrics?: Metric[];
  table?: Table;
}

export interface Note {
  tone: "info" | "warning";
  text: string;
}

export interface PanelsFigure {
  kind: "panels";
  columns: number;
  rows: number;
  /** Panel and gap sizes in the same physical unit. */
  panelWidth: number;
  panelHeight: number;
  gap: number;
  widthLabel: string;
  heightLabel: string;
  description: string;
}

export interface TextFigure {
  kind: "text";
  /** Screen proportions. */
  width: number;
  height: number;
  /** Font size as a fraction of the screen height. */
  samples: { label: string; size: number }[];
  description: string;
}

export type Figure = PanelsFigure | TextFigure;

export interface Result {
  headline: Metric[];
  sections: Section[];
  notes: Note[];
  figure?: Figure;
}

export interface Tool {
  id: string;
  /** Name used in the copied summary. */
  title: string;
  groups: FieldGroup[];
  calculate: (values: Values) => Result;
}

export const fieldsOf = (tool: Tool) =>
  tool.groups.flatMap((group) => group.fields);

export const num = (values: Values, id: string) => {
  const value = values[id];
  if (typeof value !== "number") throw new Error(`${id} is not a number`);
  return value;
};

export const str = (values: Values, id: string) => {
  const value = values[id];
  if (typeof value !== "string") throw new Error(`${id} is not a choice`);
  return value;
};

export const defaults = (tool: Tool): Values =>
  Object.fromEntries(fieldsOf(tool).map((field) => [field.id, field.default]));

export const visible = (field: Field, values: Values) =>
  !field.when || field.when(values);

function numberError(field: NumberField) {
  const kind = field.integer ? "a whole number" : "a number";
  return `Enter ${kind} from ${formatNumber(field.min, 2)} to ${formatNumber(field.max, 2)}.`;
}

function parseNumber(field: NumberField, raw: string | undefined) {
  const text = (raw ?? "").trim();
  if (!text) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value)) return undefined;
  if (value < field.min || value > field.max) return undefined;
  if (field.integer && !Number.isInteger(value)) return undefined;
  return value;
}

/**
 * Validate raw input strings. Choices are read first because they decide
 * which number fields are shown. A hidden field keeps its default and never
 * reports an error.
 */
export function readValues(
  tool: Tool,
  raw: Record<string, string | undefined>,
): { values: Values; errors: Record<string, string> } {
  const values = defaults(tool);
  const errors: Record<string, string> = {};
  for (const field of fieldsOf(tool)) {
    if (field.kind !== "choice") continue;
    const value = raw[field.id];
    if (field.options.some((option) => option.value === value)) {
      values[field.id] = value!;
    }
  }
  for (const field of fieldsOf(tool)) {
    if (field.kind !== "number" || !visible(field, values)) continue;
    const value = parseNumber(field, raw[field.id]);
    if (value === undefined) errors[field.id] = numberError(field);
    else values[field.id] = value;
  }
  return { values, errors };
}

/** URL fragment for the values that differ from the defaults. */
export function encodeValues(tool: Tool, values: Values) {
  const params = new URLSearchParams();
  for (const field of fieldsOf(tool)) {
    if (!visible(field, values)) continue;
    const value = values[field.id];
    if (value !== undefined && value !== field.default) {
      params.set(field.id, String(value));
    }
  }
  return params.toString();
}

/** Only field assignments belong to a calculation; heading anchors do not. */
export function isCalculationFragment(tool: Tool, fragment: string) {
  const params = new URLSearchParams(fragment.replace(/^#/, ""));
  return fieldsOf(tool).some(
    (field) => params.has(field.id) && fragment.includes("="),
  );
}

/** Values from a URL fragment. Anything unknown or invalid is dropped. */
export function decodeValues(tool: Tool, fragment: string): Values {
  const params = new URLSearchParams(fragment.replace(/^#/, ""));
  const raw: Record<string, string> = {};
  for (const field of fieldsOf(tool)) {
    raw[field.id] = params.get(field.id) ?? String(field.default);
  }
  const { values, errors } = readValues(tool, raw);
  for (const id of Object.keys(errors)) {
    const field = fieldsOf(tool).find((item) => item.id === id)!;
    values[id] = field.default;
  }
  return values;
}

/** A plain-text copy of the inputs and results for an email or a budget. */
export function buildSummary(tool: Tool, values: Values, url: string) {
  const result = tool.calculate(values);
  const lines = [`Tilecast ${tool.title}`, "", "Inputs"];
  for (const group of tool.groups) {
    for (const field of group.fields) {
      if (!visible(field, values)) continue;
      const value = values[field.id];
      const shown =
        field.kind === "choice"
          ? field.options.find((option) => option.value === value)?.label
          : `${String(value)}${field.unit ? ` ${field.unit}` : ""}`;
      lines.push(`- ${field.label}: ${shown}`);
    }
  }
  lines.push("", "Results");
  for (const metric of result.headline) {
    lines.push(`- ${metric.label}: ${metric.value}`);
  }
  for (const section of result.sections) {
    lines.push("", section.title);
    for (const metric of section.metrics ?? []) {
      lines.push(`- ${metric.label}: ${metric.value}`);
    }
    if (section.table) {
      const { columns, rows, total } = section.table;
      for (const row of total ? [...rows, total] : rows) {
        lines.push(
          `- ${row[0]}: ${row
            .slice(1)
            .map((cell, index) => `${columns[index + 1]} ${cell}`)
            .join(", ")}`,
        );
      }
    }
  }
  for (const note of result.notes) lines.push("", note.text);
  lines.push("", `Recalculate: ${url}`);
  return lines.join("\n");
}

// Formatting. The site is in English, so numbers use English separators.

export function formatNumber(value: number, maximumFractionDigits = 0) {
  return new Intl.NumberFormat("en", { maximumFractionDigits }).format(value);
}

/** One decimal below 10, whole numbers above. */
export const formatAuto = (value: number) =>
  formatNumber(value, Math.abs(value) < 10 ? 1 : 0);

/** Money without a symbol: readers enter their own currency. */
export const formatMoney = (value: number) =>
  new Intl.NumberFormat("en", {
    minimumFractionDigits: Math.abs(value) < 100 && value % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: Math.abs(value) < 100 ? 2 : 0,
  }).format(value);

/** Megabytes in decimal units: 1 GB = 1000 MB. */
export function formatData(megabytes: number) {
  if (megabytes >= 1_000_000) return `${formatAuto(megabytes / 1_000_000)} TB`;
  if (megabytes >= 1000) return `${formatAuto(megabytes / 1000)} GB`;
  if (megabytes >= 1) return `${formatAuto(megabytes)} MB`;
  if (megabytes <= 0) return "0 MB";
  return `${formatAuto(megabytes * 1000)} KB`;
}

export function formatRate(megabitsPerSecond: number) {
  if (megabitsPerSecond >= 1000) {
    return `${formatAuto(megabitsPerSecond / 1000)} Gbit/s`;
  }
  return `${formatAuto(megabitsPerSecond)} Mbit/s`;
}

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

export function formatDuration(seconds: number) {
  if (seconds <= 0) return "No transfer";
  if (seconds < 60) return "Under 1 minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return plural(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) {
    return rest
      ? `${plural(hours, "hour")} ${plural(rest, "minute")}`
      : plural(hours, "hour");
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours
    ? `${plural(days, "day")} ${plural(restHours, "hour")}`
    : plural(days, "day");
}

const MM_PER_INCH = 25.4;

/** A length in metric and imperial units, scaled to its size. */
export function formatLength(mm: number) {
  const inches = mm / MM_PER_INCH;
  let metric: string;
  if (mm < 100) metric = `${formatNumber(mm, mm < 10 ? 1 : 0)} mm`;
  else if (mm < 2000) metric = `${formatNumber(mm / 10, 1)} cm`;
  else metric = `${formatNumber(mm / 1000, 2)} m`;
  let imperial: string;
  if (inches < 72) imperial = `${formatNumber(inches, 1)} in`;
  else {
    const feet = Math.floor(inches / 12);
    const rest = Math.round(inches - feet * 12);
    imperial =
      rest === 12
        ? `${feet + 1} ft`
        : rest
          ? `${feet} ft ${rest} in`
          : `${feet} ft`;
  }
  return `${metric} (${imperial})`;
}

/** Width × height in metric and imperial units, sharing one unit each. */
export function formatSize(widthMm: number, heightMm: number) {
  const larger = Math.max(widthMm, heightMm);
  const metric =
    larger < 100
      ? `${formatNumber(widthMm, 1)} × ${formatNumber(heightMm, 1)} mm`
      : larger < 2000
        ? `${formatNumber(widthMm / 10, 1)} × ${formatNumber(heightMm / 10, 1)} cm`
        : `${formatNumber(widthMm / 1000, 2)} × ${formatNumber(heightMm / 1000, 2)} m`;
  return `${metric} (${formatNumber(widthMm / MM_PER_INCH, 1)} × ${formatNumber(heightMm / MM_PER_INCH, 1)} in)`;
}

export function formatArea(squareMm: number) {
  const squareMetres = squareMm / 1_000_000;
  const squareFeet = squareMm / (304.8 * 304.8);
  return `${formatNumber(squareMetres, 2)} m² (${formatNumber(squareFeet, 1)} ft²)`;
}

export const formatPixels = (width: number, height: number) =>
  `${formatNumber(width)} × ${formatNumber(height)} px`;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

const COMMON_RATIOS: [number, number][] = [
  [1, 1],
  [5, 4],
  [4, 3],
  [3, 2],
  [16, 10],
  [16, 9],
  [21, 9],
  [32, 9],
  [4, 5],
  [3, 4],
  [2, 3],
  [10, 16],
  [9, 16],
  [9, 21],
  [9, 32],
];

/** "16:9", "about 16:9" for 1366 × 768, or "2.37:1" when nothing is close. */
export function aspectLabel(width: number, height: number) {
  const divisor = gcd(Math.round(width), Math.round(height)) || 1;
  const w = Math.round(width) / divisor;
  const h = Math.round(height) / divisor;
  if (w <= 32 && h <= 32) return `${w}:${h}`;
  const ratio = width / height;
  const near = COMMON_RATIOS.find(
    ([a, b]) => Math.abs(a / b - ratio) / (a / b) < 0.02,
  );
  if (near) return `about ${near[0]}:${near[1]}`;
  return ratio >= 1
    ? `${formatNumber(ratio, 2)}:1`
    : `1:${formatNumber(1 / ratio, 2)}`;
}

// Screen geometry shared by the screen, video wall, and font size tools.

export const RESOLUTIONS: (ChoiceOption & { width: number; height: number })[] =
  [
    { value: "1366x768", label: "1366 × 768 (HD)", width: 1366, height: 768 },
    {
      value: "1920x1080",
      label: "1920 × 1080 (Full HD)",
      width: 1920,
      height: 1080,
    },
    {
      value: "2560x1440",
      label: "2560 × 1440 (QHD)",
      width: 2560,
      height: 1440,
    },
    {
      value: "3840x2160",
      label: "3840 × 2160 (4K UHD)",
      width: 3840,
      height: 2160,
    },
    {
      value: "7680x4320",
      label: "7680 × 4320 (8K UHD)",
      width: 7680,
      height: 4320,
    },
    {
      value: "1920x1200",
      label: "1920 × 1200 (16:10)",
      width: 1920,
      height: 1200,
    },
    { value: "1024x768", label: "1024 × 768 (4:3)", width: 1024, height: 768 },
    {
      value: "3840x1080",
      label: "3840 × 1080 (32:9 stretched)",
      width: 3840,
      height: 1080,
    },
    { value: "custom", label: "Other resolution", width: 0, height: 0 },
  ];

/** Diagonal, resolution and orientation fields, read by screenGeometry(). */
export function screenFields(options: {
  diagonalLabel: string;
  diagonalDefault: number;
  orientationLabel?: string;
}): Field[] {
  const custom = (values: Values) => values.resolution === "custom";
  return [
    {
      kind: "number",
      id: "diagonal",
      label: options.diagonalLabel,
      help: "The advertised size, measured corner to corner.",
      unit: "in",
      default: options.diagonalDefault,
      min: 5,
      max: 400,
      step: 0.1,
    },
    {
      kind: "choice",
      id: "resolution",
      label: "Resolution",
      default: "1920x1080",
      options: RESOLUTIONS.map(({ value, label }) => ({ value, label })),
      display: "select",
    },
    {
      kind: "number",
      id: "pixelsWide",
      label: "Pixels across",
      help: "The longer side.",
      unit: "px",
      default: 1920,
      min: 16,
      max: 16384,
      step: 1,
      integer: true,
      when: custom,
    },
    {
      kind: "number",
      id: "pixelsHigh",
      label: "Pixels down",
      help: "The shorter side.",
      unit: "px",
      default: 1080,
      min: 16,
      max: 16384,
      step: 1,
      integer: true,
      when: custom,
    },
    {
      kind: "choice",
      id: "orientation",
      label: options.orientationLabel ?? "Orientation",
      default: "landscape",
      options: [
        { value: "landscape", label: "Landscape" },
        { value: "portrait", label: "Portrait" },
      ],
      display: "radio",
    },
  ];
}

export interface Screen {
  /** Pixels as mounted, after rotation. */
  pixelsWide: number;
  pixelsHigh: number;
  /** Active picture size in millimeters, as mounted. */
  widthMm: number;
  heightMm: number;
  diagonalIn: number;
  pixelsPerInch: number;
  pixelPitchMm: number;
}

/** Picture size of a screen, assuming square pixels. */
export function screenGeometry(values: Values): Screen {
  const preset = RESOLUTIONS.find((item) => item.value === values.resolution);
  let long = preset?.width || num(values, "pixelsWide");
  let short = preset?.height || num(values, "pixelsHigh");
  if (short > long) [long, short] = [short, long];
  const portrait = values.orientation === "portrait";
  const pixelsWide = portrait ? short : long;
  const pixelsHigh = portrait ? long : short;
  const diagonalIn = num(values, "diagonal");
  const diagonalPx = Math.hypot(pixelsWide, pixelsHigh);
  const pixelsPerInch = diagonalPx / diagonalIn;
  const pixelPitchMm = MM_PER_INCH / pixelsPerInch;
  return {
    pixelsWide,
    pixelsHigh,
    widthMm: pixelsWide * pixelPitchMm,
    heightMm: pixelsHigh * pixelPitchMm,
    diagonalIn,
    pixelsPerInch,
    pixelPitchMm,
  };
}

/**
 * The distance at which one pixel spans one arcminute, the detail that
 * 20/20 vision resolves. Closer than this, a viewer can see pixel edges.
 */
export const pixelBlendDistanceMm = (pitchMm: number) =>
  pitchMm / Math.tan(Math.PI / (180 * 60));
