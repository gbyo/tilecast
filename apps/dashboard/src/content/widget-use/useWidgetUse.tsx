import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Asset } from "@/api/types";
import { useCapabilities } from "@/auth/capabilities";
import type { StudioAction } from "@/components/studio/ActionMenu";
import { AssignWidgetDialog } from "./AssignWidgetDialog";
import { ShowWidgetNowDialog } from "./ShowWidgetNowDialog";

/**
 * Show now and Assign to screen for saved Widgets: the menu commands the
 * account may use, and the dialog they open.
 */
export function useWidgetUse(): {
  actionsFor: (asset: Asset, disabled?: boolean) => StudioAction[];
  assign: ((asset: Asset) => void) | null;
  dialog: ReactNode;
} {
  const { t } = useTranslation("content");
  const { can } = useCapabilities();
  const [open, setOpen] = useState<{
    kind: "show" | "assign";
    asset: Asset;
  }>();
  const close = () => setOpen(undefined);
  const allowed = can("screen.assign") && can("screen.read");
  const canAssign = allowed && can("playlist.read");
  const assign = canAssign
    ? (asset: Asset) => setOpen({ kind: "assign", asset })
    : null;
  return {
    actionsFor: (asset, disabled = false) => [
      ...(allowed
        ? [
            {
              id: "show-now",
              label: t("widgets.use.showNow"),
              icon: "play",
              disabled,
              onSelect: () => setOpen({ kind: "show", asset }),
            },
          ]
        : []),
      ...(assign
        ? [
            {
              id: "assign",
              label: t("widgets.use.assign"),
              icon: "screens",
              disabled,
              onSelect: () => assign(asset),
            },
          ]
        : []),
    ],
    assign,
    dialog:
      open?.kind === "show" ? (
        <ShowWidgetNowDialog asset={open.asset} onClose={close} />
      ) : open?.kind === "assign" ? (
        <AssignWidgetDialog asset={open.asset} onClose={close} />
      ) : null,
  };
}
