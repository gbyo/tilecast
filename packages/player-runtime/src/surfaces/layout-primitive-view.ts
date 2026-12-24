import { registerFontFaces } from "../compat/font-faces";
import type { AnyNode } from "../compat/render-tree-dom";
import {
  fitLayoutText,
  layoutShapeCss,
  layoutTextCss,
  type LayoutShapeAppearance,
  type LayoutTextAppearance,
} from "../views/layout-primitive";

export interface LayoutPrimitiveView {
  element: HTMLElement;
  /** Holds the words, for text. */
  text?: HTMLElement;
  /** Fits auto-fit text again after its box, scale or font changes. */
  fit(): void;
}

/** `--tc-layout-scale` is the size of the canvas on this screen. */
export const screenLength = (canvasUnits: number) =>
  `calc(${canvasUnits}px * var(--tc-layout-scale, 1))`;

/** Text or a shape of the Layout itself, or null for any other node. */
export function buildLayoutPrimitive(
  node: AnyNode,
): LayoutPrimitiveView | null {
  if (node["placement"] !== true) return null;
  const element = document.createElement("div");
  if (node.t === "shape") {
    Object.assign(
      element.style,
      layoutShapeCss(
        node["shape"] as "rectangle" | "circle" | "line",
        node["style"] as LayoutShapeAppearance,
        screenLength,
      ),
    );
    return { element, fit: () => undefined };
  }
  if (node.t !== "text") return null;
  const style = node["style"] as LayoutTextAppearance & {
    autoFit?: boolean;
    minFontSize?: number;
    fontFaces?: unknown[];
  };
  const css = layoutTextCss(style, screenLength);
  const text = document.createElement("div");
  const words = document.createElement("span");
  words.textContent = String(node["value"] ?? "");
  text.appendChild(words);
  Object.assign(element.style, css.box);
  Object.assign(text.style, css.text);
  element.appendChild(text);
  const fit = () => {
    if (style.autoFit && text.isConnected)
      fitLayoutText(
        text,
        { base: style.fontSize ?? 48, minimum: style.minFontSize ?? 8 },
        screenLength,
      );
  };
  // Library faces load after the first measurement.
  if (style.fontFaces?.length)
    void registerFontFaces(style.fontFaces).then(fit);
  return { element, text, fit };
}
