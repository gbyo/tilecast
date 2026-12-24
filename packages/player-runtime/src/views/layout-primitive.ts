/**
 * How the text and shapes of a Layout look. The Runtime and the Studio canvas
 * both draw with these rules, so an author sees what a screen shows.
 *
 * Every length is in canvas units. The caller converts it: the Runtime to the
 * size of the screen, and Studio to the size of its canvas.
 */
export type CanvasLength = (canvasUnits: number) => string;
export type PrimitiveCss = Record<string, string>;

export interface LayoutTextAppearance {
  color?: string;
  background?: string;
  fontSize?: number;
  fontWeight?: number;
  italic?: boolean;
  fontFamily?: string;
  align?: "left" | "center" | "right";
  verticalAlign?: "top" | "center" | "bottom";
  lineHeight?: number;
  letterSpacing?: number;
  maxLines?: number;
  padding?: number;
  radius?: number;
  borderWidth?: number;
  borderColor?: string;
}

export interface LayoutShapeAppearance {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  radius?: number;
}

/** Any other stored value centers the text. */
const JUSTIFY: Readonly<Record<string, string>> = {
  top: "flex-start",
  bottom: "flex-end",
};

function border(
  width: number | undefined,
  color: string | undefined,
  length: CanvasLength,
): string {
  return width && width > 0
    ? `${length(width)} solid ${color ?? "transparent"}`
    : "none";
}

/**
 * With tight line spacing, accents and descenders reach past the first and the
 * last line. This room keeps them from being cut off and moves nothing. Below
 * the last line it is small, so the line that `maxLines` cuts does not show.
 */
const GLYPH_ROOM = { above: "0.2em", below: "0.12em" };

/** The box fills its placement. The text sits in it at the chosen height. */
export function layoutTextCss(
  style: LayoutTextAppearance,
  length: CanvasLength,
): { box: PrimitiveCss; text: PrimitiveCss } {
  return {
    box: {
      display: "flex",
      flexDirection: "column",
      justifyContent: JUSTIFY[style.verticalAlign ?? "center"] ?? "center",
      boxSizing: "border-box",
      width: "100%",
      height: "100%",
      overflow: "hidden",
      background: style.background ?? "transparent",
      padding: length(style.padding ?? 0),
      border: border(style.borderWidth, style.borderColor, length),
      borderRadius: length(style.radius ?? 0),
    },
    text: {
      // Clamps to the maximum number of lines.
      display: "-webkit-box",
      WebkitBoxOrient: "vertical",
      WebkitLineClamp: String(style.maxLines || 4),
      flexShrink: "0",
      overflow: "hidden",
      paddingTop: GLYPH_ROOM.above,
      paddingBottom: GLYPH_ROOM.below,
      marginTop: `-${GLYPH_ROOM.above}`,
      marginBottom: `-${GLYPH_ROOM.below}`,
      overflowWrap: "anywhere",
      whiteSpace: "pre-wrap",
      color: style.color ?? "#FFFFFF",
      fontFamily: style.fontFamily
        ? `${style.fontFamily}, system-ui, sans-serif`
        : "inherit",
      fontSize: length(style.fontSize ?? 48),
      fontWeight: String(style.fontWeight ?? 400),
      fontStyle: style.italic ? "italic" : "normal",
      lineHeight: String(style.lineHeight ?? 1.2),
      letterSpacing: length(style.letterSpacing ?? 0),
      textAlign: style.align ?? "left",
    },
  };
}

export function layoutShapeCss(
  shape: "rectangle" | "circle" | "line",
  style: LayoutShapeAppearance,
  length: CanvasLength,
): PrimitiveCss {
  if (shape === "line")
    return {
      position: "absolute",
      top: "50%",
      left: "0",
      right: "0",
      transform: "translateY(-50%)",
      height: length(Math.max(1, style.strokeWidth ?? 1)),
      background: style.stroke ?? "#FFFFFF",
    };
  return {
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    background: style.fill ?? "transparent",
    border: border(style.strokeWidth, style.stroke, length),
    borderRadius: shape === "circle" ? "50%" : length(style.radius ?? 0),
  };
}

/**
 * Shrinks auto-fit text until all of it shows in its box, and starts over from
 * the authored size so that text that got shorter can grow back. Sizes are in
 * canvas units. A word breaks only when it does not fit at the smallest size.
 */
export function fitLayoutText(
  text: HTMLElement,
  sizes: { base: number; minimum: number },
  length: CanvasLength,
): void {
  const box = text.parentElement;
  if (!box) return;
  const inside = (element: HTMLElement) => {
    const css = getComputedStyle(element);
    return (
      element.clientHeight -
      (parseFloat(css.paddingTop) || 0) -
      (parseFloat(css.paddingBottom) || 0)
    );
  };
  const available = inside(box);
  const overflows = () =>
    text.scrollWidth > text.clientWidth + 1 ||
    inside(text) > available + 1 ||
    // A line that `maxLines` cut. Tall letters also reach past the text, by
    // less than a line, and that is no reason to shrink them.
    text.scrollHeight - text.clientHeight >
      (parseFloat(getComputedStyle(text).lineHeight) || 0) * 0.6 + 1;
  const minimum = Math.min(sizes.base, sizes.minimum);
  let size = sizes.base;
  text.style.overflowWrap = "normal";
  text.style.fontSize = length(size);
  for (let step = 0; step < 80 && size > minimum && overflows(); step++) {
    size = Math.max(minimum, size * 0.92);
    text.style.fontSize = length(size);
  }
  text.style.overflowWrap = "anywhere";
}
