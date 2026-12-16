import { FeedsSection } from "@tilecast/catalog/plugins";
import type { PluginDetailViewModel } from "./detailView";

/** The Data Sources an included plugin's feeds create, before install. */
export function FeedReviewSection({ view }: { view: PluginDetailViewModel }) {
  return <FeedsSection feeds={view.plugin?.feeds ?? []} />;
}
