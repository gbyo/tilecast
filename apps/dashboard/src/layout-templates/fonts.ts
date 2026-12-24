import type { FontFamily, LayoutPrimitive } from "../api/types";

type Weight = NonNullable<LayoutPrimitive["fontWeight"]>;

/**
 * The Google Fonts families that templates use, by their catalog ID. A family
 * without `weights` is variable, so one file has them all. The regular weight
 * of a `heavy` family looks bold, so Inter is bold in its place.
 */
export const templateFonts = {
  "alfa-slab-one": { family: "Alfa Slab One", weights: [400], heavy: true },
  anton: { family: "Anton", weights: [400], heavy: true },
  archivo: { family: "Archivo" },
  "archivo-black": { family: "Archivo Black", weights: [400], heavy: true },
  "baloo-2": { family: "Baloo 2" },
  barlow: { family: "Barlow", weights: [500, 700] },
  "barlow-condensed": { family: "Barlow Condensed", weights: [500, 700, 800] },
  "bebas-neue": { family: "Bebas Neue", weights: [400], heavy: true },
  "bowlby-one": {
    family: "Bowlby One",
    weights: [400],
    heavy: true,
    subsets: ["latin"],
  },
  "bricolage-grotesque": { family: "Bricolage Grotesque" },
  "cormorant-garamond": { family: "Cormorant Garamond", italic: true },
  "dm-sans": { family: "DM Sans" },
  "dm-serif-display": {
    family: "DM Serif Display",
    weights: [400],
    italic: true,
  },
  figtree: { family: "Figtree" },
  fraunces: { family: "Fraunces" },
  gloock: { family: "Gloock", weights: [400] },
  "instrument-sans": { family: "Instrument Sans" },
  "instrument-serif": { family: "Instrument Serif", weights: [400] },
  "lilita-one": { family: "Lilita One", weights: [400], heavy: true },
  manrope: { family: "Manrope" },
  marcellus: { family: "Marcellus", weights: [400] },
  newsreader: { family: "Newsreader", italic: true },
  nunito: { family: "Nunito" },
  outfit: { family: "Outfit" },
  "playfair-display": { family: "Playfair Display", italic: true },
  rubik: { family: "Rubik" },
  syne: { family: "Syne" },
  "young-serif": { family: "Young Serif", weights: [400] },
} satisfies Record<
  string,
  {
    family: string;
    weights?: Weight[];
    heavy?: boolean;
    italic?: boolean;
    subsets?: string[];
  }
>;

export type TemplateFont = keyof typeof templateFonts;

/** What the Server copies from Google Fonts for one family. */
export function fontImport(font: TemplateFont) {
  const { weights, italic, subsets } = templateFonts[font] as {
    weights?: Weight[];
    italic?: boolean;
    subsets?: string[];
  };
  return {
    sourceId: font,
    subsets: subsets ?? ["latin", "latin-ext"],
    styles: italic
      ? (["normal", "italic"] as ("normal" | "italic")[])
      : (["normal"] as ("normal" | "italic")[]),
    ...(weights ? { weights: [...weights] } : {}),
  };
}

/** The family in the organization's library, however it got there. */
export const libraryFont = (
  font: TemplateFont,
  library: readonly FontFamily[],
) =>
  library.find(
    (family) =>
      family.sourceId === font ||
      family.family.toLowerCase() === templateFonts[font].family.toLowerCase(),
  );
