import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  expectationFor,
  meaningfulProgress,
  ProgressTracker,
  type ProgressExpectation,
} from "./progress";

const corpus = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/player-contracts/fixtures/progress-evidence.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  itemExpectations: Record<string, ProgressExpectation>;
  unlistedItem: ProgressExpectation;
  kinds: string[];
  meaningful: Record<ProgressExpectation, string[]>;
};

describe("meaningful progress", () => {
  it("follows the shared corpus Player Core runs", () => {
    for (const [kind, owed] of Object.entries(corpus.itemExpectations)) {
      expect(expectationFor(kind), kind).toBe(owed);
    }
    for (const [expectation, listed] of Object.entries(corpus.meaningful)) {
      for (const kind of corpus.kinds) {
        expect(
          meaningfulProgress(kind, expectation as ProgressExpectation),
          `${kind} for ${expectation}`,
        ).toBe(listed.includes(kind));
      }
    }
  });

  it("counts only the presented activation's evidence, and starts over with each one", () => {
    const tracker = new ProgressTracker();
    tracker.activate([
      { id: "still", kind: "image" },
      { id: "page", kind: "website" },
    ]);
    expect(tracker.state(true, false)).toBe("waiting_for_progress");
    expect(tracker.observe("website-alive", "page", 1)).toBe(false);
    expect(tracker.observe("widget-empty", "still", 2)).toBe(false);
    expect(tracker.lastProgressAtMs).toBeUndefined();
    // An item outside the activation owes nothing richer than liveness.
    expect(corpus.unlistedItem).toBe("indefinite");
    expect(tracker.observe("website-alive", "other", 3)).toBe(true);
    expect(tracker.observe("image-shown", "still", 4)).toBe(true);
    expect(tracker.lastProgressAtMs).toBe(4);
    expect(tracker.state(true, false)).toBe("healthy");
    expect(tracker.state(false, false)).toBe("starting");
    expect(tracker.state(true, true)).toBe("incompatible");

    tracker.activate([{ id: "clip", kind: "video" }]);
    expect(tracker.lastProgressAtMs).toBeUndefined();
    expect(tracker.observe("frame-changed", "clip", 5)).toBe(true);
    tracker.clear();
    expect(tracker.observe("frame-changed", "clip", 6)).toBe(false);
  });
});
