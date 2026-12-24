import { render } from "lit";
import { describe, expect, it } from "vitest";
import { TILECAST_DISPLAY_THEME } from "@tilecast/widget-sdk";
import {
  planPriceList,
  priceList,
  priceListAccent,
  type PriceList,
} from "../src/index.ts";

const draw = (list: Partial<PriceList>, size = { width: 0, height: 0 }) => {
  const box = document.createElement("div");
  render(
    priceList(
      {
        heading: "Lunch",
        sections: [
          {
            title: "Mains",
            items: [
              { title: "Trout", price: "$16.50", description: "Herb butter" },
              { title: "Pie", price: "$9.00", unavailable: "Sold out" },
            ],
          },
        ],
        ...list,
      },
      size,
    ),
    box,
  );
  return box;
};

describe("price list", () => {
  it("puts each price on its item's line and marks a sold-out item in words", () => {
    const [trout, pie] = [...draw({}).querySelectorAll(".item")];
    expect(trout?.querySelector(".line .price")?.textContent).toBe("$16.50");
    expect(pie?.classList.contains("unavailable")).toBe(true);
    expect(pie?.textContent).toContain("Sold out");
  });

  it("draws at most three photos and no rail without one", () => {
    const photo = { url: "data:,", caption: "Trout" };
    expect(
      draw(
        { photos: [photo, photo, photo, photo] },
        { width: 1920, height: 1080 },
      ).querySelectorAll("figure"),
    ).toHaveLength(3);
    expect(draw({}).querySelector(".price-photos")).toBeNull();
  });

  const menu = (...counts: number[]): PriceList => ({
    heading: "Lunch",
    sections: counts.map((count, index) => ({
      title: `Section ${index}`,
      items: Array.from({ length: count }, (_, row) => ({
        title: `Item ${index}.${row}`,
        description: "Lemon",
        price: "$4.00",
      })),
    })),
  });
  const wide = { width: 1920, height: 1080 };
  const names = (plan: ReturnType<typeof planPriceList>) =>
    plan.columns.map((column) => column.map(({ title }) => title));

  it("splits a wide board between sections and keeps a tall one in one column", () => {
    const columns = names(planPriceList(menu(4, 3, 3, 4), wide));
    expect(columns.length).toBeGreaterThan(1);
    // Each section stays whole, in order.
    expect(columns.flat()).toEqual([0, 1, 2, 3].map((n) => `Section ${n}`));
    expect(
      planPriceList(menu(4, 3), { width: 1080, height: 1920 }).columns,
    ).toHaveLength(1);
  });

  it("does not stretch a short menu across a wide board", () => {
    expect(names(planPriceList(menu(3, 3), wide))).toEqual([
      ["Section 0"],
      ["Section 1"],
    ]);
  });

  it("continues one long section in the next column without its name", () => {
    const [first, ...rest] = names(planPriceList(menu(14), wide));
    expect(first).toEqual(["Section 0"]);
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.flat().every((title) => title === "")).toBe(true);
  });

  it.each([
    [{ width: 420, height: 260 }],
    [{ width: 1920, height: 200 }],
    [{ width: 300, height: 1080 }],
    [wide],
  ])("keeps every item at %j", (size) => {
    for (const list of [menu(4, 3, 3, 3), menu(30), menu(1), menu(9, 1, 20)])
      expect(
        planPriceList(list, size)
          .columns.flat()
          .flatMap((s) => s.items),
      ).toEqual(list.sections.flatMap((s) => s.items));
  });

  it("drops descriptions before the type gets too small for them", () => {
    expect(planPriceList(menu(4, 3, 3, 3), wide).descriptions).toBe(true);
    const zone = planPriceList(menu(4, 3, 3, 3), { width: 420, height: 260 });
    expect(zone.descriptions).toBe(false);
  });

  it("picks an accent that reads on the background", () => {
    expect(priceListAccent(TILECAST_DISPLAY_THEME, null)).toBe("#f2b65c");
    expect(priceListAccent(TILECAST_DISPLAY_THEME, "#fff8ec")).toBe("#a5431c");
  });
});

describe("a menu that a visitor can scroll", () => {
  const long: PriceList = {
    heading: "Menu",
    sections: [
      {
        title: "Dishes",
        items: Array.from({ length: 60 }, (_, index) => ({
          title: `Dish number ${index}`,
          price: "$9.50",
        })),
      },
    ],
  };
  const size = { width: 1920, height: 1080 };

  it("keeps its type size and every item", () => {
    const fixed = planPriceList(long, size);
    const touch = planPriceList({ ...long, scrolls: true }, size);
    expect(fixed.scrolls).toBe(false);
    expect(touch.scrolls).toBe(true);
    expect(touch.fontPx).toBeGreaterThan(fixed.fontPx);
    expect(
      touch.columns.flat().flatMap((section) => section.items),
    ).toHaveLength(60);
  });

  it("fits a short menu without scrolling", () => {
    const short = {
      ...long,
      scrolls: true,
      sections: [{ title: "", items: long.sections[0]!.items.slice(0, 6) }],
    };
    expect(planPriceList(short, size).scrolls).toBe(false);
  });
});
