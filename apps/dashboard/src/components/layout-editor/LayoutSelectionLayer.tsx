import type { PointerEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { LayoutPlacement } from "../../api/types";
import { Button } from "../ui/button";
import {
  canRotate,
  NO_GUIDES,
  type ResizeHandle,
  type SnapGuides,
} from "./placementGeometry";

const EDGES = ["n", "e", "s", "w"] as const;
const CORNERS = ["ne", "sw", "nw"] as const;

/** Editor chrome lives above, and outside, the clipped artwork canvas. */
export function LayoutSelectionLayer({
  items,
  guides = NO_GUIDES,
  onResize,
  onRotate,
  children,
}: {
  items: LayoutPlacement[];
  guides?: SnapGuides;
  onResize: (
    event: PointerEvent,
    item: LayoutPlacement,
    handle: ResizeHandle,
  ) => void;
  onRotate?: (event: PointerEvent, item: LayoutPlacement) => void;
  children?: ReactNode;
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
              transform: item.rotation
                ? `rotate(${item.rotation}deg)`
                : undefined,
            }}
          >
            {!item.locked && (
              <>
                {onRotate && items.length === 1 && canRotate(item) && (
                  // The rotation field serves the keyboard.
                  <span
                    aria-hidden="true"
                    className="layout-rotate-handle"
                    title={t("effects.rotateHandle")}
                    onPointerDown={(event) => onRotate(event, item)}
                  />
                )}
                {/* Pointer targets only: the size fields serve the keyboard. */}
                {[...EDGES, ...CORNERS].map((handle) => (
                  <span
                    key={handle}
                    aria-hidden="true"
                    className={
                      handle.length === 1
                        ? "layout-resize-edge"
                        : "layout-resize-handle"
                    }
                    data-handle={handle}
                    onPointerDown={(event) => onResize(event, item, handle)}
                  />
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="layout-resize-handle"
                  data-handle="se"
                  aria-label={t("editor.resizeLabel")}
                  onPointerDown={(event) => onResize(event, item, "se")}
                />
              </>
            )}
          </div>
        ))}
      {guides.lines.map((line) => (
        <span
          key={`${line.axis}-${line.at}`}
          className="layout-guide"
          data-axis={line.axis}
          style={{
            [line.axis === "x" ? "left" : "top"]: line.at,
            [line.axis === "x" ? "top" : "left"]: line.from,
            [line.axis === "x" ? "height" : "width"]: line.to - line.from,
          }}
        />
      ))}
      {guides.gaps.map((gap) => (
        <span
          key={`gap-${gap.axis}-${gap.from}`}
          className="layout-gap-guide"
          data-axis={gap.axis}
          style={{
            [gap.axis === "x" ? "left" : "top"]: gap.from,
            [gap.axis === "x" ? "top" : "left"]: gap.at,
            [gap.axis === "x" ? "width" : "height"]: gap.to - gap.from,
          }}
        />
      ))}
      {children}
    </div>
  );
}
