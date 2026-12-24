import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useCapabilities } from "@/auth/capabilities";
import type { ExplorerWidget } from "./widgetExplorerModel";

/** Why the Widget cannot be added, with the way to its plugin when there is one. */
function WidgetUnavailableReason({ widget }: { widget: ExplorerWidget }) {
  const { t } = useTranslation("content");
  const { can } = useCapabilities();
  const { unavailable } = widget;
  if (!unavailable) return null;
  const name = widget.owner ?? "";
  const text =
    unavailable.kind === "disabled"
      ? unavailable.reason || t("widgets.gallery.unavailable")
      : unavailable.kind === "pluginChecking"
        ? t("widgets.gallery.pluginChecking", { name })
        : unavailable.kind === "pluginUnknown"
          ? t("widgets.gallery.pluginUnknown", { name })
          : t("widgets.gallery.requiresPlugin", { name });
  return (
    <>
      {text}
      {unavailable.kind === "pluginMissing" && can("plugins.use") && (
        <>
          {" · "}
          <Link
            to={`/plugins/store/${encodeURIComponent(unavailable.pluginId)}`}
            className="font-medium text-foreground underline underline-offset-4"
          >
            {t("widgets.gallery.viewPlugin")}
          </Link>
        </>
      )}
    </>
  );
}

/** What an unavailable Widget's card says; nothing for an available one. */
export function unavailableReason(widget: ExplorerWidget) {
  return widget.unavailable ? (
    <WidgetUnavailableReason widget={widget} />
  ) : undefined;
}
