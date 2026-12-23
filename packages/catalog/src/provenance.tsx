import { useTranslation } from "react-i18next";
import { Badge } from "@tilecast/ui/badge";
import { pluginSourceLabel } from "./plugin-model";

/**
 * Where a plugin comes from, as text and not color alone. Unknown source
 * kinds render their raw identifier so a newer server never blanks the label.
 */
export function PluginSourceBadge({ source }: { source: { kind: string } }) {
  const { t } = useTranslation("plugins");
  return <Badge variant="outline">{pluginSourceLabel(source.kind, t)}</Badge>;
}
