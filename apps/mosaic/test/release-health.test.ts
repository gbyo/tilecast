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
  it("flags the exact inclusive one-percentage-point drop and not a smaller or unchanged share", () => {
    const comparison = (healthySeconds: number) =>
      compare(
        days.map((day) => {
          const input = daily(day, [
            ["edge", "1.0.0", 100, 0.94, 0, 10],
            ["edge", "1.1.0", 100, 0.93, 0, 10],
          ]);
          (
            input.aggregate.metrics["reliability.playback"] as RowsAggregate
          ).rows["edge/1.1.0"]!.measures.healthy = healthySeconds;
          return input;
        }),
      ).comparisons[0];
    expect(comparison(334800)).toMatchObject({
      status: "potential_regression",
      reasons: ["Healthy playback fell by at least 1 percentage point"],
    });
    expect(comparison(334801)?.status).toBe("no_flagged_change");
    expect(comparison(338400)?.status).toBe("no_flagged_change");
  });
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
        current: {
          observedHours: 300,
          crashesPer1000Hours: 30,
          playbackBuckets: 3,
        },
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
  it("weights by observed time throughout the selected aggregation range", () => {
    const input = days.map((day) =>
      daily(day, [
        ["edge", "1.0.0", 100, 1, 10, 10],
        ["edge", "1.1.0", 200, 1, 20, 10],
        ["edge", "1.2.0", 0, 0, 100, 100],
      ]),
    );
    input.unshift(daily("2026-11-20", [["edge", "1.1.0", 100, 1, 10, 10]]));
    input.unshift(daily("2026-11-19", [["edge", "1.1.0", 100, 0, 1000, 10]]));
    input.push(daily("2026-12-04", [["edge", "1.1.0", 100, 0, 1000, 10]]));
    const result = compare(input);
    expect(result.comparisons[0]).toMatchObject({
      version: "1.1.0",
      status: "no_flagged_change",
      current: {
        observedHours: 700,
        crashesPer1000Hours: 100,
        playbackBuckets: 4,
      },
    });
    expect(result.trend).toHaveLength(7);
    expect(compare(input, "edge", "other").comparisons).toEqual([]);
    expect(compare([]).comparisons).toEqual([]);
  });
  it("supports sparse report cadences without treating aggregation dates as playback days", () => {
    const input = ["2026-11-30", "2026-12-03"].map((day) =>
      daily(day, [
        ["edge", "1.0.0", 150, 1, 0, 10],
        ["edge", "1.1.0", 150, 0.95, 3, 10],
      ]),
    );
    const result = compare(input);
    expect(result).toMatchObject({ from: "2026-11-20", minPlaybackBuckets: 2 });
    expect(result.comparisons[0]).toMatchObject({
      status: "potential_regression",
      current: { observedHours: 300, playbackBuckets: 2 },
    });
    expect(compare(input.slice(1)).comparisons[0]?.status).toBe(
      "insufficient_data",
    );
  });
  it("pools zero-exposure telemetry crashes but excludes Activity-only rows", () => {
    const input = ["2026-11-29", "2026-11-30", "2026-12-01"].map((day) =>
      daily(day, [
        ["edge", "1.0.0", 100, 1, 0, 10],
        ["edge", "1.1.0", 100, 1, 0, 10],
      ]),
    );
    input.push(
      daily("2026-12-02", [
        ["edge", "1.1.0", 0, 0, 6, 100],
        ["edge", "1.2.0", 0, 0, 100, 100],
      ]),
    );
    const activity = daily("2026-12-03", []);
    (activity.aggregate.metrics["reliability.playback"] as RowsAggregate).rows[
      "edge/1.1.0"
    ] = {
      dimensions: ["edge", "1.1.0"],
      installations: 100,
      measures: { events: { "renderer.failure": 1000 } },
    };
    input.push(activity);
    const result = compare(input);
    expect(result.comparisons[0]).toMatchObject({
      version: "1.1.0",
      baseline: "1.0.0",
      status: "potential_regression",
      current: {
        observedHours: 300,
        crashes: 6,
        crashesPer1000Hours: 20,
        playbackBuckets: 3,
        peakPlaybackBucketContributors: 10,
      },
    });
    expect(result.trend).toHaveLength(7);
    expect(result.trend.at(-1)).toMatchObject({
      day: "2026-12-02",
      observedHours: 0,
      crashes: 6,
      crashesPer1000Hours: null,
      healthyShare: null,
      installations: 100,
    });
    const onlyOnePlaybackBucket = compare([input[0]!, input[3]!]);
    expect(onlyOnePlaybackBucket.comparisons[0]?.status).toBe(
      "insufficient_data",
    );
  });
});
