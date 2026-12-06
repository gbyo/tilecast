import { describe, expect, it } from "vitest";
import corpus from "../../../packages/player-contracts/fixtures/server-url-policy.json";
import {
  normalizeServerUrl,
  setupFragment,
  studioSetupUrl,
} from "../public/address.js";

const KEY = "A".repeat(1622);
const ID = "A".repeat(22);

describe("server address policy", () => {
  it.each(corpus.cases)("$name", (testCase) => {
    const result = normalizeServerUrl(testCase.input);
    expect(result.ok).toBe(testCase.accepted);
    if (result.ok) expect(result.url).toBe(testCase.normalized);
  });
});

describe("setup fragment", () => {
  it("returns the canonical fragment", () => {
    expect(setupFragment(`#k=${KEY}&r=${ID}&v=2&extra=1`)).toBe(
      `v=2&r=${ID}&k=${KEY}`,
    );
  });

  it.each([
    ["no fragment", ""],
    ["another version", `#v=1&r=${ID}&k=${KEY}`],
    ["a short code", `#v=2&r=${ID.slice(1)}&k=${KEY}`],
    ["a short key", `#v=2&r=${ID}&k=A${"x".repeat(43)}`],
    ["a missing key", `#v=2&r=${ID}`],
  ])("rejects %s", (_, hash) => {
    expect(setupFragment(hash)).toBeNull();
  });

  it("builds the Studio setup URL", () => {
    expect(studioSetupUrl("https://signage.example.org", `v=2&r=${ID}`)).toBe(
      `https://signage.example.org/screens/setup#v=2&r=${ID}`,
    );
  });
});
