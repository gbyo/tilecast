/**
 * What the Widget Explorer lists: which catalog Widgets an author may add,
 * whether each one is available, and how search and categories narrow them.
 * Pure, so the page only renders it.
 */
import type {
  PluginSummary,
  WidgetDefinition,
  WidgetProvider,
} from "@/api/types";
import { describesAuthoring } from "@/components/content/widget-editor/widgetAuthoring";
import {
  widgetCategories,
  widgetCategoryOf,
  type WidgetCategory,
} from "../widgetCategories";
import { galleryPreview, type GalleryPreview } from "./galleryPreviews";

/** Why a listed Widget cannot be added now. */
export type WidgetUnavailable =
  | { readonly kind: "disabled"; readonly reason: string }
  | { readonly kind: "pluginChecking" }
  | { readonly kind: "pluginUnknown" }
  | { readonly kind: "pluginMissing"; readonly pluginId: string };

export interface ExplorerWidget {
  readonly id: WidgetProvider;
  readonly definition: WidgetDefinition;
  readonly category: WidgetCategory;
  /** The plugin or package that owns the Widget; null for Tilecast's own. */
  readonly owner: string | null;
  readonly unavailable: WidgetUnavailable | null;
  readonly preview: GalleryPreview | null;
}

/** The plugin catalog as far as Studio has read it. */
export type PluginCatalogState =
  | { readonly state: "loading" }
  | { readonly state: "error" }
  | { readonly state: "ready"; readonly plugins: readonly PluginSummary[] };

function pluginState(
  pluginId: string,
  catalog: PluginCatalogState,
): WidgetUnavailable | null {
  // The Server rejects a Widget whose plugin is not installed, so until
  // installation is known the Widget stays listed and unavailable.
  if (catalog.state === "loading") return { kind: "pluginChecking" };
  if (catalog.state === "error") return { kind: "pluginUnknown" };
  const plugin = catalog.plugins.find((entry) => entry.id === pluginId);
  return plugin && !plugin.installed
    ? { kind: "pluginMissing", pluginId }
    : null;
}

export function explorerWidgets(
  definitions: readonly WidgetDefinition[],
  catalog: PluginCatalogState,
): ExplorerWidget[] {
  const plugins = catalog.state === "ready" ? catalog.plugins : [];
  return definitions.flatMap((definition) => {
    // A superseded Widget stays editable for saved content only.
    if (definition.deprecation?.deprecated) return [];
    const disabled = definition.availability?.enabled === false;
    // A type that cannot describe itself to the editor would only open as
    // unavailable. A disabled type stays listed with its reason.
    if (!disabled && !describesAuthoring(definition)) return [];
    const source = definition.source;
    const ownerId =
      source?.kind === "plugin"
        ? source.pluginId
        : source?.kind === "package"
          ? source.packageId
          : null;
    const unavailable: WidgetUnavailable | null = disabled
      ? { kind: "disabled", reason: definition.availability?.reason ?? "" }
      : source?.kind === "plugin"
        ? pluginState(source.pluginId, catalog)
        : null;
    return [
      {
        id: definition.id,
        definition,
        category: widgetCategoryOf(definition),
        owner:
          ownerId &&
          (plugins.find((entry) => entry.id === ownerId)?.name ?? ownerId),
        unavailable,
        preview: galleryPreview(definition),
      },
    ];
  });
}

/** Widgets whose name, description, keywords, or owner contain every word. */
export function searchWidgets(
  widgets: readonly ExplorerWidget[],
  query: string,
): ExplorerWidget[] {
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
export function inCatalogOrder(
  widgets: readonly ExplorerWidget[],
): ExplorerWidget[] {
  return widgetCategories.flatMap((category) =>
    widgets.filter((widget) => widget.category === category),
  );
}

/** Shows another service's page, so there is no sample of it to picture. */
export function isIntegration(widget: ExplorerWidget): boolean {
  return widget.definition.runtime === "web";
}

export function isWidgetCategory(
  value: string | null,
): value is WidgetCategory {
  return widgetCategories.some((category) => category === value);
}
