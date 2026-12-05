import { describe, expect, it } from "vitest";
import {
  emptyAggregate,
  type Aggregate,
  type RowsAggregate,
} from "../src/aggregate";
import { releaseHealth } from "../src/release-health";

function daily(
  day: string,
  rows: [string, string, number, number, number, number][],
): { day: string; aggregate: Aggregate } {
  const aggregate = emptyAggregate();
  aggregate.metrics["reliability.playback"] = {
    kind: "rows",
    rows: Object.fromEntries(
      rows.map(([family, version, hours, healthy, crashes, installations]) => [
        `${family}/${version}`,
        {
          dimensions: [family, version],
          installations,
          measures: {
            observed: hours * 3600,
            healthy: hours * 3600 * healthy,
            rendererCrashes: crashes,
          },
        },
      ]),
    ),
  } satisfies RowsAggregate;
  return { day, aggregate };
}

const days = ["2026-12-01", "2026-12-02", "2026-12-03"];
const compare = (
  input: ReturnType<typeof daily>[],
  family = "",
  version = "",
) => releaseHealth(input, "2026-11-20", "2026-12-03", family, version, 10);

describe("release health", () => {
  it("compares numeric versions in the same channel and family and keeps a filtered release's baseline", () => {
    const input = days.map((day) =>
      daily(day, [
        ["edge", "1.9.0", 100, 1, 0, 10],
        ["edge", "1.10.0", 100, 0.95, 3, 10],
        ["edge", "1.11.0-beta.1", 100, 1, 0, 10],
        ["android", "1.9.0", 100, 1, 0, 10],
        ["edge", "other", 500, 0, 1000, 10],
      ]),
    );
    const result = compare(input, "edge", "1.10.0");
    expect(result.comparisons).toMatchObject([
      {
        family: "edge",
        version: "1.10.0",
        baseline: "1.9.0",
        status: "potential_regression",
        current: { observedHours: 300, crashesPer1000Hours: 30, days: 3 },
        previous: { observedHours: 300, crashesPer1000Hours: 0 },
      },
    ]);
    expect(result.trend).toHaveLength(6);
    expect(
      compare(input).comparisons.find((c) => c.version.includes("beta"))
        ?.status,
    ).toBe("no_baseline");
  });
  it("does not flag low exposure, sparse contributors or isolated days", () => {
    const make = (hours: number, installations: number, dates = days) =>
      dates.map((day) =>
        daily(day, [
          ["edge", "1.0.0", 100, 1, 0, 10],
          ["edge", "1.1.0", hours, 0.5, 100, installations],
        ]),
      );
    for (const input of [make(1, 10), make(100, 4), make(100, 10, [days[0]!])])
      expect(compare(input).comparisons[0]?.status).toBe("insufficient_data");
  });
  it("weights by observed time and keeps older points in the trend only", () => {
    const input = days.map((day) =>
      daily(day, [
        ["edge", "1.0.0", 100, 1, 10, 10],
        ["edge", "1.1.0", 200, 1, 20, 10],
        ["edge", "1.2.0", 0, 0, 100, 100],
      ]),
    );
    input.unshift(daily("2026-11-20", [["edge", "1.1.0", 100, 0, 1000, 10]]));
    const result = compare(input);
    expect(result.comparisons[0]).toMatchObject({
      version: "1.1.0",
      status: "no_flagged_change",
      current: { observedHours: 600, crashesPer1000Hours: 100 },
    });
    expect(result.trend).toHaveLength(7);
    expect(compare(input, "edge", "other").comparisons).toEqual([]);
    expect(compare([]).comparisons).toEqual([]);
  });
});
