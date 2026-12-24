/**
 * Gradients, shadows, rotation and entrances of a Layout. The Runtime and the
 * Studio canvas both draw with these rules. Lengths are in canvas units, and
 * the caller converts them (see layout-primitive.ts).
 */
import type { CanvasLength } from "./layout-primitive";

export interface LayoutGradient {
  type: string; // linear|radial
  color: string;
  /** Degrees clockwise from upward. Linear only. */
  angle?: number;
}

export interface LayoutShadow {
  color: string;
  x: number;
  y: number;
  blur: number;
}

export const ENTRANCE_EFFECTS = [
  "fade",
  "slide-up",
  "slide-down",
  "slide-left",
  "slide-right",
  "zoom",
  "wipe",
  "words",
] as const;
export type LayoutEntranceEffect = (typeof ENTRANCE_EFFECTS)[number];

export interface LayoutEntrance {
  effect: string;
  durationMs: number;
  delayMs?: number;
}

/** A CSS background that blends `from` into the second color. */
export function layoutFill(
  from: string,
  gradient: LayoutGradient | null | undefined,
): string {
  if (!gradient) return from;
  // Without border-box, the blend starts again under a border.
  return gradient.type === "radial"
    ? `radial-gradient(${from}, ${gradient.color}) border-box`
    : `linear-gradient(${gradient.angle ?? 180}deg, ${from}, ${gradient.color}) border-box`;
}

export interface PlacementEffects {
  rotation?: number;
  shadow?: LayoutShadow | null;
}

/**
 * `follow` gives letters, shapes and transparent images a shadow of their own
 * outline. Video, Widgets and playlists get the shadow of their box, which a
 * screen does not have to redraw with each frame.
 */
export function placementEffectCss(
  { rotation, shadow }: PlacementEffects,
  follow: boolean,
  length: CanvasLength,
): { transform?: string; filter?: string; boxShadow?: string } {
  const offsets =
    shadow && `${length(shadow.x)} ${length(shadow.y)} ${length(shadow.blur)}`;
  return {
    ...(rotation ? { transform: `rotate(${rotation}deg)` } : {}),
    ...(shadow
      ? follow
        ? { filter: `drop-shadow(${offsets} ${shadow.color})` }
        : { boxShadow: `${offsets} ${shadow.color}` }
      : {}),
  };
}

/** The upright box around a box that is turned around its center. */
export function rotatedBounds<
  Box extends { x: number; y: number; width: number; height: number },
>(
  box: Box,
  degrees: number | undefined,
): { x: number; y: number; width: number; height: number } {
  const { x, y, width: w, height: h } = box;
  if (!degrees) return { x, y, width: w, height: h };
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const width = w * cos + h * sin;
  const height = w * sin + h * cos;
  return {
    x: x + (w - width) / 2,
    y: y + (h - height) / 2,
    width,
    height,
  };
}
