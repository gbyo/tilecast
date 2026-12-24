import type {
  LayoutDocument,
  LayoutEntranceEffect,
  LayoutGradient,
  LayoutPlacement,
  LayoutPrimitive,
} from "../api/types";
import { newUuid } from "../lib/uuid";
import { templateFonts, type TemplateFont } from "./fonts";
import type { TemplatePhoto } from "./photos";
import type {
  TemplateDesign,
  TemplateLayer,
  TemplateOrientation,
} from "./types";

/** x, y, width, height */
type Rect = [number, number, number, number];
/** An entrance, and how many milliseconds after the start it begins. */
type Enter = [LayoutEntranceEffect, number];
interface Look {
  rotate?: number;
  shadow?: LayoutPlacement["shadow"];
  opacity?: number;
  enter?: Enter;
  /** A backdrop, which a drag should not catch. */
  fixed?: boolean;
}

const ENTRANCE_MS = 800;

const layer = (
  type: TemplateLayer["type"],
  name: string,
  [x, y, width, height]: Rect,
  { rotate, shadow, opacity = 1, enter, fixed = false }: Look,
): TemplateLayer => ({
  type,
  name,
  x,
  y,
  width,
  height,
  opacity,
  visible: true,
  locked: fixed,
  ...(rotate ? { rotation: rotate } : {}),
  ...(shadow ? { shadow } : {}),
  ...(enter
    ? {
        entrance: {
          effect: enter[0],
          durationMs: ENTRANCE_MS,
          delayMs: enter[1],
        },
      }
    : {}),
});

export function text(
  name: string,
  rect: Rect,
  content: string,
  look: Look & {
    font: TemplateFont;
    size: number;
    color: string;
    weight?: LayoutPrimitive["fontWeight"];
    align?: LayoutPrimitive["textAlign"];
    valign?: LayoutPrimitive["verticalAlign"];
    leading?: number;
    spacing?: number;
    italic?: boolean;
    fill?: string;
    radius?: number;
    padding?: number;
  },
): TemplateLayer {
  return {
    ...layer("primitive", name, rect, look),
    font: look.font,
    primitive: {
      kind: "text",
      text: content,
      fontFamily: "Inter",
      fontSize: look.size,
      fontWeight: look.weight ?? 400,
      ...(look.italic ? { italic: true } : {}),
      textAlign: look.align ?? "left",
      verticalAlign: look.valign ?? "top",
      color: look.color,
      backgroundColor: look.fill ?? "#00000000",
      ...(look.radius ? { cornerRadius: look.radius } : {}),
      ...(look.padding ? { padding: look.padding } : {}),
      lineHeight: look.leading ?? 1.2,
      ...(look.spacing ? { letterSpacing: look.spacing } : {}),
      maximumLines: Math.max(content.split("\n").length, 4),
      overflow: "ellipsis",
      // Longer words, and the built-in font, still fit.
      autoFit: true,
      minimumFontSize: Math.max(24, Math.round(look.size * 0.4)),
    },
  };
}

type ShapeLook = Look & {
  to?: LayoutGradient;
  stroke?: [string, number];
  radius?: number;
};
const shape = (
  kind: "rectangle" | "circle",
  name: string,
  rect: Rect,
  fill: string,
  look: ShapeLook,
): TemplateLayer => ({
  ...layer("primitive", name, rect, look),
  primitive: {
    kind,
    fillColor: fill,
    ...(look.to ? { fillGradient: look.to } : {}),
    ...(look.stroke
      ? { strokeColor: look.stroke[0], strokeWidth: look.stroke[1] }
      : {}),
    ...(look.radius ? { cornerRadius: look.radius } : {}),
  },
});
export const box = (
  name: string,
  rect: Rect,
  fill: string,
  look: ShapeLook = {},
) => shape("rectangle", name, rect, fill, look);
export const circle = (
  name: string,
  rect: Rect,
  fill: string,
  look: ShapeLook = {},
) => shape("circle", name, rect, fill, look);

export const line = (
  name: string,
  rect: Rect,
  color: string,
  width: number,
  look: Look = {},
): TemplateLayer => ({
  ...layer("primitive", name, rect, look),
  primitive: { kind: "line", strokeColor: color, strokeWidth: width },
});

/** Never fixed: a locked photo cannot be cropped or replaced on the canvas. */
export const photo = (
  name: string,
  rect: Rect,
  source: TemplatePhoto,
  /** Shows when the photo cannot be stored. */
  color: string,
  look: Omit<Look, "fixed"> & {
    radius?: number;
    crop?: { x: number; y: number; zoom: number };
  } = {},
): TemplateLayer => ({
  ...layer("asset", name, rect, look),
  photo: source,
  photoColor: color,
  playback: {
    fit: "cover",
    ...(look.crop ? { crop: look.crop } : {}),
    ...(look.radius ? { cornerRadius: look.radius } : {}),
  },
});

export const pageSize = (orientation: TemplateOrientation) =>
  orientation === "portrait"
    ? { width: 1080, height: 1920 }
    : { width: 1920, height: 1080 };

const pageOf = (design: TemplateDesign, orientation: TemplateOrientation) =>
  (orientation === "portrait" ? design.portrait : undefined) ??
  design.landscape;

const used = <Key extends "font" | "photo">(
  design: TemplateDesign,
  orientation: TemplateOrientation,
  key: Key,
) => [
  ...new Set(
    pageOf(design, orientation).layers.flatMap((item) => item[key] ?? []),
  ),
];
export const templateFontsOf = (
  design: TemplateDesign,
  orientation: TemplateOrientation,
) => used(design, orientation, "font") as TemplateFont[];
export const templatePhotosOf = (
  design: TemplateDesign,
  orientation: TemplateOrientation,
) => used(design, orientation, "photo") as TemplatePhoto[];

/** The Layout document of a design, with the fonts and photos that exist. */
export function buildTemplate(
  design: TemplateDesign,
  orientation: TemplateOrientation,
  resources: {
    fonts: ReadonlyMap<TemplateFont, string>;
    photos: ReadonlyMap<TemplatePhoto, string>;
  },
): LayoutDocument {
  const page = pageOf(design, orientation);
  return {
    schemaVersion: 2,
    canvas: {
      ...pageSize(orientation),
      orientation,
      backgroundColor: page.background,
      ...(page.gradient ? { backgroundGradient: page.gradient } : {}),
      safeAreaPercent: 5,
    },
    placements: page.layers.map(
      ({ font, photo: source, photoColor, ...item }, index) => {
        const placement: LayoutPlacement = {
          ...structuredClone(item),
          id: newUuid(),
          layer: index + 1,
        };
        const fontId = font && resources.fonts.get(font);
        if (fontId && placement.primitive) placement.primitive.fontId = fontId;
        else if (font && placement.primitive && "heavy" in templateFonts[font])
          placement.primitive.fontWeight = 800;
        if (!source) return placement;
        const assetId = resources.photos.get(source);
        if (assetId) return { ...placement, assetId };
        delete placement.playback;
        return {
          ...placement,
          type: "primitive" as const,
          primitive: {
            kind: "rectangle" as const,
            fillColor: photoColor,
            cornerRadius: item.playback?.cornerRadius ?? 0,
          },
        };
      },
    ),
  };
}
