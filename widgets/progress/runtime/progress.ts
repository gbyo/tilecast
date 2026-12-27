/**
 * Progress V2: advancement toward a numeric target as a bar, ring, or
 * thermometer.
 *
 * The author picks a records or single-object source, a current-value
 * field, and either a target field or a fixed positive target. A valid
 * target field wins over the fixed target. Values below zero are shown;
 * percentages above one hundred retain their values while the visual fill
 * clamps to its drawable range. The Widget never branches on the source
 * provider and never divides by zero.
 *
 * Bars fill horizontally and suit strips; a ring has the percentage in its
 * center; a thermometer rises vertically. Every style shows the target, and
 * the type shrinks until all of it fits.
 */
import { css, html, nothing, svg, type TemplateResult } from "lit";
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
  boundText,
  fieldRef,
  fieldsByKey,
  firstObjectValues,
  formatDisplayNumber,
  formatWidgetValue,
  optionalBoolean,
  TilecastWidgetElement,
  emptyState,
  FitController,
  toFiniteNumber,
  type NumericDisplayStyle,
  cssProps,
} from "@tilecast/widget-kit";

export const PROGRESS_STYLES = ["bar", "ring", "thermometer"] as const;
export type ProgressStyle = (typeof PROGRESS_STYLES)[number];

export const PROGRESS_FORMATS = [
  "number",
  "integer",
  "percent",
  "currency",
] as const;
export type ProgressFormat = (typeof PROGRESS_FORMATS)[number];

export interface ProgressConfig {
  readonly dataSourceId: string;
  readonly valueField: string;
  readonly targetField: string;
  readonly staticTarget: number | null;
  readonly label: string;
  readonly labelField: string;
  readonly format: ProgressFormat;
  readonly precision: number;
  readonly showPercent: boolean;
  readonly completionText: string;
  readonly style: ProgressStyle;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
}

export interface ProgressData {
  readonly current: number;
  readonly target: number;
  readonly valueField: WidgetField | undefined;
  readonly labelValue: WidgetValue | null;
  readonly labelField: WidgetField | undefined;
  readonly percent: number;
  readonly complete: boolean;
  readonly style: ProgressStyle;
}

interface ProgressView {
  readonly label: string;
  readonly valueText: string;
  readonly targetText: string;
  readonly percentText: string;
  readonly percent: number;
  readonly complete: boolean;
  readonly completionText: string;
  readonly style: ProgressStyle;
}

function optionalNumber(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number") return undefined;
  return value;
}

export function parseProgressConfig(
  value: unknown,
): ConfigResult<ProgressConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = fieldRef(raw["dataSourceId"]);
  const valueField = fieldRef(raw["valueField"]);
  const targetField = fieldRef(raw["targetField"]);
  if (source === null || source.length > 200) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  if (valueField === null || targetField === null) {
    return { ok: false, problem: "mapped fields must be field names" };
  }
  const staticTarget = optionalNumber(raw["staticTarget"]);
  if (staticTarget === undefined) {
    return { ok: false, problem: "staticTarget must be numeric" };
  }
  const label = boundText(raw["label"] ?? "", 120);
  const labelField = fieldRef(raw["labelField"]);
  if (labelField === null) {
    return { ok: false, problem: "mapped fields must be field names" };
  }
  const format = raw["format"] ?? "number";
  if (!PROGRESS_FORMATS.includes(format as never)) {
    return { ok: false, problem: "format is not a Progress format" };
  }
  const precision = raw["precision"] ?? 1;
  if (
    typeof precision !== "number" ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 6
  ) {
    return { ok: false, problem: "precision must be an integer from 0 to 6" };
  }
  const showPercent = optionalBoolean(raw["showPercent"], true);
  if (showPercent === null) {
    return { ok: false, problem: "showPercent must be a boolean" };
  }
  const completionText = boundText(raw["completionText"] ?? "", 160);
  const style = raw["style"] ?? "bar";
  if (!PROGRESS_STYLES.includes(style as never)) {
    return { ok: false, problem: "style is not a Progress style" };
  }
  const emptyText = boundText(raw["emptyText"] ?? "", 200);
  return {
    ok: true,
    config: {
      dataSourceId: source,
      valueField,
      targetField,
      staticTarget,
      label,
      labelField,
      format: format as ProgressFormat,
      precision,
      showPercent,
      completionText,
      style: style as ProgressStyle,
      emptyText,
      // Author colors are optional; an invalid one is ignored, not fatal.
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
    },
  };
}

export function resolveProgressData(
  config: ProgressConfig,
  resources: WidgetResources,
): WidgetResolution<ProgressData> {
  if (config.dataSourceId === "") return empty("no_source");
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
  const current = toFiniteNumber(usable.values[config.valueField]);
  if (current === null) return empty("no_value");
  // The fixed target applies only when no target field is configured. When
  // a target field is set but the record lacks it, the Widget fails instead
  // of showing a plausible but incorrect percentage from the fixed target.
  let target: number | null = null;
  if (config.targetField !== "") {
    target = toFiniteNumber(usable.values[config.targetField]);
  } else if (config.staticTarget !== null) {
    target = Number.isFinite(config.staticTarget) ? config.staticTarget : null;
    // A percent field carries a ratio (0.75 is 75%), and its goal is typed in
    // whole percent. A goal of 1 or less is already a ratio.
    if (
      target !== null &&
      target > 1 &&
      usable.fields[config.valueField]?.type === "percent"
    ) {
      target /= 100;
    }
  }
  if (target === null || target <= 0) return failure("invalid_target");
  const percent = (current / target) * 100;
  return ready({
    current,
    target,
    valueField: usable.fields[config.valueField],
    labelValue:
      config.labelField !== ""
        ? (usable.values[config.labelField] ?? null)
        : null,
    labelField:
      config.labelField !== "" ? usable.fields[config.labelField] : undefined,
    percent,
    complete: current >= target,
    style: config.style,
  });
}

/** A current or target value in the author's number format. */
function formatProgressValue(
  value: number,
  field: WidgetField | undefined,
  config: ProgressConfig,
  locale: string,
): string {
  const style: NumericDisplayStyle = config.format;
  const ratio = style === "percent" && field?.type === "percent";
  return formatDisplayNumber(ratio ? value * 100 : value, {
    locale,
    style,
    currency: field?.currency,
    precision: config.precision,
  });
}

/**
 * Render the resolved values with the Widget locale. Kept outside the
 * element so tests assert the same strings Players show.
 */
export function progressDisplay(
  config: ProgressConfig,
  data: { percent: number },
  values: {
    current: number;
    valueField: WidgetField | undefined;
    labelValue: WidgetValue | null;
    labelField: WidgetField | undefined;
  },
  locale: string,
  timeZone?: string,
): { label: string; valueText: string; percentText: string } {
  const valueText = formatProgressValue(
    values.current,
    values.valueField,
    config,
    locale,
  );
  let label = config.label;
  if (values.labelValue) {
    const mapped = formatWidgetValue(values.labelValue, values.labelField, {
      locale,
      ...(timeZone !== undefined ? { timeZone } : {}),
    }).trim();
    if (mapped !== "") label = mapped;
  }
  const percentText = config.showPercent
    ? formatDisplayNumber(data.percent, {
        locale,
        style: "percent",
        precision: config.precision,
      })
    : "";
  return { label, valueText, percentText };
}

export class TilecastProgressWidget extends TilecastWidgetElement<
  ProgressConfig,
  ProgressData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .progress-wrap {
        position: absolute;
        inset: var(--tc-gutter);
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        justify-content: center;
        overflow: hidden;
        font-size: max(
          10px,
          calc(var(--tc-fit, 1) * clamp(13px, min(7.5cqh, 4.2cqw), 150px))
        );
      }
      .progress-label {
        font-size: 1.1em;
        font-weight: 650;
        letter-spacing: -0.015em;
        line-height: 1.2;
        overflow-wrap: anywhere;
      }
      .progress-main {
        font-size: 3.1em;
        font-weight: 700;
        font-variant-numeric: tabular-nums lining-nums;
        letter-spacing: -0.04em;
        line-height: 1.08;
        /* The tracking pulls the last digit past the box. */
        padding-right: 0.05em;
        white-space: nowrap;
      }
      .progress-sub {
        font-weight: 550;
        font-variant-numeric: tabular-nums lining-nums;
        line-height: 1.25;
        color: var(--tc-color-fg-muted);
      }
      .progress-done {
        font-weight: 650;
        line-height: 1.25;
        color: var(--tc-color-accent);
      }

      .bar-top {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.8em;
      }
      .bar-top .progress-sub {
        font-size: 1.6em;
        letter-spacing: -0.02em;
      }
      .bar-track {
        flex: none;
        height: 1.35em;
        margin: 0.5em 0 0.45em;
        border-radius: 99em;
        background: var(--tc-color-surface-raised);
        overflow: hidden;
      }
      .bar-fill {
        height: 100%;
        min-width: 1.35em;
        border-radius: 99em;
        background: var(--tc-color-accent);
      }
      .bar-fill[data-zero] {
        min-width: 0;
      }
      .bar-foot {
        display: flex;
        justify-content: space-between;
        gap: 1em;
      }
      .bar-foot .progress-sub {
        margin-left: auto;
      }

      .side-by-side {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 1.7em;
        min-height: 0;
      }
      .progress-words {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.22em;
      }
      .ring {
        position: relative;
        flex: none;
        width: 9.6em;
        height: 9.6em;
      }
      .ring-svg {
        display: block;
        width: 100%;
        height: 100%;
      }
      .ring-center {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        font-size: 1.9em;
        font-weight: 700;
        font-variant-numeric: tabular-nums lining-nums;
        letter-spacing: -0.03em;
      }

      .thermo {
        --bulb: 2.9em;
        --tube: 1.5em;
        position: relative;
        flex: none;
        width: calc(var(--bulb) + 1.1em);
        height: 10.4em;
      }
      .thermo-tube {
        position: absolute;
        top: 0;
        bottom: calc(var(--bulb) * 0.72);
        left: calc((var(--bulb) - var(--tube)) / 2);
        width: var(--tube);
        border-radius: 99em 99em 0 0;
        background: var(--tc-color-surface-raised);
        overflow: hidden;
      }
      .thermo-fill {
        position: absolute;
        right: 0;
        bottom: 0;
        left: 0;
        background: var(--tc-color-accent);
      }
      .thermo-bulb {
        position: absolute;
        bottom: 0;
        left: 0;
        width: var(--bulb);
        height: var(--bulb);
        border-radius: 50%;
        background: var(--tc-color-accent);
      }
      .thermo-marks {
        position: absolute;
        top: 0;
        bottom: calc(var(--bulb) * 0.72);
        left: calc((var(--bulb) + var(--tube)) / 2 + 0.35em);
        width: 0.7em;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
      }
      .thermo-marks i {
        height: max(2px, 0.09em);
        border-radius: 1px;
        background: var(--tc-color-fg-subtle);
      }
      .thermo-marks i:nth-child(even) {
        width: 60%;
      }

      /* Tall: the drawing above the words. */
      @container tc-widget (max-aspect-ratio: 1/1) {
        .progress-wrap {
          font-size: max(
            10px,
            calc(var(--tc-fit, 1) * clamp(13px, min(5.6cqh, 6.6cqw), 150px))
          );
        }
        .side-by-side {
          flex-direction: column;
          gap: 1.2em;
        }
        .side-by-side .progress-words {
          align-items: center;
          text-align: center;
        }
      }
      /* Wide strip: the words beside the bar. */
      @container tc-widget (min-aspect-ratio: 3/1) {
        .progress-wrap {
          font-size: max(
            10px,
            calc(var(--tc-fit, 1) * clamp(11px, 17cqh, 120px))
          );
        }
        .progress-wrap[data-style="bar"] {
          flex-direction: row;
          align-items: center;
          justify-content: flex-start;
          gap: 1.6em;
        }
        .bar-side {
          flex: 1 1 0;
          min-width: 0;
        }
        .bar-side .bar-track {
          height: 1.7em;
        }
        .bar-top {
          flex: none;
        }
        .progress-main {
          font-size: 2.4em;
        }
        .ring {
          width: 5em;
          height: 5em;
        }
        .ring-center {
          font-size: 1.15em;
        }
        .thermo {
          height: 5em;
          --bulb: 1.7em;
          --tube: 0.8em;
        }
      }
      @container tc-widget (max-width: 240px) {
        .bar-top .progress-sub {
          display: none;
        }
      }
    `,
  ];

  private readonly fit = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".progress-wrap"),
    minimum: 0.3,
  });

  protected override themeOverrides(config: ProgressConfig) {
    // The inspector calls this "Accent color": it recolors the bar,
    // thermometer, and ring through the accent token, leaving body text on
    // the default foreground.
    return { background: config.background, accent: config.foreground };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: ProgressData | null): TemplateResult {
    if (!data || !this.config) return html``;
    const display = progressDisplay(
      this.config,
      data,
      {
        current: data.current,
        valueField: data.valueField,
        labelValue: data.labelValue,
        labelField: data.labelField,
      },
      this.context.locale,
      this.context.timeZone,
    );
    const view = {
      label: display.label,
      valueText: display.valueText,
      targetText: formatProgressValue(
        data.target,
        data.valueField,
        this.config,
        this.context.locale,
      ),
      percentText: display.percentText,
      percent: data.percent,
      complete: data.complete,
      completionText: this.config.completionText,
      style: data.style,
    };
    return html`<div class="progress-wrap" data-style=${view.style}>
      ${
        view.style === "ring"
          ? this.renderRing(view)
          : view.style === "thermometer"
            ? this.renderThermometer(view)
            : this.renderBar(view)
      }
    </div>`;
  }

  private renderBar(view: ProgressView): TemplateResult {
    const fill = Math.max(0, Math.min(100, view.percent));
    return html`<div>
        ${
          view.label
            ? html`<div class="progress-label">${view.label}</div>`
            : nothing
        }
        <div class="bar-top">
          <div class="progress-main">${view.valueText}</div>
          ${
            view.percentText
              ? html`<div class="progress-sub">${view.percentText}</div>`
              : nothing
          }
        </div>
      </div>
      <div class="bar-side">
        <div class="bar-track" role="img" aria-label=${describe(view)}>
          <div
            class="bar-fill"
            ?data-zero=${fill === 0}
            style=${cssProps({ width: `${fill}%` })}
          ></div>
        </div>
        <div class="bar-foot">
          ${this.renderDone(view)}
          <div class="progress-sub">${view.targetText}</div>
        </div>
      </div>`;
  }

  private renderDone(view: ProgressView): TemplateResult | typeof nothing {
    return view.complete && view.completionText
      ? html`<div class="progress-done">${view.completionText}</div>`
      : nothing;
  }

  /** The words beside a ring or a thermometer. */
  private renderWords(view: ProgressView, percent: boolean): TemplateResult {
    return html`<div class="progress-words">
      ${
        view.label
          ? html`<div class="progress-label">${view.label}</div>`
          : nothing
      }
      <div class="progress-main">${view.valueText}</div>
      <div class="progress-sub">
        /
        ${view.targetText}${percent && view.percentText ? html` · ${view.percentText}` : nothing}
      </div>
      ${this.renderDone(view)}
    </div>`;
  }

  private renderRing(view: ProgressView): TemplateResult {
    const fill = Math.max(0, Math.min(100, view.percent));
    const radius = 43;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference * (1 - fill / 100);
    return html`<div class="side-by-side">
      <div class="ring">
        <svg
          class="ring-svg"
          viewBox="0 0 100 100"
          role="img"
          aria-label=${describe(view)}
        >
          <circle
            cx="50"
            cy="50"
            r=${radius}
            fill="none"
            stroke="var(--tc-color-surface-raised)"
            stroke-width="13"
          ></circle>
          <circle
            cx="50"
            cy="50"
            r=${radius}
            fill="none"
            stroke=${fill > 0 ? "var(--tc-color-accent)" : "none"}
            stroke-width="13"
            stroke-linecap="round"
            stroke-dasharray=${circumference.toFixed(2)}
            stroke-dashoffset=${offset.toFixed(2)}
            transform="rotate(-90 50 50)"
          ></circle>
        </svg>
        ${
          view.percentText
            ? html`<div class="ring-center">${view.percentText}</div>`
            : nothing
        }
      </div>
      ${this.renderWords(view, false)}
    </div>`;
  }

  private renderThermometer(view: ProgressView): TemplateResult {
    const fill = Math.max(0, Math.min(100, view.percent));
    return html`<div class="side-by-side">
      <div class="thermo" role="img" aria-label=${describe(view)}>
        <div class="thermo-tube">
          <div
            class="thermo-fill"
            style=${cssProps({ height: `${fill}%` })}
          ></div>
        </div>
        <div class="thermo-bulb"></div>
        <div class="thermo-marks"><i></i><i></i><i></i><i></i><i></i></div>
      </div>
      ${this.renderWords(view, true)}
    </div>`;
  }
}

const describe = (view: ProgressView) =>
  [view.valueText, view.targetText].join(" / ") +
  (view.percentText ? `, ${view.percentText}` : "");
