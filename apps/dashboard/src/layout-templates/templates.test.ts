import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import schema from "../../../../packages/layout-schema/schema-v2.json";
import serverFamilies from "../../../server/internal/fonts/template_families.json";
import en from "../locales/en/layouts.json";
import { layoutTemplates } from ".";
import {
  buildTemplate,
  pageSize,
  templateFontsOf,
  templatePhotosOf,
} from "./build";
import { fontImport, libraryFont, templateFonts } from "./fonts";
import { templatePreview } from "./previews";

const ajv = new Ajv2020({
  strict: false,
  allErrors: true,
  validateFormats: false,
});
const validate = ajv.compile(schema);
const uuid = (index: number) =>
  `de300000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const pages = layoutTemplates.flatMap((design) =>
  (["landscape", "portrait"] as const)
    .filter((orientation) => design[orientation])
    .map((orientation) => ({ name: design.id, design, orientation })),
);
const build = (
  { design, orientation }: (typeof pages)[number],
  complete = true,
) =>
  buildTemplate(design, orientation, {
    fonts: new Map(
      complete
        ? templateFontsOf(design, orientation).map((font, i) => [font, uuid(i)])
        : [],
    ),
    photos: new Map(
      complete
        ? templatePhotosOf(design, orientation).map((photo, i) => [
            photo,
            uuid(100 + i),
          ])
        : [],
    ),
  });

describe("the built-in Layout templates", () => {
  it.each(pages)("$name ($orientation) is a valid Layout", (page) => {
    for (const document of [build(page), build(page, false)]) {
      expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
      const { width, height } = pageSize(page.orientation);
      for (const item of document.placements) {
        // The Server keeps the center of a turned layer on the page, and all
        // of any other layer.
        const inside = item.rotation
          ? [item.x + item.width / 2, item.y + item.height / 2]
          : [item.x + item.width, item.y + item.height];
        expect(inside[0], item.name).toBeLessThanOrEqual(width);
        expect(inside[1], item.name).toBeLessThanOrEqual(height);
        if (!item.rotation)
          expect(Math.min(item.x, item.y), item.name).toBeGreaterThanOrEqual(0);
        expect(
          Math.max(item.width, item.height),
          item.name,
        ).toBeLessThanOrEqual(Math.max(width, height));
      }
    }
  });

  it.each(pages)("$name ($orientation) has a picture", (page) => {
    expect(templatePreview(page.design, page.orientation)).toBeTruthy();
  });

  it("has one name for each design", () => {
    const ids = layoutTemplates.map((design) => design.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(en.templates.names).sort()).toEqual([...ids].sort());
  });

  it("puts a color where a photo is missing, and keeps the rest", () => {
    const page = pages.find(({ name }) => name === "local-berries")!;
    const document = build(page, false);
    expect(document.placements[0]).toMatchObject({
      type: "primitive",
      primitive: { kind: "rectangle", fillColor: "#C0272D" },
    });
    expect(document.placements).toHaveLength(build(page).placements.length);
    expect(document.placements.some((item) => item.primitive?.fontId)).toBe(
      false,
    );
  });

  it("keeps a heavy headline bold when its font is missing", () => {
    const page = pages.find(({ name }) => name === "fall-festival")!;
    const headline = (complete: boolean) =>
      build(page, complete).placements.find(({ name }) => name === "Headline")!
        .primitive!.fontWeight;
    expect(headline(true)).toBe(400);
    expect(headline(false)).toBe(800);
  });

  it("uses a photo's crop from the design", () => {
    const page = pages.find(({ name }) => name === "local-berries")!;
    expect(build(page).placements[0]).toMatchObject({
      type: "asset",
      assetId: uuid(100),
      playback: { fit: "cover", crop: { zoom: 1.12 } },
    });
  });
});

describe("template fonts", () => {
  it("are the ones that the Server lets a Layout editor add", () => {
    expect([...serverFamilies].sort()).toEqual(
      Object.keys(templateFonts).sort(),
    );
  });

  it("come from the designs, and no others are listed", () => {
    const used = new Set(
      pages.flatMap(({ design, orientation }) =>
        templateFontsOf(design, orientation),
      ),
    );
    expect([...used].sort()).toEqual(Object.keys(templateFonts).sort());
  });

  it("ask for the weights and styles that a design uses", () => {
    for (const page of pages)
      for (const layer of page.design[page.orientation]!.layers) {
        if (!layer.font) continue;
        const { weights, styles } = fontImport(layer.font);
        if (weights)
          expect(weights, layer.font).toContain(layer.primitive!.fontWeight);
        if (layer.primitive!.italic)
          expect(styles, layer.font).toContain("italic");
      }
  });

  it("are found in the library by source or by name", () => {
    const family = { id: "one", family: "bebas neue" } as never;
    expect(libraryFont("bebas-neue", [family])).toBe(family);
    expect(
      libraryFont("anton", [
        { sourceId: "anton", family: "My Anton" } as never,
      ]),
    ).toBeTruthy();
    expect(libraryFont("rubik", [family])).toBeUndefined();
  });
});
