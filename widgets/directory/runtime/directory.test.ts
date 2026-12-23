import { afterEach, describe, expect, it } from "vitest";
import {
  createManualClock,
  createTestContext,
  fixtureResources,
  mountForTest,
} from "@tilecast/widget-sdk/testing";
import fixture from "../fixtures/default.json";
import long from "../fixtures/long.json";
import widget from "./index.ts";
import {
  directoryLines,
  pageAt,
  paginate,
  type DirectoryEntry,
  type DirectoryPage,
} from "./model.ts";

afterEach(() => document.body.replaceChildren());

const entry = (name: string, group = ""): DirectoryEntry => ({
  id: name,
  name,
  detail: "",
  location: "",
  group,
});

const flat = (pages: readonly DirectoryPage[]) =>
  pages.map((page) =>
    page.map((column) =>
      column.map((line) =>
        line.kind === "group" ? `# ${line.name}` : line.entry.name,
      ),
    ),
  );

describe("the lines of a directory", () => {
  it("sorts groups and names naturally", () => {
    const lines = directoryLines(
      [
        entry("b", "Floor 10"),
        entry("Room 12", "Floor 2"),
        entry("Room 9", "Floor 2"),
      ],
      "name",
      "en-US",
    );
    expect(flat([lines])).toEqual([
      [
        ["# Floor 2", "Room 9", "Room 12"],
        ["# Floor 10", "b"],
      ],
    ]);
  });

  it("keeps the order of the source otherwise", () => {
    const lines = directoryLines(
      [entry("z", "B"), entry("y", "A"), entry("x", "B")],
      "source",
      "en-US",
    );
    expect(flat([lines])).toEqual([
      [
        ["# B", "z", "x"],
        ["# A", "y"],
      ],
    ]);
  });
});

describe("pages", () => {
  const groups = directoryLines(
    [
      entry("a", "One"),
      entry("b", "One"),
      entry("c", "Two"),
      entry("d", "Two"),
      entry("e", "Two"),
    ],
    "source",
    "en-US",
  );

  it("never ends a column with a heading and repeats a split one", () => {
    expect(flat(paginate(groups, 4, 2))).toEqual([
      [
        ["# One", "a", "b"],
        ["# Two", "c", "d", "e"],
      ],
    ]);
    expect(flat(paginate(groups, 3, 2))).toEqual([
      [
        ["# One", "a", "b"],
        ["# Two", "c", "d"],
      ],
      [["# Two", "e"]],
    ]);
  });

  it("turns with the clock", () => {
    expect(pageAt(0, 12, 3)).toBe(0);
    expect(pageAt(12_000, 12, 3)).toBe(1);
    expect(pageAt(36_000, 12, 3)).toBe(0);
    expect(pageAt(36_000, 12, 1)).toBe(0);
  });

  it("shows every entry once over all pages", async () => {
    const seen = new Set<string>();
    const clock = createManualClock(500);
    const { element } = await mountForTest(widget, {
      config: long.configuration,
      resources: fixtureResources({ documents: long.documents as never }),
      context: createTestContext({ clock, locale: "en-US" }),
    });
    const root = element!.shadowRoot!;
    const pages = root.querySelectorAll(".dot").length;
    expect(pages).toBeGreaterThan(1);
    for (let page = 0; page < pages; page += 1) {
      for (const line of root.querySelectorAll(".line:not(.group)")) {
        const key = line.textContent!;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
      clock.advance(12_000);
      await (element as unknown as { updateComplete: Promise<unknown> })
        .updateComplete;
    }
    expect(seen.size).toBe(84);
  });
});

it("shows a short directory on one page without dots", async () => {
  const { element } = await mountForTest(widget, {
    config: fixture.configuration,
    resources: fixtureResources({ documents: fixture.documents as never }),
    context: createTestContext({ locale: "en-US" }),
  });
  const root = element!.shadowRoot!;
  expect(root.querySelectorAll(".line:not(.group)")).toHaveLength(12);
  expect(root.querySelectorAll(".dot")).toHaveLength(0);
});
