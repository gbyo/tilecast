import { describe, expect, it } from "vitest";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import { rescaleLayout } from "./rescaleLayout";

const place = (
  id: string,
  rect: [number, number, number, number],
  primitive: LayoutPlacement["primitive"],
): LayoutPlacement => ({
  id,
  type: "primitive",
  name: id,
  x: rect[0],
  y: rect[1],
  width: rect[2],
  height: rect[3],
  layer: 0,
  opacity: 1,
  visible: true,
  locked: false,
  primitive,
});
const layout = (): LayoutDocument => ({
  schemaVersion: 2,
  canvas: {
    width: 1920,
    height: 1080,
    orientation: "landscape",
    backgroundColor: "#000000",
    safeAreaPercent: 5,
  },
  placements: [
    place("background", [0, 0, 1920, 1080], { kind: "rectangle" }),
    place("title", [160, 100, 1600, 200], {
      kind: "text",
      text: "Welcome back",
      fontSize: 96,
      padding: 12,
      lineHeight: 1.2,
    }),
    place("badge", [1600, 800, 200, 200], { kind: "circle", strokeWidth: 10 }),
  ],
});

describe("rescaleLayout", () => {
  it("scales the sizes that a screen draws when none are stored", () => {
    const document = layout();
    document.placements = [
      place("title", [0, 0, 800, 200], {
        kind: "text",
        text: "Welcome",
        autoFit: true,
      }),
      place("rule", [0, 400, 800, 20], { kind: "line" }),
      place("box", [0, 600, 200, 200], { kind: "rectangle" }),
    ];
    rescaleLayout(document, 3840, 2160);
    expect(document.placements[0]!.primitive).toMatchObject({
      fontSize: 96,
      minimumFontSize: 16,
    });
    expect(document.placements[1]!.primitive).toMatchObject({ strokeWidth: 2 });
    expect(document.placements[2]!.primitive).toEqual({ kind: "rectangle" });
  });

  it("scales everything alike when the shape stays the same", () => {
    const document = layout();
    rescaleLayout(document, 3840, 2160);
    expect(document.placements[1]).toMatchObject({
      x: 320,
      y: 200,
      width: 3200,
      height: 400,
      primitive: { fontSize: 192, padding: 24 },
    });
    expect(document.placements[2]).toMatchObject({
      width: 400,
      height: 400,
      primitive: { strokeWidth: 20 },
    });
  });

  it("keeps every layer on a canvas of another shape, and undoes itself", () => {
    const document = layout();
    rescaleLayout(document, 1080, 1920);
    expect(document.placements).toHaveLength(3);
    for (const item of document.placements) {
      expect(item.x).toBeGreaterThanOrEqual(0);
      expect(item.y).toBeGreaterThanOrEqual(0);
      expect(item.x + item.width).toBeLessThanOrEqual(1080);
      expect(item.y + item.height).toBeLessThanOrEqual(1920);
    }
    const [background, title, badge] = document.placements;
    expect(background).toMatchObject({ x: 0, y: 0, width: 1080, height: 1920 });
    // The text follows the narrower box, and the circle stays round.
    expect(title!.primitive!.fontSize).toBe(54);
    expect(badge!.width).toBe(badge!.height);
    rescaleLayout(document, 1920, 1080);
    expect(document.placements[1]!.primitive!.fontSize).toBeCloseTo(96, 0);
    expect(document.placements[1]).toMatchObject({ x: 160, width: 1600 });
    expect(document.placements[2]).toMatchObject({ width: 200, height: 200 });
  });

  it("shrinks text for a box that gets too short, within the schema limits", () => {
    const document = layout();
    rescaleLayout(document, 1920, 320);
    const title = document.placements[1]!;
    expect(title.primitive!.fontSize).toBeLessThan(96);
    expect(title.primitive!.fontSize! * 1.2).toBeLessThanOrEqual(title.height);
    rescaleLayout(document, 320, 320);
    for (const item of document.placements)
      expect(item.primitive?.fontSize ?? 8).toBeGreaterThanOrEqual(8);
  });
});
