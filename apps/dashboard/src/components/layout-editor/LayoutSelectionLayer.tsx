import type { PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { LayoutPlacement } from "../../api/types";
import { Button } from "../ui/button";

/** Editor chrome lives above, and outside, the clipped artwork canvas. */
export function LayoutSelectionLayer({
  items,
  onResize,
}: {
  items: LayoutPlacement[];
  onResize: (event: PointerEvent, item: LayoutPlacement) => void;
}) {
  const { t } = useTranslation("layouts");
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {items
        .filter((item) => item.visible)
        .map((item) => (
          <div
            key={item.id}
            className="layout-selection-outline"
            data-locked={item.locked || undefined}
            style={{
              left: item.x,
              top: item.y,
              width: item.width,
              height: item.height,
            }}
          >
            {!item.locked && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="layout-resize-handle"
                aria-label={t("editor.resizeLabel")}
                onPointerDown={(event) => onResize(event, item)}
              />
            )}
          </div>
        ))}
    </div>
  );
}
