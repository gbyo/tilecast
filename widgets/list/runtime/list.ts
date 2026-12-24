/**
 * List V2: generic repeated rows as the focal point of the Widget.
 *
 * The author picks a records source and maps its fields onto primary,
 * secondary, leading and trailing slots. Values format from their typed
 * metadata in the screen locale; the Widget never branches on the source
 * provider.
 *
 * Rows start large and shrink until all of them fit; a row that would be
 * too small to read is left out whole. A wide strip sets rows side by side,
 * and a small Layout zone keeps the primary value alone.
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
  type WidgetRecord,
  type WidgetResources,
  type WidgetResolution,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  authorColors,
  boardHeading,
  boardStyles,
  boundText,
  cssProps,
  FitController,
  formatWidgetValue,
  TilecastWidgetElement,
  emptyState,
  fieldRef,
  optionalBoolean,
} from "@tilecast/widget-kit";

export const LIST_DENSITIES = ["comfortable", "compact"] as const;
export type ListDensity = (typeof LIST_DENSITIES)[number];

export interface ListConfig {
  readonly dataSourceId: string;
  readonly primaryField: string;
  readonly secondaryField: string;
  readonly leadingField: string;
  readonly trailingField: string;
  readonly heading: string;
  readonly maximumItems: number;
  readonly emptyText: string;
  readonly density: ListDensity;
  readonly showDividers: boolean;
  readonly background: string | null;
  readonly foreground: string | null;
}

export interface ListRow {
  readonly id: string;
  readonly values: Readonly<Record<string, WidgetValue>>;
}

export interface ListData {
  readonly rows: readonly ListRow[];
  readonly fields: Readonly<Record<string, WidgetField>>;
  readonly total: number;
}

export function parseListConfig(value: unknown): ConfigResult<ListConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = fieldRef(raw["dataSourceId"]);
  if (source === null || source.length > 200)
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  const primaryField = fieldRef(raw["primaryField"]);
  const secondaryField = fieldRef(raw["secondaryField"]);
  const leadingField = fieldRef(raw["leadingField"]);
  const trailingField = fieldRef(raw["trailingField"]);
  if (
    primaryField === null ||
    secondaryField === null ||
    leadingField === null ||
    trailingField === null
  ) {
    return { ok: false, problem: "mapped fields must be field names" };
  }
  const heading = boundText(raw["heading"] ?? "", 120);
  const emptyText = boundText(raw["emptyText"] ?? "", 200);
  const maximumItems = raw["maximumItems"] ?? 8;
  if (
    typeof maximumItems !== "number" ||
    !Number.isInteger(maximumItems) ||
    maximumItems < 1 ||
    maximumItems > 100
  ) {
    return {
      ok: false,
      problem: "maximumItems must be an integer from 1 to 100",
    };
  }
  const density = raw["density"] ?? "comfortable";
  if (!LIST_DENSITIES.includes(density as never)) {
    return { ok: false, problem: "density is not a List density" };
  }
  const showDividers = optionalBoolean(raw["showDividers"], true);
  if (showDividers === null) {
    return { ok: false, problem: "showDividers must be a boolean" };
  }
  return {
    ok: true,
    config: {
      dataSourceId: source,
      primaryField,
      secondaryField,
      leadingField,
      trailingField,
      heading,
      maximumItems,
      emptyText,
      density: density as ListDensity,
      showDividers,
      // Author colors are optional; an invalid one is ignored, not fatal.
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
    },
  };
}

export function resolveListData(
  config: ListConfig,
  resources: WidgetResources,
): WidgetResolution<ListData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const records: readonly WidgetRecord[] = dataset.records ?? [];
  if (records.length === 0) return empty("no_records");
  const fields: Record<string, WidgetField> = {};
  for (const field of dataset.fields ?? []) fields[field.key] = field;
  return ready({
    rows: records
      .slice(0, config.maximumItems)
      .map((record) => ({ id: record.id, values: record.values })),
    fields,
    total: records.length,
  });
}

export class TilecastListWidget extends TilecastWidgetElement<
  ListConfig,
  ListData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    boardStyles,
    css`
      .rows {
        flex: 1 1 0;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        font-size: max(
          12px,
          calc(var(--tc-fit, 1) * clamp(16px, min(9cqh, 7.4cqw), 170px))
        );
      }
      .row {
        flex: 1 0 auto;
        display: flex;
        align-items: center;
        gap: 0.8em;
        min-width: 0;
        max-height: 4.4em;
        padding: 0.42em 0;
      }
      .rows[data-dividers] .row + .row {
        border-top: var(--tc-stroke) solid var(--tc-color-separator);
      }
      .leading {
        flex: none;
        min-width: min(30%, calc(var(--leading) * 0.5em));
        max-width: 30%;
        font-size: 0.8em;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        color: var(--tc-color-accent);
      }
      .main {
        flex: 1 1 0;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.12em;
      }
      .primary {
        font-weight: 650;
        letter-spacing: -0.02em;
        line-height: 1.18;
      }
      .secondary {
        font-size: 0.64em;
        font-weight: 500;
        line-height: 1.3;
        color: var(--tc-color-fg-muted);
      }
      .trailing {
        flex: none;
        max-width: 42%;
        font-size: 0.86em;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        letter-spacing: -0.01em;
        text-align: right;
      }
      .leading,
      .primary,
      .secondary,
      .trailing {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .list[data-density="compact"] .rows {
        font-size: max(
          11px,
          calc(var(--tc-fit, 1) * clamp(13px, min(6.6cqh, 5.4cqw), 130px))
        );
      }
      .list[data-density="compact"] .row {
        max-height: 2.4em;
        padding: 0.26em 0;
      }
      .list[data-density="compact"] .secondary {
        display: none;
      }

      /* Wide strip: rows side by side, sized by height. */
      @container tc-widget (min-aspect-ratio: 3/1) {
        .rows {
          flex-direction: row;
          align-items: center;
          gap: 1.1em;
          font-size: max(
            12px,
            calc(var(--tc-fit, 1) * clamp(13px, 24cqh, 120px))
          );
        }
        .rows[data-dividers] .row + .row {
          border-top: 0;
          border-left: var(--tc-stroke) solid var(--tc-color-separator);
          padding-left: 1.1em;
        }
        .row {
          flex: 1 0 auto;
          max-width: 100%;
          max-height: none;
        }
        .main {
          flex: 1 1 auto;
        }
      }

      /* A visitor scrolls to the rest, so nothing is squeezed. */
      :host([data-interactive]) .rows {
        font-size: clamp(16px, min(6cqh, 5cqw), 110px);
      }
      :host([data-interactive]) .row {
        flex: none;
        max-height: none;
      }
      :host([data-selectable]) .row::after {
        content: "";
        flex: none;
        width: 0.42em;
        height: 0.42em;
        margin: 0 0.3em 0 0;
        border: solid var(--tc-color-fg-subtle);
        border-width: max(2px, 0.075em) max(2px, 0.075em) 0 0;
        transform: rotate(45deg);
      }
      @container tc-widget (min-aspect-ratio: 3/1) {
        :host([data-selectable]) .row::after {
          display: none;
        }
      }

      /* Small Layout zone: the primary value alone. */
      @container tc-widget (max-height: 110px) or (max-width: 200px) {
        .secondary,
        .leading,
        .trailing {
          display: none;
        }
      }
    `,
  ];

  private readonly fit = new FitController(this, {
    // A visitor scrolls the rows, so they keep their size.
    target: () =>
      this.interactive
        ? null
        : this.renderRoot.querySelector<HTMLElement>(".rows"),
    minimum: 0.24,
    text: ".primary, .secondary, .trailing",
    textMinimum: 0.62,
    items: ".row",
  });

  protected override themeOverrides(config: ListConfig) {
    return authorColors(config);
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: ListData | null): TemplateResult {
    if (!data) return html``;
    const locale = this.context.locale;
    const cell = (record: ListRow, key: string): string => {
      if (key === "") return "";
      return formatWidgetValue(record.values[key], data.fields[key], {
        locale,
      });
    };
    // The leading values are one column, as wide as the longest of them.
    const leadingWidth = Math.max(
      0,
      ...data.rows.map(
        (record) => [...cell(record, this.config.leadingField)].length,
      ),
    );
    return html`<div class="list tc-board" data-density=${this.config.density}>
      ${boardHeading(this.config.heading)}
      <div
        class="rows"
        style=${cssProps({ "--leading": `${leadingWidth}` })}
        data-tc-scroller
        data-tc-rows
        ?data-dividers=${this.config.showDividers}
      >
        ${data.rows.map((record) => {
          const primary = cell(record, this.config.primaryField);
          const secondary = cell(record, this.config.secondaryField);
          const leading = cell(record, this.config.leadingField);
          const trailing = cell(record, this.config.trailingField);
          if (!primary && !secondary && !leading && !trailing) return nothing;
          return html`<div class="row" data-tc-item=${record.id}>
            ${leading ? html`<div class="leading">${leading}</div>` : nothing}
            <div class="main">
              ${primary ? html`<div class="primary">${primary}</div>` : nothing}
              ${
                secondary
                  ? html`<div class="secondary">${secondary}</div>`
                  : nothing
              }
            </div>
            ${
              trailing ? html`<div class="trailing">${trailing}</div>` : nothing
            }
          </div>`;
        })}
      </div>
    </div>`;
  }
}
