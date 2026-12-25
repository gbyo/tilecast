// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ManualColumn, ManualSourceConfig } from "../../api/types";
import {
  MAX_COLUMNS,
  MAX_ROWS,
  isInvalidCell,
  isUsableKey,
  newColumn,
  pasteCells,
  percentRatio,
  readCopiedCells,
  removeColumn,
  renameKey,
  setColumnType,
  wholePercent,
} from "./manualTable";

const column = (
  key: string,
  type: ManualColumn["type"] = "text",
): ManualColumn => ({ key, label: key, type });

const table = (
  columns: ManualColumn[],
  rows: Record<string, string>[],
): ManualSourceConfig =>
  ({
    columns,
    rows: rows.map((values, index) => ({ id: `row-${index}`, values })),
    dateField: "served",
    dateSelection: { enabled: true },
  }) as ManualSourceConfig;

describe("columns", () => {
  it("gives a new column a key no other column has", () => {
    // After removing field_2 of three, counting columns would repeat field_3.
    expect(newColumn([column("field_1"), column("field_3")]).key).toBe(
      "field_4",
    );
  });

  it("accepts only keys the Server stores unchanged and no other column has", () => {
    const columns = [column("dish"), column("price")];
    expect(isUsableKey(columns, 0, "dish")).toBe(true);
    expect(isUsableKey(columns, 0, "mainDish_2")).toBe(true);
    for (const key of ["", "price", "Dish", "main dish", "2nd"])
      expect(isUsableKey(columns, 0, key)).toBe(false);
  });

  it("moves values and the date column with a renamed key", () => {
    const renamed = renameKey(
      table([column("served", "date")], [{ served: "2026-08-14" }]),
      0,
      "day",
    );
    expect(renamed.dateField).toBe("day");
    expect(renamed.rows[0]?.values).toEqual({ day: "2026-08-14" });
  });

  it("removes the values and the date choice with their column", () => {
    const removed = removeColumn(
      table(
        [column("dish"), column("served", "date")],
        [{ dish: "Soup", served: "2026-08-14" }],
      ),
      1,
    );
    expect(removed.dateField).toBeUndefined();
    expect(removed.rows[0]?.values).toEqual({ dish: "Soup" });
  });
});

describe("cell values", () => {
  it.each([
    ["number", "4.25", "4,25"],
    ["integer", "-3", "3.5"],
    ["boolean", "true", "yes"],
    ["date", "2026-02-28", "2026-02-30"],
    ["datetime", "2026-02-28T09:30", "2026-02-28 09:30"],
    ["datetime", "2026-02-28T09:30:00Z", "2026-02-28T25:00:00Z"],
    ["url", "https://example.org/a", "http://example.org/a"],
  ] as const)("reads a %s as the Server does", (type, valid, invalid) => {
    expect(isInvalidCell(valid, type)).toBe(false);
    expect(isInvalidCell(invalid, type)).toBe(true);
    expect(isInvalidCell(" ", type)).toBe(false);
  });
});

describe("pasting", () => {
  it("leaves a single value to the browser", () => {
    expect(readCopiedCells("", "Lunch")).toEqual([]);
    expect(
      readCopiedCells("<table><tr><td>Lunch</td></tr></table>", "Lunch"),
    ).toEqual([]);
  });

  it("reads rows and columns, with a line break kept inside its cell", () => {
    expect(readCopiedCells("", "a\tb\r\nc\td\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(
      readCopiedCells(
        "<table><tr><td>Main<br>hall</td><td>2</td></tr></table>",
        '"Main\nhall"\t2',
      ),
    ).toEqual([["Main hall", "2"]]);
  });

  it("fills from a cell, adding rows and columns and keeping the rest", () => {
    const { table: next, cut } = pasteCells(
      table(
        [column("dish"), column("price", "currency"), column("served", "date")],
        [{ dish: "Soup" }, { dish: "Stew" }],
      ),
      1,
      1,
      [
        ["$4.25", "8/14/2026", "Hot"],
        ["$5", "2026-08-15", "Cold"],
      ],
      "en-US",
    );
    expect(cut).toBe(false);
    expect(next.columns.map((item) => item.key)).toEqual([
      "dish",
      "price",
      "served",
      "field_4",
    ]);
    expect(next.rows.map((row) => row.values)).toEqual([
      { dish: "Soup" },
      { dish: "Stew", price: "4.25", served: "2026-08-14", field_4: "Hot" },
      { price: "5", served: "2026-08-15", field_4: "Cold" },
    ]);
  });

  it("reads dates in the order the locale writes them", () => {
    const paste = (text: string, locale: string) =>
      pasteCells(
        table([column("served", "date")], [{}]),
        0,
        0,
        [[text]],
        locale,
      ).table.rows[0]?.values.served;
    expect(paste("3/4/2026", "en-US")).toBe("2026-03-04");
    expect(paste("3/4/2026", "fr-FR")).toBe("2026-04-03");
    // Kept as written, so the author sees what did not fit.
    expect(paste("tomorrow", "en-US")).toBe("tomorrow");
  });

  it("stops at the table's limits and says so", () => {
    const { table: next, cut } = pasteCells(
      table([column("dish")], [{}]),
      0,
      0,
      Array.from({ length: MAX_ROWS + 1 }, () =>
        Array.from({ length: MAX_COLUMNS + 1 }, () => "x"),
      ),
      "en-US",
    );
    expect(cut).toBe(true);
    expect(next.rows).toHaveLength(MAX_ROWS);
    expect(next.columns).toHaveLength(MAX_COLUMNS);
  });
});

describe("percent cells", () => {
  it("stores whole percent as the ratio Widgets read", () => {
    for (const [typed, ratio, whole] of [
      ["75", "0.75", "75"],
      ["75%", "0.75", "75"],
      ["7 %", "0.07", "7"],
      ["12.5%", "0.125", "12.5"],
      ["-3", "-0.03", "-3"],
      ["", "", ""],
      ["soon", "soon", "soon"],
    ] as const) {
      expect(percentRatio(typed)).toBe(ratio);
      expect(wholePercent(ratio)).toBe(whole);
    }
  });

  it("pastes percentages from a spreadsheet as ratios", () => {
    const pasted = pasteCells(
      table([column("done", "percent")], []),
      0,
      0,
      [["75%"], ["40"]],
      "en-US",
    );
    expect(pasted.table.rows.map((row) => row.values.done)).toEqual([
      "0.75",
      "0.4",
    ]);
  });

  it("keeps the number a cell shows when its column becomes a percent", () => {
    const text = table([column("done")], [{ done: "75%" }, { done: "40" }]);
    const percent = setColumnType(text, 0, "percent");
    expect(percent.columns[0]?.type).toBe("percent");
    expect(percent.rows.map((row) => row.values.done)).toEqual(["0.75", "0.4"]);
    const number = setColumnType(percent, 0, "number");
    expect(number.rows.map((row) => row.values.done)).toEqual(["75", "40"]);
  });
});
