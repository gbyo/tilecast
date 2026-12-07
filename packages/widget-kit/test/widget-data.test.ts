import { describe, expect, it } from "vitest";
import {
  fieldRef,
  MAX_CONFIG_FIELD_LENGTH,
  optionalBoolean,
} from "../src/index.ts";

describe("Widget configuration helpers", () => {
  it("distinguishes unmapped and malformed field references", () => {
    expect(fieldRef(undefined)).toBe("");
    expect(fieldRef(null)).toBe("");
    expect(fieldRef("")).toBe("");
    expect(fieldRef(42)).toBeNull();
    expect(fieldRef({ key: "title" })).toBeNull();
    expect(fieldRef(" title ")).toBe(" title ");
    const maximum = "a".repeat(MAX_CONFIG_FIELD_LENGTH);
    expect(fieldRef(maximum)).toBe(maximum);
    expect(fieldRef(maximum + "a")).toBeNull();
    expect(fieldRef("ab", 2)).toBe("ab");
    expect(fieldRef("abc", 2)).toBeNull();
  });

  it("uses a boolean default only for omitted values", () => {
    expect(optionalBoolean(undefined, true)).toBe(true);
    expect(optionalBoolean(undefined, false)).toBe(false);
    expect(optionalBoolean(true, false)).toBe(true);
    expect(optionalBoolean(false, true)).toBe(false);
    for (const invalid of [null, 0, 1, "", "true", "false", {}]) {
      expect(optionalBoolean(invalid, true)).toBeNull();
    }
  });
});
