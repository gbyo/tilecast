import type {
  LayoutDocument,
  LayoutPlacement,
  LayoutPrimitive,
} from "../../api/types";

import { keepOnCanvas } from "./placementGeometry";

const round = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** About how many lines the text fills. A bound text counts as one line. */
function lineCount(primitive: LayoutPrimitive, width: number): number {
  if (primitive.binding || !primitive.text) return 1;
  const inner = Math.max(1, width - 2 * (primitive.padding ?? 0));
  const perLine = Math.max(
    1,
    Math.floor(inner / ((primitive.fontSize ?? 48) * 0.55)),
  );
  const lines = primitive.text
    .split("\n")
    .reduce(
      (total, line) => total + Math.max(1, Math.ceil(line.length / perLine)),
      0,
    );
  return Math.min(lines, primitive.maximumLines ?? 4);
}

/**
 * Text follows the width of its box, which keeps its line breaks. When the box
 * gets too short for those lines, the text follows the height instead.
 */
function textScale(
  item: LayoutPlacement,
  primitive: LayoutPrimitive,
  scaleX: number,
  height: number,
): number {
  const needed =
    lineCount(primitive, item.width) *
      (primitive.fontSize ?? 48) *
      (primitive.lineHeight ?? 1.2) +
    2 * (primitive.padding ?? 0);
  // Text that already overflowed keeps its proportion to the box.
  return Math.min(scaleX, height / Math.min(needed, item.height));
}

/**
 * Changes the canvas size and keeps every placement in its relative position.
 * Sizes that a canvas of another shape would distort, such as circles, borders
 * and corners, follow the area of the canvas, so a change back restores them.
 */
export function rescaleLayout(
  document: LayoutDocument,
  width: number,
  height: number,
): void {
  const { canvas } = document;
  const scaleX = width / canvas.width;
  const scaleY = height / canvas.height;
  if (scaleX === 1 && scaleY === 1) return;
  const areaScale = Math.sqrt(scaleX * scaleY);
  canvas.width = width;
  canvas.height = height;
  for (const item of document.placements) {
    const before = { ...item };
    item.width = item.width * scaleX;
    item.height = item.height * scaleY;
    const primitive = item.primitive;
    if (primitive?.kind === "circle") {
      const limit = Math.min(
        areaScale,
        width / before.width,
        height / before.height,
      );
      item.width = before.width * limit;
      item.height = before.height * limit;
    }
    item.width = round(item.width);
    item.height = round(item.height);
    item.x = (before.x + before.width / 2) * scaleX - item.width / 2;
    item.y = (before.y + before.height / 2) * scaleY - item.height / 2;
    keepOnCanvas(item, canvas);
    item.x = round(item.x);
    item.y = round(item.y);
    if (item.shadow)
      for (const [key, min] of [
        ["x", -200],
        ["y", -200],
        ["blur", 0],
      ] as const)
        item.shadow[key] = round(clamp(item.shadow[key] * areaScale, min, 200));
    if (item.playback?.cornerRadius)
      item.playback.cornerRadius = round(
        clamp(item.playback.cornerRadius * areaScale, 0, 1000),
      );
    if (!primitive) continue;
    const scale =
      primitive.kind === "text"
        ? textScale(before, primitive, scaleX, item.height)
        : areaScale;
    const resize = <
      K extends
        | "fontSize"
        | "minimumFontSize"
        | "padding"
        | "letterSpacing"
        | "borderWidth"
        | "strokeWidth"
        | "cornerRadius",
    >(
      key: K,
      min: number,
      max: number,
      by = scale,
      /** The size that a screen draws when the Layout stores none. */
      drawn?: number,
    ) => {
      const value = primitive[key] ?? drawn;
      if (!value) return;
      const next = round(clamp(value * by, min, max));
      if (primitive[key] !== undefined || next !== drawn) primitive[key] = next;
    };
    const text = primitive.kind === "text";
    // The limits are the ones of the Layout schema.
    resize("fontSize", 8, 600, scale, text ? 48 : undefined);
    resize(
      "minimumFontSize",
      8,
      300,
      scale,
      text && primitive.autoFit ? 8 : undefined,
    );
    resize("padding", 0, 300);
    resize("letterSpacing", 0, 40);
    resize("borderWidth", 0, 100, areaScale);
    resize(
      "strokeWidth",
      0,
      100,
      areaScale,
      primitive.kind === "line" ? 1 : undefined,
    );
    resize("cornerRadius", 0, 1000, areaScale);
  }
}
