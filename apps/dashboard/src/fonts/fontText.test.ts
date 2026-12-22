import { describe, expect, it } from "vitest";
import type { FontFace } from "../api/types";
import { i18n } from "../i18n";
import { defaultWeights } from "../settings/fonts/GoogleFontDialog";
import { fontStyles, subsetName, weightName } from "./fontText";

const t = i18n.getFixedT("en", ["settings", "common"] as const);
const face = (weightMin: number, weightMax = weightMin, style = "normal") =>
  ({ weightMin, weightMax, style }) as FontFace;

describe("fontText", () => {
  it("names weights and character sets", () => {
    expect(weightName(t, 700)).toBe("Bold");
    expect(weightName(t, 450)).toBe("450");
    expect(subsetName(t, "latin", "en")).toBe("Latin");
    expect(subsetName(t, "latin-ext", "en")).toBe("Latin, extended");
    expect(subsetName(t, "vietnamese", "en")).toBe("Vietnamese");
    // A subset the catalog adds later keeps its id.
    expect(subsetName(t, "symbols", "en")).toBe("symbols");
  });

  it("lists each weight once and reports a family without a bold", () => {
    expect(
      fontStyles([face(400), face(400), face(400, 400, "italic")]),
    ).toEqual({ weights: [400], range: null, italic: true, lacksBold: true });
    expect(fontStyles([face(700), face(400)])).toMatchObject({
      weights: [400, 700],
      lacksBold: false,
    });
    expect(fontStyles([face(300, 700)])).toMatchObject({
      weights: [],
      range: [300, 700],
      lacksBold: false,
    });
  });

  it("chooses a bold weight with the regular one when there is one", () => {
    expect(defaultWeights([100, 400, 700, 900])).toEqual([400, 700]);
    expect(defaultWeights([400, 600])).toEqual([400, 600]);
    expect(defaultWeights([400])).toEqual([400]);
    expect(defaultWeights([800])).toEqual([800]);
  });
});
