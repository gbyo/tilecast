import { expect, it } from "vitest";
import type { DataSource, LayoutDocument } from "../../api/types";
import { detailsPageDocument, setDetailsSource } from "./detailsPage";

const canvas: LayoutDocument["canvas"] = {
  width: 1080,
  height: 1920,
  orientation: "portrait",
  backgroundColor: "#000000",
  safeAreaPercent: 5,
};
const empty: LayoutDocument = { schemaVersion: 2, canvas, placements: [] };
const field = (key: string, type = "text") => ({ key, label: key, type });
const source = { id: "other" } as DataSource;

it("fits the item above the Back and Home buttons on each canvas", () => {
  const fields = [
    ...["title", "description", "a", "b", "c", "d", "e", "f"].map((key) =>
      field(key),
    ),
    field("link", "url"),
    field("priority", "integer"),
  ];
  for (const [width, height] of [
    [1080, 1920],
    [1920, 1080],
    [3840, 2160],
    [320, 320],
  ] as const) {
    const page = detailsPageDocument(
      empty,
      { ...canvas, width, height },
      "s",
      fields,
    );
    expect(page.placements).toHaveLength(7);
    let bottom = 0;
    for (const item of page.placements) {
      expect(item.y).toBeGreaterThanOrEqual(bottom);
      expect(item.height).toBeGreaterThan(0);
      bottom = item.y + item.height;
    }
    expect(height - bottom).toBeGreaterThan(Math.min(width, height) * 0.14);
  }
});

it("keeps every item valid when the source changes or goes", () => {
  const page = detailsPageDocument(empty, canvas, "s", [field("title")]);
  page.interaction!.idleSeconds = 30;
  page.placements.push({
    ...page.placements[0]!,
    id: "w",
    type: "widget",
    primitive: undefined,
    record: "selected",
  });
  const before = structuredClone(page);
  setDetailsSource(page, { ...source, id: "s" });
  expect(page).toEqual(before);
  setDetailsSource(page, source);
  expect(page.interaction).toEqual({
    idleSeconds: 30,
    record: { dataSourceId: "other" },
  });
  expect(page.placements[0]?.primitive?.binding?.dataSourceId).toBe("other");
  expect(page.placements[1]).not.toHaveProperty("record");
  setDetailsSource(page);
  expect(page.interaction).toEqual({ idleSeconds: 30 });
  expect(page.placements[0]?.primitive).toMatchObject({ text: "title" });
  expect(page.placements[0]?.primitive).not.toHaveProperty("binding");
});
