/**
 * Menu Board V2: item/description/price presentation with optional sections.
 *
 * The author connects a records source and maps its fields onto title,
 * description, price and category slots (suggested automatically from
 * semantic roles). The component owns section grouping, price alignment
 * and the responsive column layout; any records source with mappable
 * fields can feed it, never only one blessed source.
 *
 * The shared price list of widget-kit owns the layout: it picks the columns
 * for the box and the largest type at which the whole menu fits. Prices
 * format from their typed metadata in the screen locale.
 */
import { html, type TemplateResult } from "lit";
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
  boundText,
  FitController,
  GeometryController,
  formatWidgetValue,
  priceList,
  priceListAccent,
  priceListStyles,
  PriceListVisit,
  TilecastWidgetElement,
  emptyState,
  fieldRef,
  optionalBoolean,
} from "@tilecast/widget-kit";

export const MENU_BOARD_DENSITIES = ["comfortable", "compact"] as const;
export type MenuBoardDensity = (typeof MENU_BOARD_DENSITIES)[number];

export interface MenuBoardConfig {
  readonly dataSourceId: string;
  readonly titleField: string;
  readonly descriptionField: string;
  readonly priceField: string;
  readonly categoryField: string;
  readonly heading: string;
  readonly maximumItems: number;
  readonly emptyText: string;
  readonly density: MenuBoardDensity;
  readonly showDividers: boolean;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly accent: string | null;
}

export interface MenuBoardItem {
  readonly id: string;
  readonly values: Readonly<Record<string, WidgetValue>>;
}

export interface MenuBoardData {
  readonly items: readonly MenuBoardItem[];
  readonly fields: Readonly<Record<string, WidgetField>>;
  readonly total: number;
}

export function parseMenuBoardConfig(
  value: unknown,
): ConfigResult<MenuBoardConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = fieldRef(raw["dataSourceId"]);
  if (source === null || source.length > 200)
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  const titleField = fieldRef(raw["titleField"]);
  const descriptionField = fieldRef(raw["descriptionField"]);
  const priceField = fieldRef(raw["priceField"]);
  const categoryField = fieldRef(raw["categoryField"]);
  if (
    titleField === null ||
    descriptionField === null ||
    priceField === null ||
    categoryField === null
  ) {
    return { ok: false, problem: "mapped fields must be field names" };
  }
  const heading = boundText(raw["heading"] ?? "", 120);
  const emptyText = boundText(raw["emptyText"] ?? "", 200);
  const maximumItems = raw["maximumItems"] ?? 12;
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
  if (!MENU_BOARD_DENSITIES.includes(density as never)) {
    return { ok: false, problem: "density is not a Menu Board density" };
  }
  const showDividers = optionalBoolean(raw["showDividers"], true);
  if (showDividers === null) {
    return { ok: false, problem: "showDividers must be a boolean" };
  }
  return {
    ok: true,
    config: {
      dataSourceId: source,
      titleField,
      descriptionField,
      priceField,
      categoryField,
      heading,
      maximumItems,
      emptyText,
      density: density as MenuBoardDensity,
      showDividers,
      // Author colors are optional; an invalid one is ignored, not fatal.
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

export function resolveMenuBoardData(
  config: MenuBoardConfig,
  resources: WidgetResources,
): WidgetResolution<MenuBoardData> {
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
    items: records
      .slice(0, config.maximumItems)
      .map((record) => ({ id: record.id, values: record.values })),
    fields,
    total: records.length,
  });
}

/**
 * Group items into sections by their formatted category text. Sections keep
 * first-appearance order; uncategorized items gather last under no heading.
 * Grouping formats here, in the element, because the category display text
 * depends on the screen locale.
 */
export function groupMenuSections(
  items: readonly MenuBoardItem[],
  fields: Readonly<Record<string, WidgetField>>,
  categoryField: string,
  locale: string,
): MenuBoardSection[] {
  const order: string[] = [];
  const byCategory = new Map<string, MenuBoardItem[]>();
  for (const item of items) {
    const category =
      categoryField === ""
        ? ""
        : formatWidgetValue(item.values[categoryField], fields[categoryField], {
            locale,
          });
    if (!byCategory.has(category)) {
      byCategory.set(category, []);
      order.push(category);
    }
    byCategory.get(category)?.push(item);
  }
  // Uncategorized items read last even when they appear first.
  const named = order.filter((category) => category !== "");
  if (byCategory.has("")) named.push("");
  return named.map((category) => ({
    category,
    items: byCategory.get(category) ?? [],
  }));
}

export interface MenuBoardSection {
  /** Display text of the section, or "" for uncategorized items. */
  readonly category: string;
  readonly items: readonly MenuBoardItem[];
}

export class TilecastMenuBoardWidget extends TilecastWidgetElement<
  MenuBoardConfig,
  MenuBoardData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    priceListStyles,
  ];

  private readonly visit = new PriceListVisit(this);

  protected override visitorView(): Record<string, unknown> {
    return this.visit.view();
  }

  protected override resumeView(view: Record<string, unknown>): void {
    this.visit.resume(view);
  }

  private readonly geometry = new GeometryController(this);
  private readonly fitting = new FitController(this, {
    target: () =>
      this.renderRoot.querySelector<HTMLElement>(
        ".price-list:not([data-scrolls])",
      ),
    minimum: 0.15,
  });

  protected override themeOverrides(config: MenuBoardConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent:
        config.accent ?? priceListAccent(this.context.theme, config.background),
    };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: MenuBoardData | null): TemplateResult {
    if (!data) return html``;
    const locale = this.context.locale;
    const cell = (item: MenuBoardItem, key: string): string => {
      if (key === "") return "";
      return formatWidgetValue(item.values[key], data.fields[key], {
        locale,
      });
    };
    const { config } = this;
    void this.fitting;
    return priceList(
      {
        heading: config.heading,
        compact: config.density === "compact",
        leaders: config.showDividers,
        ...(this.interactive
          ? {
              browse: this.visit.browse(!this.offers("select"), () =>
                this.resetPosition(),
              ),
            }
          : {}),
        sections: groupMenuSections(
          data.items,
          data.fields,
          config.categoryField,
          locale,
        ).map((section) => ({
          title: section.category,
          items: section.items
            .map((item) => ({
              id: item.id,
              title: cell(item, config.titleField),
              description: cell(item, config.descriptionField),
              about: cell(item, config.descriptionField),
              price: cell(item, config.priceField),
            }))
            .filter((item) => item.title || item.description || item.price),
        })),
      },
      this.geometry.size,
    );
  }
}
