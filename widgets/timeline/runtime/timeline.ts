/**
 * Timeline V2: progression and history as milestone markers on a
 * connecting line.
 *
 * The author picks a records source and maps date, title, body, and
 * status slots. Records render in source order up to the configured
 * maximum: Timeline is not a query engine and never sorts, filters, or
 * drops the past. Dates format from their typed metadata in the Widget
 * locale at render.
 *
 * Vertical draws the line beside the milestones; horizontal flows them left
 * to right. The line is filled up to today, and the next milestone stands
 * out. Small zones drop body and status first and keep date and title
 * legible.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetField,
  type WidgetResources,
  type WidgetResolution,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  authorColors,
  badge,
  boundText,
  ClockController,
  fieldRef,
  FitController,
  formatWidgetValue,
  GeometryController,
  localDayKey,
  TilecastWidgetElement,
  emptyState,
  cssProps,
} from "@tilecast/widget-kit";

export const TIMELINE_ORIENTATIONS = ["vertical", "horizontal"] as const;
export type TimelineOrientation = (typeof TIMELINE_ORIENTATIONS)[number];

export interface TimelineConfig {
  readonly dataSourceId: string;
  readonly dateField: string;
  readonly titleField: string;
  readonly bodyField: string;
  readonly statusField: string;
  readonly orientation: TimelineOrientation;
  readonly maximumItems: number;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
}

export interface TimelineMilestone {
  readonly date: WidgetValue | null;
  readonly dateField: WidgetField | undefined;
  readonly title: WidgetValue | null;
  readonly titleField: WidgetField | undefined;
  readonly body: WidgetValue | null;
  readonly bodyField: WidgetField | undefined;
  readonly status: WidgetValue | null;
}

export interface TimelineData {
  readonly orientation: TimelineOrientation;
  readonly milestones: readonly TimelineMilestone[];
}

export function parseTimelineConfig(
  value: unknown,
): ConfigResult<TimelineConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = fieldRef(raw["dataSourceId"]);
  if (source === null || source.length > 200) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  const dateField = fieldRef(raw["dateField"]);
  const titleField = fieldRef(raw["titleField"]);
  const bodyField = fieldRef(raw["bodyField"]);
  const statusField = fieldRef(raw["statusField"]);
  if (
    dateField === null ||
    titleField === null ||
    bodyField === null ||
    statusField === null
  ) {
    return { ok: false, problem: "mapped fields must be field names" };
  }
  const orientation = raw["orientation"] ?? "vertical";
  if (!TIMELINE_ORIENTATIONS.includes(orientation as never)) {
    return { ok: false, problem: "orientation is not a Timeline orientation" };
  }
  const maximumItems = raw["maximumItems"] ?? 8;
  if (
    typeof maximumItems !== "number" ||
    !Number.isInteger(maximumItems) ||
    maximumItems < 1 ||
    maximumItems > 20
  ) {
    return {
      ok: false,
      problem: "maximumItems must be an integer from 1 to 20",
    };
  }
  const emptyText = boundText(raw["emptyText"] ?? "", 200);
  return {
    ok: true,
    config: {
      dataSourceId: source,
      dateField,
      titleField,
      bodyField,
      statusField,
      orientation: orientation as TimelineOrientation,
      maximumItems,
      emptyText,
      // Author colors are optional; an invalid one is ignored, not fatal.
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
    },
  };
}

export function resolveTimelineData(
  config: TimelineConfig,
  resources: WidgetResources,
): WidgetResolution<TimelineData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const records = dataset.records ?? [];
  if (records.length === 0) return empty("no_records");
  const fields: Record<string, WidgetField> = {};
  for (const field of dataset.fields ?? []) fields[field.key] = field;
  // Source order, bounded: the author curates the progression.
  const slot = (
    values: Readonly<Record<string, WidgetValue>>,
    key: string,
  ): { value: WidgetValue | null; field: WidgetField | undefined } => ({
    value: key ? (values[key] ?? null) : null,
    field: key ? fields[key] : undefined,
  });
  const milestones: TimelineMilestone[] = records
    .slice(0, Math.max(1, config.maximumItems))
    .map((record) => {
      const date = slot(record.values, config.dateField);
      const title = slot(record.values, config.titleField);
      const body = slot(record.values, config.bodyField);
      const status = slot(record.values, config.statusField);
      return {
        date: date.value,
        dateField: date.field,
        title: title.value,
        titleField: title.field,
        body: body.value,
        bodyField: body.field,
        status: status.value,
      };
    });
  return ready({ orientation: config.orientation, milestones });
}

export class TilecastTimelineWidget extends TilecastWidgetElement<
  TimelineConfig,
  TimelineData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .timeline {
        position: absolute;
        inset: var(--tc-gutter);
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        font-size: max(
          10px,
          calc(var(--tc-fit, 1) * clamp(14px, min(8.8cqh, 7cqw), 160px))
        );
        --dot: 0.62em;
        --line: max(2px, 0.1em);
      }
      [data-tc-left-out] {
        visibility: hidden;
      }
      .timeline-flow {
        display: flex;
        flex-direction: column;
        min-height: 100%;
      }
      .milestone {
        position: relative;
        flex: 1 0 auto;
        max-height: 6.2em;
        min-width: 0;
        display: grid;
        align-content: start;
        grid-template-columns: calc(var(--dates) * 0.42em) minmax(0, 1fr);
        column-gap: calc(var(--dot) + 1.5em);
        padding-bottom: 0.75em;
        --mark: var(--tc-color-fg-subtle);
        --rail: calc(var(--dates) * 0.42em + var(--dot) / 2 + 0.75em);
      }
      .milestone:last-child {
        flex-grow: 0;
        padding-bottom: 0;
      }
      .timeline:not([data-dates]) .milestone {
        grid-template-columns: minmax(0, 1fr);
        padding-left: calc(var(--dot) + 0.8em);
        --rail: calc(var(--dot) / 2);
      }
      .timeline:not([data-dates]) .milestone-text {
        grid-column: 1;
      }
      /* The rail to the next milestone. */
      .milestone:not(:last-child)::before {
        content: "";
        position: absolute;
        top: calc(0.62em + var(--dot) / 2 + 0.14em);
        bottom: calc(-0.62em + var(--dot) / 2 + 0.14em);
        left: calc(var(--rail) - var(--line) / 2);
        width: var(--line);
        border-radius: 99px;
        background: var(--tc-color-separator);
      }
      .milestone::after {
        content: "";
        position: absolute;
        top: calc(0.62em - var(--dot) / 2);
        left: calc(var(--rail) - var(--dot) / 2);
        width: var(--dot);
        height: var(--dot);
        border: var(--line) solid var(--mark);
        border-radius: 50%;
      }
      /* What is over is filled in; the next milestone stands out. */
      .milestone[data-when="past"],
      .milestone[data-when="next"] {
        --mark: var(--tc-color-accent);
      }
      .milestone[data-when="past"]::after {
        background: var(--mark);
      }
      .milestone[data-when="past"]:not(:last-child)::before {
        background: var(--tc-color-accent);
      }
      .milestone[data-when="next"]::after {
        background: var(--tc-color-bg);
        box-shadow: 0 0 0 calc(var(--line) * 1.6) var(--tc-color-surface-raised);
        border-width: calc(var(--dot) * 0.3);
      }
      .milestone[data-when="past"] .milestone-title {
        color: var(--tc-color-fg-muted);
      }
      .milestone-date {
        padding-top: 0.28em;
        font-size: 0.72em;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        line-height: 1.2;
        text-align: right;
        color: var(--tc-color-fg-muted);
        white-space: nowrap;
      }
      .milestone[data-when="next"] .milestone-date {
        color: var(--tc-color-accent);
      }
      .milestone-text {
        grid-column: 2;
        min-width: 0;
      }
      .milestone-title {
        font-weight: 700;
        letter-spacing: -0.022em;
        line-height: 1.22;
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
      }
      .milestone-status {
        margin-top: 0.3em;
        font-size: 0.62em;
      }
      .milestone-status .tc-badge {
        padding: 0.32em 0.7em;
        border-radius: 0.4em;
        font-size: 1em;
        letter-spacing: 0;
      }
      .milestone-body {
        margin-top: 0.18em;
        font-size: 0.7em;
        line-height: 1.36;
        color: var(--tc-color-fg-muted);
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
      }

      /* Tall and narrow: the date goes above the title. */
      @container tc-widget (max-aspect-ratio: 1/1) {
        .timeline:not([data-horizontal]) .milestone {
          grid-template-columns: minmax(0, 1fr);
          padding-left: calc(var(--dot) + 0.9em);
          max-height: 8em;
          --rail: calc(var(--dot) / 2 + var(--line));
        }
        .timeline:not([data-horizontal]) .milestone-date {
          grid-column: 1;
          padding: 0.3em 0 0.1em;
          text-align: left;
        }
        .timeline:not([data-horizontal]) .milestone-text {
          grid-column: 1;
        }
      }

      /* Horizontal: a line of milestones across the middle. */
      .timeline[data-horizontal] {
        display: flex;
        align-items: center;
        font-size: max(
          10px,
          calc(var(--tc-fit, 1) * clamp(14px, min(12cqh, 4.6cqw), 140px))
        );
      }
      .timeline[data-horizontal] .timeline-flow {
        width: 100%;
        min-height: 0;
        display: grid;
        grid-template-columns: repeat(var(--timeline-count), minmax(0, 1fr));
      }
      .timeline[data-horizontal] .milestone {
        display: block;
        max-height: none;
        padding: calc(var(--dot) + 0.75em) 1em 0 calc(var(--line) * 2);
      }
      .timeline[data-horizontal] .milestone:not(:last-child)::before {
        top: calc(var(--line) * 2 + var(--dot) / 2 - var(--line) / 2);
        bottom: auto;
        left: calc(var(--line) * 2 + var(--dot) + 0.2em);
        right: calc(0.2em - var(--line) * 2);
        width: auto;
        height: var(--line);
      }
      .timeline[data-horizontal] .milestone::after {
        top: calc(var(--line) * 2);
        left: calc(var(--line) * 2);
      }
      .timeline[data-horizontal] .milestone-date {
        padding: 0 0 0.25em;
        text-align: left;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .timeline[data-dense] .milestone-body,
      .timeline[data-dense] .milestone-status {
        display: none;
      }
      .timeline[data-dense] .milestone {
        padding-bottom: 0.4em;
      }
      @container tc-widget (max-width: 300px) {
        .milestone-body,
        .milestone-status {
          display: none;
        }
      }
    `,
  ];

  private readonly geometry = new GeometryController(this);
  private readonly fit = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".timeline"),
    minimum: 0.24,
    text: ".milestone-title, .milestone-body, .milestone-date",
    textMinimum: 0.42,
    items: ".milestone",
  });
  private readonly clock = new ClockController(this, {
    granularity: () => "minute",
    key: (now) => localDayKey(now, this.context.timeZone),
  });

  protected override themeOverrides(config: TimelineConfig) {
    return authorColors(config);
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: TimelineData | null): TemplateResult {
    if (!data) return html``;
    const locale = this.context.locale;
    const timeZone = this.context.timeZone;
    const text = (
      value: WidgetValue | null,
      field: WidgetField | undefined,
    ): string =>
      value ? formatWidgetValue(value, field, { locale, timeZone }).trim() : "";
    const { width } = this.geometry.size;
    const horizontal =
      data.orientation === "horizontal" && !(width > 0 && width < 300);
    const today = localDayKey(this.context.clock.now(), timeZone);
    const days = data.milestones.map(({ date }) => dayOf(date, timeZone));
    const next = days.findIndex((day) => day !== null && day >= today);
    const dates = data.milestones.map(({ date, dateField }) =>
      text(date, dateField),
    );
    return html`<div
      class="timeline"
      ?data-horizontal=${horizontal}
      ?data-dense=${data.milestones.length > 8}
      ?data-dates=${dates.some((date) => date !== "")}
    >
      <div
        class="timeline-flow"
        style=${cssProps({
          "--timeline-count": `${Math.max(1, data.milestones.length)}`,
          "--dates": `${Math.max(0, ...dates.map((date) => [...date].length))}`,
        })}
      >
        ${data.milestones.map((milestone, index) => {
          const date = dates[index]!;
          const title = text(milestone.title, milestone.titleField);
          const body = text(milestone.body, milestone.bodyField);
          const status = text(milestone.status, undefined);
          const day = days[index]!;
          const when =
            day === null
              ? nothing
              : day < today
                ? "past"
                : index === next
                  ? "next"
                  : "later";
          return html`<div class="milestone" data-when=${when}>
            ${date ? html`<div class="milestone-date">${date}</div>` : nothing}
            <div class="milestone-text">
              <div class="milestone-title">${title}</div>
              ${
                body ? html`<div class="milestone-body">${body}</div>` : nothing
              }
              ${
                status
                  ? html`<div class="milestone-status">${badge(status)}</div>`
                  : nothing
              }
            </div>
          </div>`;
        })}
      </div>
    </div>`;
  }
}

/** The local day of a date value, or null for text and unusable values. */
function dayOf(value: WidgetValue | null, timeZone: string): string | null {
  if (typeof value?.date === "string") return value.date.slice(0, 10);
  if (typeof value?.datetime !== "string") return null;
  const instant = Date.parse(value.datetime);
  return Number.isNaN(instant) ? null : localDayKey(instant, timeZone);
}
