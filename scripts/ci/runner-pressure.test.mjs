import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chooseMode,
  estimateDemand,
  modeForDemand,
  runnerLimit,
} from "./runner-pressure.mjs";

test("Pro capacity thresholds and configurable limits", () => {
  assert.equal(runnerLimit(), 40);
  assert.equal(runnerLimit("20"), 20);
  assert.throws(() => runnerLimit("0"));
  assert.throws(() => runnerLimit("NaN"));
  for (const [demand, mode] of [
    [0, "parallel"],
    [19, "parallel"],
    [20, "reduced"],
    [31, "reduced"],
    [32, "compact"],
    [40, "compact"],
  ])
    assert.equal(modeForDemand(demand), mode);
  assert.equal(modeForDemand(16, 20), "compact");
});

test("count active jobs and pending runs without double counting runs", async () => {
  const get = async (path) => {
    if (path.startsWith("runs?")) {
      const workflow_runs = path.includes("in_progress")
        ? [{ id: 1 }]
        : path.includes("queued")
          ? [{ id: 1 }, { id: 2 }]
          : [];
      return { workflow_runs, total_count: workflow_runs.length };
    }
    const jobs = path.includes("/1/")
      ? [
          { status: "in_progress" },
          { status: "queued" },
          { status: "completed" },
        ]
      : [];
    return { jobs, total_count: jobs.length };
  };
  assert.equal(await estimateDemand(get), 3);
});

test("truncated API data is conservatively compact", async () => {
  assert.equal(
    await estimateDemand(async () => ({
      workflow_runs: [{ id: 1 }],
      total_count: 101,
    })),
    32,
  );
});

test("non-PR and override modes do not call the API; outages fail compact", async () => {
  const get = async () => {
    throw new Error("unavailable");
  };
  assert.equal(
    (await chooseMode({ event: "push", override: "compact", limit: 40, get }))
      .mode,
    "parallel",
  );
  assert.equal(
    (
      await chooseMode({
        event: "pull_request",
        override: "reduced",
        limit: 40,
        get,
      })
    ).mode,
    "reduced",
  );
  assert.equal(
    (await chooseMode({ event: "pull_request", limit: 40, get })).mode,
    "compact",
  );
  await assert.rejects(
    chooseMode({ event: "pull_request", override: "wrong", limit: 40, get }),
  );
});
