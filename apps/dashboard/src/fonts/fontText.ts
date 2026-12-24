/**
 * Plain names for the parts of a font: weights and character sets. The
 * catalog and the font files use numbers and ids ("700", "latin-ext").
 */
import type { TFunction } from "i18next";
import type { FontFace } from "../api/types";

const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900] as const;

/** "Bold" for 700. A weight between the named ones keeps its number. */
export function weightName(
  t: TFunction<readonly ["settings", "common"]>,
  weight: number,
): string {
  const named = WEIGHTS.find((value) => value === weight);
  return named ? t(`fonts.weightNames.${named}`) : String(weight);
}

/**
 * The weights chosen at first. Widgets and Layouts draw headings bold, and
 * Tilecast never fakes a bold style, so a bold one comes along when there is one.
 */
export function defaultWeights(weights: readonly number[]): number[] {
  const regular = weights.includes(400) ? 400 : (weights[0] ?? 400);
  const bold = weights.includes(700)
    ? 700
    : weights.find((weight) => weight >= 600);
  return bold && bold !== regular ? [regular, bold] : [regular];
}

const SCRIPTS: Record<string, string> = {
  latin: "Latn",
  cyrillic: "Cyrl",
  greek: "Grek",
  hebrew: "Hebr",
  arabic: "Arab",
  devanagari: "Deva",
  thai: "Thai",
  bengali: "Beng",
  gujarati: "Gujr",
  gurmukhi: "Guru",
  kannada: "Knda",
  khmer: "Khmr",
  lao: "Laoo",
  malayalam: "Mlym",
  myanmar: "Mymr",
  oriya: "Orya",
  sinhala: "Sinh",
  tamil: "Taml",
  telugu: "Telu",
  tibetan: "Tibt",
  georgian: "Geor",
  armenian: "Armn",
  ethiopic: "Ethi",
};
const LANGUAGES: Record<string, string> = {
  vietnamese: "vi",
  japanese: "ja",
  korean: "ko",
  "chinese-simplified": "zh-Hans",
  "chinese-traditional": "zh-Hant",
  "chinese-hongkong": "zh-HK",
};

/** "Latin" for latin and "Latin, extended" for latin-ext. */
export function subsetName(
  t: TFunction<readonly ["settings", "common"]>,
  subset: string,
  locale: string,
): string {
  const extended = subset.endsWith("-ext");
  const base = extended ? subset.slice(0, -4) : subset;
  const script = SCRIPTS[base];
  const language = LANGUAGES[base];
  const code = script ?? language;
  if (!code) return subset;
  const name =
    new Intl.DisplayNames([locale], {
      type: script ? "script" : "language",
      style: "short",
    }).of(code) ?? subset;
  return extended ? t("fonts.subsetExtended", { name }) : name;
}

export interface FontStyles {
  /** One entry for each static weight, lightest first. */
  readonly weights: readonly number[];
  /** The range of a variable font, or null. */
  readonly range: readonly [number, number] | null;
  readonly italic: boolean;
  /** Tilecast never fakes bold, so a heading in this font looks regular. */
  readonly lacksBold: boolean;
}

export function fontStyles(faces: readonly FontFace[]): FontStyles {
  const upright = faces.filter((face) => face.style !== "italic");
  const drawn = upright.length > 0 ? upright : faces;
  const variable = drawn.filter((face) => face.weightMax > face.weightMin);
  const range =
    variable.length > 0
      ? ([
          Math.min(...variable.map((face) => face.weightMin)),
          Math.max(...variable.map((face) => face.weightMax)),
        ] as const)
      : null;
  const weights = [...new Set(drawn.map((face) => face.weightMin))].sort(
    (a, b) => a - b,
  );
  return {
    weights: range ? [] : weights,
    range,
    italic: faces.some((face) => face.style === "italic"),
    lacksBold:
      drawn.length > 0 && Math.max(...drawn.map((f) => f.weightMax)) < 600,
  };
}
