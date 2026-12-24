import { afterEach, describe, expect, it } from "vitest";
import {
  createManualClock,
  createTestContext,
  fixtureResources,
  mountForTest,
} from "@tilecast/widget-sdk/testing";
import type { WidgetInteraction } from "@tilecast/widget-sdk";
import fixture from "../fixtures/default.json";
import long from "../fixtures/long.json";
import widget from "./index.ts";
import {
  directoryLines,
  groupChoices,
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

describe("for a visitor", () => {
  const open = async (interaction: WidgetInteraction, locale = "en-US") => {
    const test = await mountForTest(widget, {
      config: long.configuration,
      resources: fixtureResources({ documents: long.documents as never }),
      context: createTestContext({ locale, interaction }),
    });
    const element = test.element as unknown as HTMLElement & {
      updateComplete: Promise<unknown>;
    };
    const root = element.shadowRoot!;
    return {
      test,
      root,
      names: () =>
        [...root.querySelectorAll("[data-tc-item] .name")].map((name) =>
          name.textContent!.trim(),
        ),
      press: async (name: string) => {
        [...root.querySelectorAll("button")]
          .find(
            (button) =>
              (button.getAttribute("aria-label") ??
                button.textContent!.trim()) === name,
          )!
          .click();
        await element.updateComplete;
      },
      type: async (value: string) => {
        test.mount.input({ type: "text", value, done: false });
        await element.updateComplete;
      },
    };
  };

  it("lists every entry, and finds one by the start of its words", async () => {
    const { test, root, names, press, type } = await open({
      events: ["select"],
      textInput: true,
    });
    expect(names()).toHaveLength(84);
    expect(root.querySelectorAll(".dot")).toHaveLength(0);
    const last = names().at(-1)!;
    await press("Search");
    expect(test.textRequests).toMatchObject([{ value: "", label: "Search" }]);
    await type(last.toUpperCase());
    expect(names()).toContain(last);
    expect(names().length).toBeLessThan(84);
    // The view goes to the host, so the search is still there after Back.
    expect(test.view).toMatchObject({ text: last.toUpperCase() });
    await type("zzzz");
    expect(names()).toEqual([]);
    expect(root.textContent).toContain("No matches");
    await press("Clear search");
    expect(names()).toHaveLength(84);
  });

  it("continues with the search that the visitor left", async () => {
    const first = await open({ events: ["select"] });
    const [name] = first.names();
    const again = await open({
      events: ["select"],
      textInput: true,
      view: { text: name!, group: null },
    });
    expect(again.names()).toContain(name);
    expect(again.names().length).toBeLessThan(84);
  });

  it("offers groups, and no search field without a keyboard", async () => {
    const { root, names, press } = await open({ events: [] }, "zh-CN");
    const labels = [...root.querySelectorAll("button")].map((button) =>
      button.textContent!.trim(),
    );
    expect(labels[0]).toBe("全部");
    expect(labels.length).toBeGreaterThan(2);
    await press(labels[1]!);
    expect(names().length).toBeGreaterThan(0);
    expect(names().length).toBeLessThan(84);
    expect(
      root.querySelector("[aria-pressed='true']")?.textContent?.trim(),
    ).toBe(labels[1]);
    await press("全部");
    expect(names()).toHaveLength(84);
  });

  it("hides the group buttons when the list has too many or one", () => {
    const groups = (count: number) =>
      directoryLines(
        Array.from({ length: count }, (_, index) =>
          entry(`n${index}`, `g${index}`),
        ),
        "source",
        "en",
      );
    expect(groupChoices(groups(1))).toEqual([]);
    expect(groupChoices(groups(12))).toHaveLength(12);
    expect(groupChoices(groups(13))).toEqual([]);
  });
});
