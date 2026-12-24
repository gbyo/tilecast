/**
 * Square Menu: menu items by category with prices, pictures, and sold-out
 * items, from the Square Menu Board feed.
 *
 * Operator choices from the feed page arrive as ordinary values: a sign
 * label replaces the name, the sign order sorts the items, and an item
 * with "Show on signs" off is left out. Prices and availability are always
 * Square's. A dataset past its staleAt shows a quiet notice, so a screen
 * that lost its connection does not present old prices as current.
 */
import { html, type TemplateResult } from "lit";
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetRecord,
  type WidgetResources,
  type WidgetResolution,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  boundText,
  ClockController,
  FitController,
  GeometryController,
  MAX_PRICE_LIST_PHOTOS,
  priceList,
  priceListAccent,
  priceListStyles,
  PriceListVisit,
  type PriceListPhoto,
  TilecastWidgetElement,
  emptyState,
} from "@tilecast/widget-kit";

export interface MenuConfig {
  readonly dataSourceId: string;
  readonly nameField: string;
  readonly labelField: string;
  readonly descriptionField: string;
  readonly categoryField: string;
  readonly priceField: string;
  readonly currencyField: string;
  readonly availableField: string;
  readonly visibleField: string;
  readonly orderField: string;
  readonly imageField: string;
  readonly heading: string;
  readonly unavailableLabel: string;
  readonly showDescriptions: boolean;
  readonly showImages: boolean;
  readonly maximumItems: number;
  readonly accent: string | null;
}

export interface MenuItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly price: number | null;
  readonly currency: string;
  readonly available: boolean;
  readonly image: string | null;
}

export interface MenuSection {
  readonly title: string;
  readonly items: readonly MenuItem[];
}

export interface MenuData {
  readonly sections: readonly MenuSection[];
  readonly staleAtMs: number | null;
  readonly usingCachedData: boolean;
}

const text = (value: unknown, fallback: string, maximum: number) =>
  typeof value === "string" ? boundText(value, maximum) : fallback;

export function parseMenuConfig(value: unknown): ConfigResult<MenuConfig> {
  if (value === null || typeof value !== "object") {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const maximum =
    typeof raw.maximumItems === "number" ? Math.trunc(raw.maximumItems) : 60;
  return {
    ok: true,
    config: {
      dataSourceId: text(raw.dataSourceId, "", 80),
      nameField: text(raw.nameField, "name", 80),
      labelField: text(raw.labelField, "shortLabel", 80),
      descriptionField: text(raw.descriptionField, "description", 80),
      categoryField: text(raw.categoryField, "category", 80),
      priceField: text(raw.priceField, "price", 80),
      currencyField: text(raw.currencyField, "currency", 80),
      availableField: text(raw.availableField, "available", 80),
      visibleField: text(raw.visibleField, "visible", 80),
      orderField: text(raw.orderField, "order", 80),
      imageField: text(raw.imageField, "photo", 80),
      heading: text(raw.heading, "", 80),
      unavailableLabel:
        text(raw.unavailableLabel, "Sold out", 40) || "Sold out",
      showDescriptions: raw.showDescriptions === true,
      showImages: raw.showImages !== false,
      maximumItems: Math.min(
        100,
        Math.max(1, Number.isFinite(maximum) ? maximum : 60),
      ),
      accent:
        typeof raw.accent === "string" && raw.accent !== ""
          ? parseHexColor(raw.accent)
          : null,
    },
  };
}

const textOf = (value: WidgetValue | undefined) =>
  typeof value?.text === "string" ? value.text : "";
const numberOf = (value: WidgetValue | undefined): number | null =>
  typeof value?.number === "number"
    ? value.number
    : typeof value?.integer === "number"
      ? value.integer
      : null;

function item(
  config: MenuConfig,
  record: WidgetRecord,
  resources: WidgetResources,
): MenuItem {
  const values = record.values;
  const asset = values[config.imageField]?.assetId;
  return {
    id: record.id,
    name: boundText(
      textOf(values[config.labelField]) || textOf(values[config.nameField]),
      80,
    ),
    description: boundText(textOf(values[config.descriptionField]), 600),
    price: numberOf(values[config.priceField]),
    currency: textOf(values[config.currencyField]).toUpperCase(),
    available: values[config.availableField]?.boolean !== false,
    image:
      config.showImages && typeof asset === "string"
        ? resources.mediaForAsset(asset)
        : null,
  };
}

export function resolveMenuData(
  config: MenuConfig,
  resources: WidgetResources,
): WidgetResolution<MenuData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const records = (dataset.records ?? [])
    .filter(
      (record) =>
        record.values[config.visibleField]?.boolean !== false &&
        textOf(record.values[config.nameField]) !== "",
    )
    .map((record, index) => ({
      record,
      order: numberOf(record.values[config.orderField]) ?? index,
    }))
    .sort((a, b) => a.order - b.order)
    .slice(0, config.maximumItems);
  if (records.length === 0) return empty("no_records");
  const sections: { title: string; items: MenuItem[] }[] = [];
  for (const { record } of records) {
    const title = boundText(textOf(record.values[config.categoryField]), 60);
    let section = sections.find((candidate) => candidate.title === title);
    if (!section) {
      section = { title, items: [] };
      sections.push(section);
    }
    section.items.push(item(config, record, resources));
  }
  const staleAt = dataset.cache.staleAt
    ? Date.parse(dataset.cache.staleAt)
    : Number.NaN;
  return ready({
    sections,
    staleAtMs: Number.isFinite(staleAt) ? staleAt : null,
    usingCachedData: dataset.cache.usingCachedData || dataset.cache.unavailable,
  });
}

/** A price in the item's currency, or the bare number without one. */
export function formatPrice(
  price: number,
  currency: string,
  locale: string,
): string {
  try {
    return new Intl.NumberFormat(
      locale,
      currency.length === 3
        ? { style: "currency", currency }
        : { minimumFractionDigits: 2 },
    ).format(price);
  } catch {
    return price.toFixed(2);
  }
}

/**
 * The pictures beside the list: the first of each section, then the rest in
 * menu order. A sold-out item is not advertised.
 */
export function menuPhotos(sections: readonly MenuSection[]): PriceListPhoto[] {
  const pictured = sections.map((section) =>
    section.items.filter((item) => item.available && item.image !== null),
  );
  return [
    ...pictured.flatMap((items) => items.slice(0, 1)),
    ...pictured.flatMap((items) => items.slice(1)),
  ]
    .slice(0, MAX_PRICE_LIST_PHOTOS)
    .map((item) => ({ url: item.image!, caption: item.name }));
}

export class TilecastMenuWidget extends TilecastWidgetElement<
  MenuConfig,
  MenuData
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

  // Wake exactly when the data turns stale, so a menu mounted while fresh
  // says its prices may be out of date even when no new data arrives.
  private readonly ticks = new ClockController(this, {
    granularity: () => "minute",
    nextBoundary: () => this.data?.staleAtMs ?? null,
    key: (now) => String(this.isStale(now)),
  });

  private isStale(now: number): boolean {
    const data = this.data;
    if (!data) return false;
    return (
      data.usingCachedData || (data.staleAtMs !== null && now >= data.staleAtMs)
    );
  }

  protected override themeOverrides(config: MenuConfig) {
    return {
      background: null,
      foreground: null,
      accent: config.accent ?? priceListAccent(this.context.theme, null),
    };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (reason === "no_source")
      return emptyState({ title: this.config?.heading || "Menu" });
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: MenuData | null): TemplateResult {
    if (!data) return html``;
    void this.ticks;
    void this.fitting;
    const { config } = this;
    return priceList(
      {
        heading: config.heading,
        photos: menuPhotos(data.sections),
        ...(this.interactive
          ? {
              browse: this.visit.browse(!this.offers("select"), () =>
                this.resetPosition(),
              ),
            }
          : {}),
        note: this.isStale(this.context.clock.now())
          ? "Prices may be out of date."
          : "",
        sections: data.sections.map((section) => ({
          title: section.title,
          items: section.items.map((item) => ({
            id: item.id,
            title: item.name,
            about: item.description,
            image: item.image,
            description: config.showDescriptions ? item.description : "",
            price:
              item.price === null
                ? ""
                : formatPrice(item.price, item.currency, this.context.locale),
            unavailable: item.available ? "" : config.unavailableLabel,
          })),
        })),
      },
      this.geometry.size,
    );
  }
}
