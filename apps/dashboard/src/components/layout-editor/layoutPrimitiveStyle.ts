import type { CSSProperties } from "react";
import {
  layoutShapeCss,
  layoutTextCss,
} from "@tilecast/player-runtime/layout-primitive";
import {
  layoutFill,
  placementEffectCss,
} from "@tilecast/player-runtime/layout-effects";
import type { LayoutPlacement, LayoutPrimitive } from "../../api/types";
import { layoutFontStack } from "../../layoutFonts";

/** The size of one canvas unit in a preview that is `canvasWidth` units wide. */
export const canvasUnit = (canvasWidth: number) =>
  ({ "--tc-canvas-unit": `calc(100cqw / ${canvasWidth})` }) as CSSProperties;

/** Outside a scaled preview, one canvas unit is one pixel. */
export const canvasLength = (units: number) =>
  `calc(${units} * var(--tc-canvas-unit, 1px))`;

/** The same look that the Player Runtime gives this text. */
export function layoutTextStyle(primitive: LayoutPrimitive): {
  box: CSSProperties;
  text: CSSProperties;
} {
  const { box, text } = layoutTextCss(
    {
      color: primitive.color,
      background: layoutFill(
        primitive.backgroundColor ?? "#00000000",
        primitive.backgroundGradient,
      ),
      fontSize: primitive.fontSize,
      fontWeight: primitive.fontWeight,
      italic: primitive.italic,
      align: primitive.textAlign,
      verticalAlign: primitive.verticalAlign,
      lineHeight: primitive.lineHeight,
      letterSpacing: primitive.letterSpacing,
      maxLines: primitive.maximumLines,
      padding: primitive.padding,
      radius: primitive.cornerRadius,
      borderWidth: primitive.borderWidth,
      borderColor: primitive.borderColor,
    },
    canvasLength,
  );
  return {
    box,
    text: {
      ...text,
      fontFamily: layoutFontStack(primitive.fontFamily, primitive.fontId),
    },
  };
}

export function layoutShapeStyle(primitive: LayoutPrimitive): CSSProperties {
  return layoutShapeCss(
    primitive.kind === "circle" || primitive.kind === "line"
      ? primitive.kind
      : "rectangle",
    {
      fill: layoutFill(
        primitive.fillColor ?? "#00000000",
        primitive.fillGradient,
      ),
      stroke: primitive.strokeColor,
      strokeWidth: primitive.strokeWidth,
      radius: primitive.cornerRadius,
    },
    canvasLength,
  );
}

/** The rotation and the shadow, as the Player Runtime draws them. */
export function placementEffectStyle(
  item: LayoutPlacement,
  imageContent: boolean,
): CSSProperties {
  const style = placementEffectCss(
    item,
    item.type === "primitive" || imageContent,
    canvasLength,
  );
  const radius = item.playback?.cornerRadius;
  return style.boxShadow && radius
    ? { ...style, borderRadius: canvasLength(radius) }
    : style;
}
