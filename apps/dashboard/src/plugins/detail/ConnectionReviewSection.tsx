import { ConnectionsSection } from "@tilecast/catalog/plugins";
import { useFormatLocale } from "../../i18n";
import type { PluginDetailViewModel } from "./detailView";

/** What an included plugin's connections make possible, before install. */
export function ConnectionReviewSection({
  view,
}: {
  view: PluginDetailViewModel;
}) {
  const locale = useFormatLocale();
  return (
    <ConnectionsSection
      connections={view.plugin?.connections ?? []}
      locale={locale}
    />
  );
}
