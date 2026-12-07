import type { PluginCard } from "@tilecast/catalog/plugin-model";
import type { PluginStoreEntry } from "../api/types";

/**
 * One plugin-store entry as a card, normalized across the included,
 * marketplace, and custom sources so one card renders them all.
 * Source-specific knowledge stops here: the card never inspects which source
 * an entry came from. An entry without any detail block has nothing to show.
 */
export function storeCardView(entry: PluginStoreEntry): PluginCard | null {
  const { plugin, included, marketplace, custom } = entry;
  const external = marketplace ?? custom;
  if (!plugin && !external) return null;

  return {
    packageId: entry.packageId,
    to: `/plugins/store/${encodeURIComponent(entry.packageId)}`,
    name: plugin?.name ?? external?.name ?? entry.packageId,
    description: plugin?.description ?? external?.description ?? "",
    publisher: plugin ? included?.publisherName : external?.publisherName,
    source: entry.source,
    pluginId: plugin?.id,
    iconUrl: plugin
      ? included?.artwork?.iconUrl
      : marketplace?.artwork?.iconUrl,
    categories: plugin ? [plugin.category] : (marketplace?.categories ?? []),
    installed: plugin?.installed ?? external?.installed ?? false,
    updateAvailable: marketplace?.updateAvailable ?? false,
    compatible: external?.compatible ?? true,
    featured: marketplace?.featured ?? false,
  };
}
