import { describe, expect, it } from "vitest";
import { testPatternSize } from "./testPattern";

describe("display test pattern size", () => {
  it("uses the reported resolution", () => {
    expect(testPatternSize({ screenWidth: 1280, screenHeight: 720 })).toEqual({
      width: 1280,
      height: 720,
    });
  });
  it("keeps portrait displays portrait", () => {
    expect(testPatternSize({ screenWidth: 1080, screenHeight: 1920 })).toEqual({
      width: 1080,
      height: 1920,
    });
  });
  it("scales larger displays down to 4K with the same aspect ratio", () => {
    expect(testPatternSize({ screenWidth: 7680, screenHeight: 4320 })).toEqual({
      width: 3840,
      height: 2160,
    });
  });
  it("falls back to 1080p when nothing usable was reported", () => {
    expect(testPatternSize({ screenWidth: 0, screenHeight: 0 })).toEqual({
      width: 1920,
      height: 1080,
    });
  });
});
