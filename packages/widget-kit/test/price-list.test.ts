import { render } from "lit";
import { describe, expect, it } from "vitest";
import { TILECAST_DISPLAY_THEME } from "@tilecast/widget-sdk";
import {
  planPriceList,
  priceList,
  priceListAccent,
  type PriceList,
  type PriceListBrowse,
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

const browse: PriceListBrowse = {
  category: null,
  item: null,
  opens: true,
  choose: () => {},
  open: () => {},
};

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
    const touch = planPriceList({ ...long, browse }, size);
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
      browse,
      sections: [{ title: "", items: long.sections[0]!.items.slice(0, 6) }],
    };
    expect(planPriceList(short, size).scrolls).toBe(false);
  });
});

describe("a menu that a visitor browses", () => {
  const size = { width: 1920, height: 1080 };
  const section = (title: string, image: string | null = null) => ({
    title,
    items: Array.from({ length: 24 }, (_, index) => ({
      id: `${title}-${index}`,
      title: `${title} ${index}`,
      price: "$9.50",
      about: `All about ${title} ${index}`,
      image,
    })),
  });
  const menu: PriceList = {
    heading: "Menu",
    sections: [section("Pizza"), section("Pasta"), section("Drinks")],
    browse,
  };

  it("shows one category at a time, the first until a visitor chooses", () => {
    const plan = planPriceList(menu, size);
    expect(plan.tabs).toEqual(["Pizza", "Pasta", "Drinks"]);
    expect(plan.tab).toBe("Pizza");
    const pasta = planPriceList(
      { ...menu, browse: { ...browse, category: "Pasta" } },
      size,
    );
    const items = pasta.columns.flat().flatMap((part) => part.items);
    expect(items).toHaveLength(24);
    expect(items.every(({ title }) => title.startsWith("Pasta"))).toBe(true);
    // A category that is gone after an update.
    const gone = { ...menu, browse: { ...browse, category: "Soup" } };
    expect(planPriceList(gone, size).tab).toBe("Pizza");
  });

  it("has no tabs when an item would be behind none", () => {
    const sections = [...menu.sections, { ...section("x"), title: "" }];
    const plan = planPriceList({ ...menu, sections }, size);
    expect(plan.tabs).toEqual([]);
    expect(plan.columns.flat().flatMap((part) => part.items)).toHaveLength(96);
  });

  it("shows pictures beside the items when most items have one", () => {
    const pictured = [section("Pizza", "a.png"), section("Pasta", "b.png")];
    expect(
      planPriceList({ ...menu, sections: [...pictured, section("x")] }, size)
        .thumbnails,
    ).toBe(true);
    expect(
      planPriceList(
        {
          ...menu,
          sections: [section("x"), ...pictured.slice(0, 1), section("y")],
        },
        size,
      ).thumbnails,
    ).toBe(false);
  });

  it("opens an item over the list, and lets only the open item take a tap", () => {
    const opened: (string | null)[] = [];
    const list = (item: string | null) =>
      draw(
        {
          ...menu,
          browse: { ...browse, item, open: (id) => opened.push(id) },
        },
        size,
      );
    list(null).querySelectorAll<HTMLElement>(".item")[1]!.click();
    expect(opened).toEqual(["Pizza-1"]);
    const box = list("Pizza-1");
    expect(box.querySelector(".price-details")?.textContent).toContain(
      "All about Pizza 1",
    );
    // A long description scrolls, and the list below it stays where it is.
    const scrollers = box.querySelectorAll("[data-tc-scroller]");
    expect([...scrollers].map((element) => element.className)).toEqual([
      "details-text",
    ]);
    const controls = [...box.querySelectorAll("[data-tc-control]")];
    expect(controls).toHaveLength(1);
    (controls[0] as HTMLElement).click();
    expect(opened).toEqual(["Pizza-1", null]);
  });

  it("leaves the tap to the placement when that has an action", () => {
    const box = draw({ ...menu, browse: { ...browse, opens: false } }, size);
    expect(box.querySelectorAll("[data-tc-item]")).toHaveLength(24);
    expect(box.querySelectorAll(".item[data-tc-control]")).toHaveLength(0);
  });
});
