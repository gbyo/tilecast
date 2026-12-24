import {
  fontImport,
  templateFonts,
  type TemplateFont,
} from "../layout-templates/fonts";
import { check, fail, ok, uid, type Context, type Schema } from "./model";

/**
 * The only address outside this site that the demo loads from: the Google Fonts
 * mirror that a Tilecast Server copies from. The demo policy in
 * vite.demo.config.ts and the service worker in demo/stage.mjs allow it.
 */
export const fontCdn = "https://cdn.jsdelivr.net/fontsource/fonts/";

const ranges: Record<string, string> = {
  latin:
    "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
  "latin-ext":
    "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF",
};

/**
 * Adds one template family to the demo's font library. A Server copies the
 * files. The demo has no Server, so its faces name the files on the mirror.
 */
export function addTemplateFont({ s, body, now }: Context) {
  const id = body.sourceId;
  check(typeof id === "string" && Object.hasOwn(templateFonts, id));
  const font = id as TemplateFont;
  const { family } = templateFonts[font];
  if (s.fonts.some((item) => item.family === family))
    fail(409, "font_exists", "This font is already in the library.");
  const { subsets, styles, weights } = fontImport(font);
  const faces: Schema["FontFace"][] = subsets.flatMap((subset) =>
    styles.flatMap((style) =>
      (weights ?? [undefined]).map((weight) => ({
        id: uid(),
        assetId: uid(),
        variantId: uid(),
        style,
        weightMin: weight ?? 100,
        weightMax: weight ?? 900,
        subset,
        unicodeRange: ranges[subset] ?? "",
        mimeType: "font/woff2" as const,
        fileSize: 0,
        fileUrl: `${fontCdn}${font}${weight ? "" : ":vf"}@latest/${subset}-${weight ?? "wght"}-${style}.woff2`,
      })),
    ),
  );
  const added: Schema["FontFamily"] = {
    id: uid(),
    family,
    source: "google",
    sourceId: font,
    sourceVersion: "latest",
    category: "",
    license: "",
    subsets,
    faces,
    totalBytes: 0,
    createdAt: now,
    updatedAt: now,
  };
  s.fonts.push(added);
  return ok(added, 201);
}
