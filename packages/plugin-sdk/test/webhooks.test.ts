import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fetchBackPatternProblem } from "../src/webhooks";

// The Go SDK runs the same fixture (go/plugin/webhook_pattern_test.go), so a
// pattern is valid in both or in neither.
const fixture = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "..", "testdata", "fetch-back-patterns.json"),
    "utf8",
  ),
) as { accept: string[]; refuse: string[] };

describe("fetch-back patterns", () => {
  it.each(fixture.accept)("accepts %s", (pattern) => {
    expect(fetchBackPatternProblem(pattern)).toBeUndefined();
  });
  it.each(fixture.refuse)("refuses %s", (pattern) => {
    expect(fetchBackPatternProblem(pattern)).toBeDefined();
  });
});
