/**
 * Metrics V2: one numeric KPI or a responsive grid of up to six values.
 *
 * The author picks a records or single-object source and maps each metric
 * onto a numeric field, with an optional literal or mapped label and a
 * small detail value. Values format from their typed metadata in the
 * screen locale with an author-chosen style; the Widget never branches on
 * the source provider.
 *
 * A records source reads its first record, matching the legacy Metric and
 * Stat Grid behavior; an object source reads its single value object. No
 * aggregation is ever performed.
 *
 * One KPI is a large focal value. More of them are equal tiles in the
 * arrangement that gives them the largest type, and every value has the
 * same size. Small Layout zones drop details first.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import {
  empty,
  failure,
  firstRecordsDataset,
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
  cssProps,
  fieldRef,
  fieldsByKey,
  firstObjectValues,
  FitController,
  formatDisplayNumber,
  formatWidgetValue,
  GeometryController,
  planTiles,
  TilecastWidgetElement,
  emptyState,
  toFiniteNumber,
  type NumericDisplayStyle,
} from "@tilecast/widget-kit";

export const METRIC_FORMATS = [
  "number",
  "integer",
  "percent",
  "currency",
] as const;
export type MetricFormat = (typeof METRIC_FORMATS)[number];

// The shared component renders both Metrics (up to six) and the deprecated
// Stat Grid alias (up to twelve). The runtime accepts twelve so saved grids
// keep rendering; authoring schemas still bound new rows per provider.
export const MAX_METRICS = 12;

export interface MetricItem {
  readonly valueField: string;
  readonly label: string;
  readonly labelField: string;
  readonly detailField: string;
  readonly format: MetricFormat;
  readonly precision: number;
  readonly prefix: string;
  readonly suffix: string;
}

export interface MetricsConfig {
  readonly dataSourceId: string;
  readonly metrics: readonly MetricItem[];
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
}

export interface MetricEntry {
  readonly item: MetricItem;
  readonly raw: number;
  readonly field: WidgetField | undefined;
  /** Mapped label value, or null when the literal label applies. */
  readonly labelValue: WidgetValue | null;
  readonly labelField: WidgetField | undefined;
  readonly detailValue: WidgetValue | null;
  readonly detailField: WidgetField | undefined;
}

export interface MetricsData {
  readonly metrics: readonly MetricEntry[];
  readonly single: boolean;
}

function parseMetricItem(value: unknown): MetricItem | "skip" | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const valueField = fieldRef(raw["valueField"]);
  // An empty value field carries no metric: the component template builds
  // this shape from legacy singular keys, and a row without a value maps
  // to an empty item rather than failing the whole Widget.
  if (valueField === "") return "skip";
  const labelField = fieldRef(raw["labelField"]);
  const detailField = fieldRef(raw["detailField"]);
  if (valueField === null || labelField === null || detailField === null) {
    return null;
  }
  const format = raw["format"] ?? "number";
  if (!METRIC_FORMATS.includes(format as never)) return null;
  const precision = raw["precision"] ?? 1;
  if (
    typeof precision !== "number" ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 6
  ) {
    return null;
  }
  const label = boundText(raw["label"] ?? "", 80);
  const prefix = boundText(raw["prefix"] ?? "", 20);
  const suffix = boundText(raw["suffix"] ?? "", 20);
  return {
    valueField,
    label,
    labelField,
    detailField,
    format: format as MetricFormat,
    precision,
    prefix,
    suffix,
  };
}

export function parseMetricsConfig(
  value: unknown,
): ConfigResult<MetricsConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = fieldRef(raw["dataSourceId"]);
  if (source === null || source.length > 200) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  const items = raw["metrics"] ?? [];
  if (!Array.isArray(items) || items.length > MAX_METRICS) {
    return { ok: false, problem: "metrics must list up to twelve metrics" };
  }
  const metrics: MetricItem[] = [];
  for (const item of items) {
    const parsed = parseMetricItem(item);
    if (parsed === null) {
      return { ok: false, problem: "a metric is invalid" };
    }
    if (parsed !== "skip") metrics.push(parsed);
  }
  const emptyText = boundText(raw["emptyText"] ?? "", 200);
  return {
    ok: true,
    config: {
      dataSourceId: source,
      metrics,
      emptyText,
      // Author colors are optional; an invalid one is ignored, not fatal.
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
    },
  };
}

export function formatMetricValue(
  item: MetricItem,
  raw: number,
  field: WidgetField | undefined,
  locale: string,
): string {
  const style: NumericDisplayStyle = item.format;
  // A percent field carries a ratio (0.75 is 75%). Any other number is
  // already in whole percent.
  const value =
    style === "percent" && field?.type === "percent" ? raw * 100 : raw;
  return `${item.prefix}${formatDisplayNumber(value, {
    locale,
    style,
    currency: field?.currency,
    precision: item.precision,
  })}${item.suffix}`;
}

export function resolveMetricsData(
  config: MetricsConfig,
  resources: WidgetResources,
): WidgetResolution<MetricsData> {
  if (config.dataSourceId === "") return empty("no_source");
  if (config.metrics.length === 0) return empty("no_metrics");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const records = firstRecordsDataset(document);
  const object = records ? null : firstObjectValues(document);
  if (!records && !object) return failure("incompatible_source");
  const usable = records
    ? (records.records ?? []).length > 0
      ? {
          values: records.records![0]!.values,
          fields: fieldsByKey(records),
        }
      : null
    : object;
  if (!usable) return empty("no_records");
  const entries: MetricEntry[] = [];
  for (const item of config.metrics) {
    const raw = toFiniteNumber(usable.values[item.valueField]);
    if (raw === null) continue;
    entries.push({
      item,
      raw,
      field: usable.fields[item.valueField],
      labelValue: item.labelField
        ? (usable.values[item.labelField] ?? null)
        : null,
      labelField: item.labelField ? usable.fields[item.labelField] : undefined,
      detailValue: item.detailField
        ? (usable.values[item.detailField] ?? null)
        : null,
      detailField: item.detailField
        ? usable.fields[item.detailField]
        : undefined,
    });
  }
  if (entries.length === 0) return empty("no_usable_values");
  return ready({ metrics: entries, single: entries.length === 1 });
}

export class TilecastMetricsWidget extends TilecastWidgetElement<
  MetricsConfig,
  MetricsData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .metrics-grid {
        position: absolute;
        inset: var(--tc-gutter);
        min-width: 0;
        min-height: 0;
        display: grid;
        grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
        grid-auto-rows: minmax(0, 1fr);
        gap: var(--gap);
        font-size: max(10px, calc(var(--tc-fit, 1) * var(--unit)));
      }
      .metric {
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        justify-content: center;
        padding: 0.9em 1.15em;
        overflow: hidden;
        background: var(--tc-color-surface);
        border-radius: clamp(6px, 0.8em, 40px);
      }
      .metric-label {
        font-weight: 550;
        line-height: 1.25;
        color: var(--tc-color-fg-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .metric-value {
        margin-left: -0.03em;
        width: max-content;
        /* The tracking pulls the last digit past the box. */
        padding-right: 0.05em;
        font-size: 3em;
        font-weight: 700;
        font-variant-numeric: tabular-nums lining-nums;
        letter-spacing: -0.04em;
        line-height: 1.12;
        white-space: nowrap;
      }
      .metric-detail {
        margin-top: 0.3em;
        font-size: 0.86em;
        font-weight: 500;
        line-height: 1.25;
        color: var(--tc-color-fg-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      /* The last tile closes the row. */
      .metric:last-child {
        grid-column: span var(--last);
      }
      /* The values of a row line up when only some have a detail. */
      .metrics-grid[data-details] .metric:not([data-detail])::after {
        content: "";
        flex: none;
        height: 1.375em;
      }
      /* One value alone needs no tile. */
      .metrics-grid[data-single] .metric {
        align-items: center;
        padding: 0;
        background: none;
        border-radius: 0;
        text-align: center;
      }
      .metrics-grid[data-single] .metric-label,
      .metrics-grid[data-single] .metric-detail {
        max-width: 100%;
      }
      .metrics-grid[data-single] .metric-value {
        margin-left: 0;
        font-size: 5em;
        line-height: 1.06;
      }
      @container tc-widget (max-height: 110px) or (max-width: 180px) {
        .metric-detail,
        .metrics-grid[data-details] .metric::after {
          display: none;
        }
      }
    `,
  ];

  private readonly geometry = new GeometryController(this);
  private readonly fit = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".metrics-grid"),
    minimum: 0.3,
    within: ".metric",
    text: ".metric-label, .metric-detail",
    textMinimum: 0.7,
  });

  protected override themeOverrides(config: MetricsConfig) {
    return authorColors(config);
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  private renderMetric(
    entry: MetricEntry,
    locale: string,
    timeZone: string,
  ): TemplateResult {
    let label = entry.item.label;
    if (entry.labelValue) {
      const mapped = formatWidgetValue(entry.labelValue, entry.labelField, {
        locale,
        timeZone,
      }).trim();
      if (mapped !== "") label = mapped;
    }
    if (label === "") label = entry.field?.label || entry.item.valueField;
    const detail = entry.detailValue
      ? formatWidgetValue(entry.detailValue, entry.detailField, {
          locale,
          timeZone,
        }).trim()
      : "";
    return html`<div class="metric" ?data-detail=${detail !== ""}>
      <div class="metric-label">${label}</div>
      <div class="metric-value">
        ${formatMetricValue(entry.item, entry.raw, entry.field, locale)}
      </div>
      ${detail ? html`<div class="metric-detail">${detail}</div>` : nothing}
    </div>`;
  }

  protected override renderContent(data: MetricsData | null): TemplateResult {
    if (!data) return html``;
    const locale = this.context.locale;
    const timeZone = this.context.timeZone;
    const area = boardArea(this.geometry.size, false);
    const short = Math.max(0, Math.min(area.width, area.height));
    const gap = Math.min(36, Math.max(6, short * 0.035));
    const details = data.metrics.some(({ detailValue }) => detailValue);
    const plan = planTiles(
      data.metrics.length,
      area,
      { width: 10, height: details ? 7.4 : 6.2 },
      { gap, minimum: 0 },
    );
    const single = data.single;
    return html`<div
      class="metrics-grid"
      ?data-single=${single}
      ?data-details=${details}
      style=${cssProps({
        "--columns": `${plan.columns}`,
        "--last": `${1 + plan.columns * plan.rows - data.metrics.length}`,
        "--gap": `${gap.toFixed(1)}px`,
        // The fit takes back what a long value does not have room for.
        "--unit": `${(plan.unit * (single ? 1.1 : 1.3)).toFixed(2)}px`,
      })}
    >
      ${data.metrics.map((entry) => this.renderMetric(entry, locale, timeZone))}
    </div>`;
  }
}
