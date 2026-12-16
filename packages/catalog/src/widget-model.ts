/**
 * What the Widget gallery shows, and how search and categories narrow it.
 * Studio fills these from its Server's catalog and the public website from
 * the repository. Pure.
 */
import type { TFunction } from "i18next";

export interface GalleryPreview {
  readonly src: string;
  readonly srcSet?: string;
  readonly width: number;
  readonly height: number;
}

/** The parts of a Widget definition a gallery shows. */
export interface WidgetSummary {
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly icon: string;
  readonly runtime: "native" | "web";
  readonly keywords?: readonly string[];
}

export interface WidgetListing {
  readonly id: string;
  readonly definition: WidgetSummary;
  readonly category: WidgetCategory;
  /** The plugin or package that owns the Widget; null for Tilecast's own. */
  readonly owner: string | null;
  readonly preview: GalleryPreview | null;
}

/**
 * How the Widget catalog is grouped for people. The creation gallery and the
 * Widgets library filter share this so a Widget type sits under the same
 * heading in both places.
 *
 * The visual catalog comes first, grouped by purpose; every Web Integration
 * (runtime "web") shows remote content and sits apart from it
 * (docs/widgets-v2-catalog.md §7).
 */
export const widgetCategories = [
  "Essentials",
  "Information",
  "Data display",
  "Integrations",
] as const;

export type WidgetCategory = (typeof widgetCategories)[number];

export function widgetCategoryOf(
  definition: Pick<WidgetSummary, "runtime" | "category">,
): WidgetCategory {
  if (definition.runtime === "web") return "Integrations";
  const known = widgetCategories.find((name) => name === definition.category);
  return known ?? "Data display";
}

export function widgetCategoryLabel(
  t: TFunction<["content", "common"], undefined>,
  name: string,
): string {
  switch (name) {
    case "All":
      return t("widgets.gallery.categories.all");
    case "Essentials":
      return t("widgets.gallery.categories.essentials");
    case "Information":
      return t("widgets.gallery.categories.information");
    case "Data display":
      return t("widgets.gallery.categories.dataDisplay");
    case "Integrations":
      return t("widgets.gallery.categories.integrations");
    default:
      return name;
  }
}

export const ALL_WIDGETS = "All";
export type WidgetCategoryFilter = WidgetCategory | typeof ALL_WIDGETS;
export const widgetCategoryFilters: readonly WidgetCategoryFilter[] = [
  ALL_WIDGETS,
  ...widgetCategories,
];

/** Widgets whose name, description, keywords, or owner contain every word. */
export function searchWidgets<T extends WidgetListing>(
  widgets: readonly T[],
  query: string,
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return widgets.filter(({ definition, category, owner }) => {
    const text = [
      definition.name,
      definition.description,
      definition.category,
      category,
      owner ?? "",
      ...(definition.keywords ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Widgets grouped by category, in the order categories are listed. */
export function inCatalogOrder<T extends WidgetListing>(
  widgets: readonly T[],
): T[] {
  return widgetCategories.flatMap((category) =>
    widgets.filter((widget) => widget.category === category),
  );
}

/** Shows another service's page, so there is no sample of it to picture. */
export function isIntegration(widget: WidgetListing): boolean {
  return widget.definition.runtime === "web";
}

export function isWidgetCategory(
  value: string | null,
): value is WidgetCategory {
  return widgetCategories.some((category) => category === value);
}
