import { describe, expect, it } from "vitest";
import { foldText, searchFilter } from "../src/search.ts";

describe("local search", () => {
  it("ignores case, accents and punctuation", () => {
    expect(foldText("  José O’Brien-Núñez ")).toBe("jose obrien nunez");
    expect(foldText("Łukasz Großmann, Ph.D.")).toBe("lukasz grossmann phd");
    expect(foldText("Алёна Йорк")).toBe("алена иорк");
    // Vowel signs are not accents.
    expect(foldText("हिंदी")).toBe("हिंदी");
  });

  it("finds each word of the query at the start of a word", () => {
    const record = ["José Núñez", null, "Room 204", undefined];
    const finds = (query: string) => searchFilter(query)(record);
    expect(finds("")).toBe(true);
    expect(finds("nun jo")).toBe(true);
    expect(finds("204")).toBe(true);
    expect(finds("ose")).toBe(false);
    expect(finds("jose smith")).toBe(false);
  });
});
