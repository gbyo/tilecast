import { useLayoutEffect, useRef, type ReactNode } from "react";
import { fitLayoutText } from "@tilecast/player-runtime/layout-primitive";
import type { LayoutPlacement, LayoutPrimitive } from "../../api/types";
import { canvasLength, layoutTextStyle } from "./layoutPrimitiveStyle";

/** The text of a Layout, drawn and fitted as the Player does. */
export function LayoutText({
  item,
  primitive,
  editing = false,
  children,
}: {
  item: Pick<LayoutPlacement, "id" | "width" | "height">;
  primitive: LayoutPrimitive;
  /** The text editor on the canvas shows the words instead. */
  editing?: boolean;
  children: ReactNode;
}) {
  const text = useRef<HTMLDivElement>(null);
  const style = layoutTextStyle(primitive);
  const { autoFit, fontSize = 48, minimumFontSize = 8 } = primitive;
  const look = JSON.stringify(style);
  useLayoutEffect(() => {
    const element = text.current;
    if (!element || !autoFit) return;
    const fit = () =>
      fitLayoutText(
        element,
        { base: fontSize, minimum: minimumFontSize },
        canvasLength,
      );
    fit();
    // Bound values arrive later, and a font can load after the first fit.
    const changes = new MutationObserver(fit);
    changes.observe(element, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    const fonts = window.document.fonts as FontFaceSet | undefined;
    fonts?.addEventListener?.("loadingdone", fit);
    return () => {
      changes.disconnect();
      fonts?.removeEventListener?.("loadingdone", fit);
      // React owns this style again when auto-fit turns off.
      element.style.fontSize = canvasLength(fontSize);
    };
  }, [autoFit, fontSize, minimumFontSize, look, item.width, item.height]);
  return (
    <div className="layout-text-primitive" style={style.box}>
      <div
        ref={text}
        data-layout-text={item.id}
        style={editing ? { ...style.text, visibility: "hidden" } : style.text}
      >
        {/* An entrance that plays word by word covers this element. */}
        <span>{children}</span>
      </div>
    </div>
  );
}
