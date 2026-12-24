/**
 * Chart V2: up to four numeric series as bars, lines, or areas in
 * deterministic SVG.
 *
 * The author picks a records or time-series source, up to four numeric
 * series, and a style. Records read x labels from a category or time
 * field; time-series datasets use their prepared point timestamps and
 * values. Missing values leave gaps; a saved legacy donut renders as
 * bars. Geometry lives in chart-model.ts; this module parses, resolves,
 * labels, and draws.
 *
 * The drawing uses the pixels of the Widget's own box, so its type and
 * lines keep their size in every shape. Bars and areas start at zero. Each
 * bar has its value when there is room; otherwise a scale has them. Strips
 * and small zones drop the title or the legend first.
 */
import { css, html, nothing, svg, type TemplateResult } from "lit";
import {
  empty,
  failure,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetDataDocument,
  type WidgetField,
  type WidgetResources,
  type WidgetResolution,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  authorColors,
  boardArea,
  boundText,
  fieldRef,
  fieldsByKey,
  formatTime,
  formatWidgetValue,
  GeometryController,
  localDayKey,
  optionalBoolean,
  optionalFinite,
  pickDataset,
  TilecastWidgetElement,
  emptyState,
  toFiniteNumber,
  cssProps,
  type HourCycle,
  type WidgetSize,
} from "@tilecast/widget-kit";
import {
  barRects,
  baselineY,
  CHART_HEIGHT,
  CHART_WIDTH,
  chartDomain,
  DEFAULT_FRAME,
  formatTick,
  niceTicks,
  scaleX,
  scaleY,
  seriesPaths,
  type ChartDomain,
  type PlotFrame,
} from "./chart-model.ts";

export const CHART_STYLES = ["bar", "line", "area"] as const;
export type ChartStyle = (typeof CHART_STYLES)[number];

const LEGACY_STYLE: Record<string, ChartStyle> = {
  bar: "bar",
  line: "line",
  area: "line",
  donut: "bar",
};

export const MAX_SERIES = 4;

/** The built-in palette. Series colors override per series. */
export const DEFAULT_PALETTE = [
  "#4f9dff",
  "#3fa66a",
  "#f5b83d",
  "#e05d5d",
  "#9a7bff",
  "#38bdd0",
];

export interface ChartSeriesConfig {
  readonly field: string;
  readonly label: string;
  readonly color: string | null;
}

export interface ChartConfig {
  readonly dataSourceId: string;
  readonly dataset: string;
  readonly series: readonly ChartSeriesConfig[];
  readonly categoryField: string;
  readonly timeField: string;
  readonly style: ChartStyle;
  readonly showLegend: boolean;
  readonly showAxes: boolean;
  readonly minimum: number | null;
  readonly maximum: number | null;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
}

export interface ChartSeriesData {
  readonly label: string;
  /** The label is a name, not the key of the field. */
  readonly named: boolean;
  readonly color: string;
  /** One entry per point; null leaves a gap. */
  readonly points: readonly (number | null)[];
}

export interface ChartData {
  readonly style: ChartStyle;
  /** Raw x labels: record values, ISO timestamps, or null for numbered points. */
  readonly rawLabels: readonly (WidgetValue | string | null)[];
  readonly rawLabelField: WidgetField | undefined;
  readonly series: readonly ChartSeriesData[];
  readonly domain: ChartDomain;
  readonly showLegend: boolean;
  readonly showAxes: boolean;
}

const MAX_FIELD_LENGTH = 120;
const MAX_LABEL_LENGTH = 80;

/** A valid new style wins; otherwise the legacy chart type maps over. */
export function resolveChartStyle(
  style: unknown,
  chartType: unknown,
): ChartStyle {
  if (
    typeof style === "string" &&
    (CHART_STYLES as readonly string[]).includes(style)
  ) {
    return style as ChartStyle;
  }
  if (typeof chartType === "string" && chartType in LEGACY_STYLE) {
    return LEGACY_STYLE[chartType]!;
  }
  return "line";
}

function parseSeries(value: unknown): ChartSeriesConfig[] | null {
  if (!Array.isArray(value) || value.length > MAX_SERIES) return null;
  const series: ChartSeriesConfig[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const raw = item as Record<string, unknown>;
    const field = fieldRef(raw["field"]);
    // An empty field plots nothing from records but reads the unnamed
    // value of single-value time-series points.
    if (field === null) return null;
    const color = parseHexColor(raw["color"] ?? "");
    series.push({
      field,
      label: boundText(raw["label"] ?? "", MAX_LABEL_LENGTH),
      color,
    });
  }
  return series;
}

export function parseChartConfig(value: unknown): ConfigResult<ChartConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = fieldRef(raw["dataSourceId"]);
  if (source === null || source.length > 200) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  const dataset = boundText(raw["dataset"] ?? "", MAX_FIELD_LENGTH);
  const series = parseSeries(raw["series"] ?? []);
  if (series === null) {
    return { ok: false, problem: "series must list up to four series" };
  }
  const categoryField = fieldRef(raw["categoryField"]);
  const timeField = fieldRef(raw["timeField"]);
  if (categoryField === null || timeField === null) {
    return { ok: false, problem: "mapped fields must be field names" };
  }
  const showLegend = optionalBoolean(raw["showLegend"], true);
  const showAxes = optionalBoolean(raw["showAxes"], true);
  if (showLegend === null || showAxes === null) {
    return { ok: false, problem: "legend and axes must be booleans" };
  }
  const minimum = optionalFinite(raw["minimum"]);
  const maximum = optionalFinite(raw["maximum"]);
  if (minimum === undefined || maximum === undefined) {
    return { ok: false, problem: "bounds must be finite numbers" };
  }
  const emptyText = boundText(raw["emptyText"] ?? "", 200);
  return {
    ok: true,
    config: {
      dataSourceId: source,
      dataset,
      series,
      categoryField,
      timeField,
      style: resolveChartStyle(raw["style"], raw["chartType"]),
      showLegend,
      showAxes,
      minimum,
      maximum,
      emptyText,
      // Author colors are optional; an invalid one is ignored, not fatal.
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
    },
  };
}

/** X position of a category label: bar centers for bars, points for lines. */
export function categoryLabelX(
  index: number,
  count: number,
  style: ChartStyle,
  frame: PlotFrame = DEFAULT_FRAME,
): number {
  if (style !== "bar") return scaleX(index, count, frame);
  const { left, right } = frame;
  if (count <= 1) return (left + right) / 2;
  return left + ((index + 0.5) / count) * (right - left);
}

/**
 * The raw x label for one record: the time value, then the category
 * value, else null for a numbered point. Formatting happens at render in
 * the Widget locale.
 */
function recordLabelRaw(
  values: Readonly<Record<string, WidgetValue>>,
  config: ChartConfig,
): WidgetValue | null {
  if (config.timeField !== "" && values[config.timeField] !== undefined) {
    return values[config.timeField] ?? null;
  }
  if (
    config.categoryField !== "" &&
    values[config.categoryField] !== undefined
  ) {
    return values[config.categoryField] ?? null;
  }
  return null;
}

function recordLabelField(
  fields: Readonly<Record<string, WidgetField>>,
  config: ChartConfig,
): WidgetField | undefined {
  if (config.timeField !== "" && fields[config.timeField] !== undefined) {
    return fields[config.timeField];
  }
  if (
    config.categoryField !== "" &&
    fields[config.categoryField] !== undefined
  ) {
    return fields[config.categoryField];
  }
  return undefined;
}

export function resolveChartData(
  config: ChartConfig,
  resources: WidgetResources,
): WidgetResolution<ChartData> {
  if (config.dataSourceId === "") return empty("no_source");
  if (config.series.length === 0) return empty("no_series");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  // Records carry their own datasets; fall back to the first usable one.
  // A named dataset wins; otherwise the first records, then time-series.
  const dataset = pickDataset(document, config.dataset);
  if (!dataset) return failure("incompatible_source");
  const fields = fieldsByKey(dataset);
  if (dataset.kind === "time_series") {
    const points = dataset.points ?? [];
    if (points.length === 0) return empty("no_points");
    const series = config.series.map((item, index) => ({
      label:
        item.label ||
        fields[item.field]?.label ||
        (points[0]?.values ? item.field : `Series ${index + 1}`),
      named: Boolean(item.label || fields[item.field]?.label),
      color: item.color ?? DEFAULT_PALETTE[index % DEFAULT_PALETTE.length]!,
      points: points.map((point) => {
        if (point.values && item.field !== "") {
          return toFiniteNumber(point.values[item.field]);
        }
        return index === 0 ? toFiniteNumber(point.value) : null;
      }),
    }));
    const domain = chartDomain(
      series.flatMap((entry) =>
        entry.points.filter((point): point is number => point !== null),
      ),
      config.minimum,
      config.maximum,
      config.style !== "line",
    );
    return ready({
      style: config.style,
      rawLabels: points.map((point) => point.at),
      rawLabelField: undefined,
      series,
      domain,
      showLegend: config.showLegend,
      showAxes: config.showAxes,
    });
  }
  const records = dataset.records ?? [];
  if (records.length === 0) return empty("no_records");
  // Labels format in the Widget locale at render; resolve keeps raw order.
  // Series without a mapped field plot nothing from records.
  const mapped = config.series.filter((item) => item.field !== "");
  if (mapped.length === 0) return empty("no_series");
  const series = mapped.map((item, index) => ({
    label: item.label || fields[item.field]?.label || item.field,
    named: Boolean(item.label || fields[item.field]?.label),
    color: item.color ?? DEFAULT_PALETTE[index % DEFAULT_PALETTE.length]!,
    points: records.map((record) => toFiniteNumber(record.values[item.field])),
  }));
  const domain = chartDomain(
    series.flatMap((entry) =>
      entry.points.filter((point): point is number => point !== null),
    ),
    config.minimum,
    config.maximum,
    config.style !== "line",
  );
  return ready({
    style: config.style,
    rawLabels: records.map((record) => recordLabelRaw(record.values, config)),
    rawLabelField: recordLabelField(fields, config),
    series,
    domain,
    showLegend: config.showLegend,
    showAxes: config.showAxes,
  });
}

/** Format one raw x label in the Widget locale and screen zone, or number it. */
export function formatChartLabel(
  raw: WidgetValue | string | null,
  field: WidgetField | undefined,
  locale: string,
  index: number,
  timeZone?: string,
): string {
  const options = timeZone !== undefined ? { locale, timeZone } : { locale };
  if (typeof raw === "string") {
    if (raw !== "" && !Number.isNaN(Date.parse(raw))) {
      const date = formatWidgetValue(
        { kind: "datetime", datetime: raw },
        undefined,
        options,
      ).trim();
      if (date !== "") return date;
    }
    return raw === "" ? String(index + 1) : raw;
  }
  if (raw) {
    const text = formatWidgetValue(raw, field, options).trim();
    if (text !== "") return text;
  }
  return String(index + 1);
}

export class TilecastChartWidget extends TilecastWidgetElement<
  ChartConfig,
  ChartData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .chart-wrap {
        position: absolute;
        inset: var(--tc-gutter);
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        font-size: var(--type);
      }
      .chart-title {
        flex: none;
        height: var(--head);
        font-size: 1.75em;
        font-weight: 700;
        letter-spacing: -0.03em;
        line-height: 1.15;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .chart-legend {
        flex: none;
        height: 2.4em;
        display: flex;
        gap: 1.7em;
        overflow: hidden;
        font-size: 1.1em;
        font-weight: 600;
        line-height: 1.3;
        white-space: nowrap;
      }
      .chart-swatch {
        display: inline-block;
        width: 0.72em;
        height: 0.72em;
        margin-right: 0.45em;
        border-radius: 0.2em;
      }
      .chart-svg {
        display: block;
        flex: 1 1 0;
        min-height: 0;
        width: 100%;
        overflow: visible;
      }
      .chart-tick {
        font-size: var(--type);
        font-weight: 500;
        font-variant-numeric: tabular-nums lining-nums;
        fill: var(--tc-color-fg-muted);
      }
      .chart-value {
        font-size: calc(var(--type) * 1.15);
        font-weight: 700;
        font-variant-numeric: tabular-nums lining-nums;
        letter-spacing: -0.02em;
        fill: var(--tc-color-fg);
      }
      .chart-grid {
        stroke: var(--tc-color-separator);
        stroke-width: max(1px, calc(var(--type) * 0.05));
      }
      .chart-axis {
        stroke: var(--tc-color-fg-subtle);
        stroke-width: max(1px, calc(var(--type) * 0.08));
      }
    `,
  ];

  private readonly geometry = new GeometryController(this);

  protected override themeOverrides(config: ChartConfig) {
    return authorColors(config);
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: ChartData | null): TemplateResult {
    if (!data || !this.config) return html``;
    const { locale, timeZone, hourCycle } = this.context;
    const labels = axisLabels(data, locale, timeZone, hourCycle);
    const described =
      `${data.style} chart with ${data.series.length} series and ` +
      `${labels.length} ${labels.length === 1 ? "point" : "points"}: ` +
      data.series.map((entry) => entry.label).join(", ");
    const plan = planChart(
      data,
      labels,
      this.geometry.size,
      locale,
      this.config.minimum !== null || this.config.maximum !== null,
    );
    const { width, height, type } = plan;
    return html`<div
      class="chart-wrap"
      style=${cssProps({
        "--type": `${type.toFixed(2)}px`,
        "--head": `${plan.titleEms}em`,
      })}
    >
      ${
        plan.head === "title"
          ? html`<div class="chart-title">${data.series[0]!.label}</div>`
          : plan.head === "legend"
            ? html`<div class="chart-legend">
                ${data.series.map(
                  (entry) =>
                    html`<span
                      ><span
                        class="chart-swatch"
                        style=${cssProps({ background: entry.color })}
                      ></span
                      >${entry.label}</span
                    >`,
                )}
              </div>`
            : nothing
      }
      <svg
        class="chart-svg"
        viewBox="0 0 ${round(width)} ${round(height)}"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label=${described}
      >
        ${this.renderAxes(data, labels, plan, locale)}${this.renderMarks(
          data,
          plan,
          locale,
        )}
      </svg>
    </div>`;
  }

  private renderAxes(
    data: ChartData,
    labels: readonly string[],
    { frame, type, ticks, room, domain }: ChartPlan,
    locale: string,
  ): TemplateResult {
    if (!data.showAxes) return svg``;
    const base = baselineY(domain, frame);
    const count = labels.length;
    // As many labels as have room, always with the same step.
    const longest = Math.max(1, ...labels.map((label) => [...label].length));
    const slot = (frame.right - frame.left) / Math.max(1, count);
    const wanted = Math.min(longest, 12) * type * GLYPH + type;
    const stride = Math.max(1, Math.ceil(wanted / slot));
    const fits = Math.max(3, Math.floor((slot * stride) / (type * GLYPH)));
    return svg`${ticks.map((tick) => {
      const y = scaleY(tick, domain, frame);
      return svg`<line
          class="chart-grid"
          x1=${round(frame.left)}
          y1=${round(y)}
          x2=${round(frame.right + room)}
          y2=${round(y)}
        ></line>
        <text
          class="chart-tick"
          x=${round(frame.left - type * 0.7)}
          y=${round(y + type * 0.35)}
          text-anchor="end"
        >
          ${formatTick(tick, locale)}
        </text>`;
    })}<line
        class="chart-axis"
        x1=${round(frame.left)}
        y1=${round(base)}
        x2=${round(frame.right + room)}
        y2=${round(base)}
      ></line>
      ${labels.map((label, index) => {
        if (index % stride !== 0) return nothing;
        const text =
          [...label].length > fits
            ? `${[...label].slice(0, fits - 1).join("")}…`
            : label;
        // The labels of a line start and end at the edges of the plot.
        const half = ([...text].length * type * GLYPH) / 2;
        const x = categoryLabelX(index, count, data.style, frame);
        const anchor =
          x - half < 0
            ? "start"
            : x + half > frame.right + room
              ? "end"
              : "middle";
        return svg`<text
          class="chart-tick"
          x=${round(anchor === "end" ? frame.right + room : anchor === "start" ? 0 : x)}
          y=${round(frame.bottom + type * 1.55)}
          text-anchor=${anchor}
        >
          ${text}
        </text>`;
      })}`;
  }

  private renderMarks(
    data: ChartData,
    plan: ChartPlan,
    locale: string,
  ): TemplateResult {
    const { frame, type, domain } = plan;
    if (data.style === "bar") return this.renderBars(data, plan, locale);
    const paths = (entry: ChartSeriesData, area: boolean) =>
      seriesPaths(entry.points, domain, area, frame).join(" ");
    return svg`${data.series.map((entry) =>
      data.style === "area"
        ? svg`<path
            d=${paths(entry, true)}
            fill=${entry.color}
            fill-opacity="0.22"
            stroke="none"
          ></path>`
        : nothing,
    )}${data.series.map(
      (entry) =>
        svg`<path
          d=${paths(entry, false)}
          fill="none"
          stroke=${entry.color}
          stroke-width=${round(Math.max(2, type * 0.24))}
          stroke-linejoin="round"
          stroke-linecap="round"
        ></path>`,
    )}${data.series.map((entry) => {
      // The latest value is what a viewer looks for.
      const last = entry.points.findLastIndex((point) => point !== null);
      const value = entry.points[last] ?? null;
      if (value === null) return nothing;
      const x = scaleX(last, entry.points.length, frame);
      const y = scaleY(value, domain, frame);
      return svg`<circle
          cx=${round(x)}
          cy=${round(y)}
          r=${round(Math.max(3, type * 0.36))}
          fill=${entry.color}
        ></circle>
        ${
          plan.values
            ? svg`<text
                class="chart-value"
                x=${round(x + type * 0.7)}
                y=${round(y + type * 0.4)}
              >
                ${formatTick(value, locale)}
              </text>`
            : nothing
        }`;
    })}`;
  }

  private renderBars(
    data: ChartData,
    { frame, type, values, domain }: ChartPlan,
    locale: string,
  ): TemplateResult {
    const count = data.rawLabels.length;
    return svg`${data.rawLabels.map((_, index) => {
      const column = data.series.map(({ points }) => points[index] ?? null);
      return barRects(index, count, column, domain, frame).map((rect, self) => {
        if (!rect) return nothing;
        const value = column[self]!;
        // A few bars in a wide box stay bars and do not become slabs.
        const width =
          data.series.length > 1
            ? rect.width * 0.94
            : Math.min(rect.width, (frame.bottom - frame.top) * 0.9);
        return svg`<rect
              x=${round(rect.x + (rect.width - width) / 2)}
              y=${round(rect.y)}
              width=${round(width)}
              height=${round(rect.height)}
              rx=${round(Math.min(width * 0.14, type * 0.3, rect.height / 2))}
              fill=${data.series[self]!.color}
            ></rect>
            ${
              values
                ? svg`<text
                    class="chart-value"
                    x=${round(rect.x + rect.width / 2)}
                    y=${round(
                      value < 0
                        ? rect.y + rect.height + type * 1.2
                        : rect.y - type * 0.45,
                    )}
                    text-anchor="middle"
                  >
                    ${formatTick(value, locale)}
                  </text>`
                : nothing
            }`;
      });
    })}`;
  }
}

/** The usual width of a glyph, in ems. */
const GLYPH = 0.58;

const round = (value: number) => Math.round(value * 100) / 100;

/** Where everything goes, in the pixels of the Widget's own box. */
interface ChartPlan {
  readonly width: number;
  readonly height: number;
  readonly type: number;
  readonly head: "title" | "legend" | null;
  readonly titleEms: number;
  readonly frame: PlotFrame;
  /** The gridlines, or none when every bar has its value. */
  readonly ticks: readonly number[];
  readonly values: boolean;
  /** The scale: without gridlines, the tallest bar uses all the height. */
  readonly domain: ChartDomain;
  /** The room to the right of the plot for the values of the lines. */
  readonly room: number;
}

function planChart(
  data: ChartData,
  labels: readonly string[],
  size: WidgetSize,
  locale: string,
  bounded: boolean,
): ChartPlan {
  const measured = size.width > 0 && size.height > 0;
  const area = measured
    ? boardArea(size, false)
    : { width: CHART_WIDTH, height: CHART_HEIGHT };
  const short = Math.min(area.width, area.height);
  const type = Math.min(
    44,
    Math.max(
      9,
      area.width > area.height * 3
        ? area.height * 0.085
        : Math.min(short * 0.048, area.width * 0.036),
    ),
  );
  const crowded = measured && (area.height < 130 || area.width < 220);
  const head =
    !data.showLegend || crowded
      ? null
      : data.series.length > 1
        ? "legend"
        : data.series[0]?.named
          ? "title"
          : null;
  const titleEms = area.width > area.height * 3 ? 1.35 : 2.1;
  const headHeight =
    head === "title" ? 1.75 * titleEms : head === "legend" ? 1.1 * 2.4 : 0;
  const { width } = area;
  const height = Math.max(1, area.height - headHeight * type);

  const shown = data.series.flatMap(({ points }) =>
    points.filter((point): point is number => point !== null),
  );
  const longest = Math.max(
    1,
    ...shown.map((value) => [...formatTick(value, locale)].length),
  );
  const valueWidth = longest * type * 1.15 * GLYPH;
  const bars = data.style === "bar";
  const slot = width / Math.max(1, labels.length * data.series.length);
  const single = data.series.length === 1;
  const values = bars ? valueWidth < slot * (single ? 0.95 : 0.6) : single;
  // Whole numbers, such as counts, get no ticks between them.
  const whole = shown.every((value) => Number.isInteger(value));
  const ticks =
    bars && values && single
      ? []
      : niceTicks(data.domain, 5).filter(
          (tick, _, all) => !whole || all.length < 3 || Number.isInteger(tick),
        );
  const tickWidth = data.showAxes
    ? Math.max(
        0,
        ...ticks.map((tick) => [...formatTick(tick, locale)].length + 1.2),
      ) *
      type *
      GLYPH
    : 0;
  const room = !bars && values ? valueWidth + type * 0.7 : 0;
  const below = bars && values && shown.some((value) => value < 0);
  return {
    width,
    height,
    type,
    head,
    titleEms,
    ticks,
    values,
    domain:
      ticks.length > 0 || bounded || shown.every((value) => value === 0)
        ? data.domain
        : { min: Math.min(0, ...shown), max: Math.max(0, ...shown) },
    room,
    frame: {
      left: tickWidth,
      right: Math.max(tickWidth + 1, width - room - (bars ? 0 : type * 0.4)),
      top: type * (bars && values ? 1.8 : 0.6),
      bottom: Math.max(
        type * 2,
        height - type * ((data.showAxes ? 2 : 0.3) + (below ? 1.4 : 0)),
      ),
    },
  };
}

/**
 * The labels under the plot. Points in time get the shortest form that tells
 * them apart: a time within one day, otherwise a day.
 */
function axisLabels(
  data: ChartData,
  locale: string,
  timeZone: string,
  hourCycle: HourCycle,
): readonly string[] {
  const instants = data.rawLabels.map((raw) => {
    if (typeof raw === "string") return isoInstant(raw);
    if (raw?.datetime) return isoInstant(raw.datetime);
    // A date has no time zone, so noon keeps its day in most of them.
    return raw?.date ? isoInstant(`${raw.date.slice(0, 10)}T12:00:00Z`) : null;
  });
  if (instants.length > 0 && instants.every((value) => value !== null)) {
    const day = (value: number) => localDayKey(value, timeZone);
    const oneDay = instants.every((value) => day(value) === day(instants[0]!));
    if (oneDay && instants.length > 1) {
      return instants.map((value) =>
        formatTime(value, { locale, timeZone, hourCycle }),
      );
    }
    const format = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      timeZone,
    });
    return instants.map((value) => format.format(value));
  }
  return data.rawLabels.map((raw, index) =>
    formatChartLabel(raw, data.rawLabelField, locale, index, timeZone),
  );
}

/** Only full ISO times: a parser also accepts names such as "Room 5". */
function isoInstant(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const instant = Date.parse(value);
  return Number.isNaN(instant) ? null : instant;
}
