import { describe, expect, it } from "vitest";
import { authorColors, boardArea, planTiles } from "@tilecast/widget-kit";

const item = { width: 10, height: 6 };
const options = { gap: 10, minimum: 0 };

describe("planTiles", () => {
  it("follows the shape of the box", () => {
    const wide = planTiles(3, { width: 1800, height: 300 }, item, options);
    const tall = planTiles(3, { width: 400, height: 1800 }, item, options);
    expect([wide.columns, wide.rows]).toEqual([3, 1]);
    expect([tall.columns, tall.rows]).toEqual([1, 3]);
  });

  it("gives every item its size", () => {
    const area = { width: 1200, height: 700 };
    for (let count = 1; count <= 24; count += 1) {
      const { columns, rows, unit } = planTiles(count, area, item, options);
      expect(columns * rows).toBeGreaterThanOrEqual(count);
      expect(columns * item.width * unit).toBeLessThanOrEqual(area.width);
      expect(rows * item.height * unit).toBeLessThanOrEqual(area.height);
    }
  });

  it("leaves items out before the type is too small to read", () => {
    const plan = planTiles(40, { width: 400, height: 240 }, item, {
      gap: 6,
      minimum: 10,
    });
    expect(plan.shown).toBeLessThan(40);
    expect(plan.unit).toBeGreaterThanOrEqual(10);
  });

  it("keeps every item until the box has a size", () => {
    expect(planTiles(5, { width: 0, height: 0 }, item, options).shown).toBe(5);
  });
});

describe("boardArea", () => {
  it("takes the heading from the height, or from the width of a strip", () => {
    const box = { width: 1920, height: 1080 };
    expect(boardArea(box, true).height).toBeLessThan(
      boardArea(box, false).height,
    );
    expect(boardArea(box, true).width).toBe(boardArea(box, false).width);
    const strip = { width: 1920, height: 200 };
    expect(boardArea(strip, true).width).toBeLessThan(
      boardArea(strip, false).width,
    );
    expect(boardArea(strip, true).height).toBe(boardArea(strip, false).height);
  });
});

describe("authorColors", () => {
  it("uses the text color of the author as the accent", () => {
    expect(
      authorColors({ background: "#102030", foreground: "#fefefe" }),
    ).toEqual({
      background: "#102030",
      foreground: "#fefefe",
      accent: "#fefefe",
    });
    expect(
      authorColors({ background: "#102030", foreground: null }),
    ).not.toHaveProperty("accent");
  });
});
