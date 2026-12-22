import { describe, expect, it } from "vitest";
import {
  addDays,
  firstWeekday,
  formatDateRange,
  formatHour,
  minutesOfDay,
  startOfWeek,
  weekdayOf,
  zonedMidnight,
} from "../src/index.ts";

describe("calendar days", () => {
  it("steps over month, year and leap-day edges", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("finds the start of the week for each first day", () => {
    expect(weekdayOf("2026-12-15")).toBe(2);
    expect(startOfWeek("2026-12-15", 0)).toBe("2026-12-13");
    expect(startOfWeek("2026-12-15", 1)).toBe("2026-12-14");
    expect(startOfWeek("2026-12-15", 6)).toBe("2026-12-12");
  });

  it("finds local midnight on both sides of a clock change", () => {
    const zone = "America/New_York";
    const at = (day: string) =>
      new Date(zonedMidnight(Date.parse(`${day}T00:00:00Z`), zone))
        .toISOString()
        .slice(0, 16);
    expect(at("2026-03-08")).toBe("2026-03-08T05:00");
    expect(at("2026-03-09")).toBe("2026-03-09T04:00");
    expect(at("2026-11-01")).toBe("2026-11-01T04:00");
    expect(at("2026-11-02")).toBe("2026-11-02T05:00");
  });

  it("reads local minutes, with midnight as zero", () => {
    const at = Date.parse("2026-12-15T05:00:00Z");
    expect(minutesOfDay(at, "America/New_York")).toBe(0);
    expect(minutesOfDay(at, "Asia/Kolkata")).toBe(10 * 60 + 30);
  });

  it("takes the first weekday from the region", () => {
    expect(firstWeekday("en-US")).toBe(0);
    expect(firstWeekday("en-GB")).toBe(1);
    expect(firstWeekday("fr")).toBe(1);
    expect(firstWeekday("ar-EG")).toBe(6);
  });

  it("formats an hour and a range of days", () => {
    const at = Date.parse("2026-12-15T21:00:00Z");
    const zone = { locale: "en-US", timeZone: "UTC" };
    expect(formatHour(at, { ...zone, hourCycle: "h12" })).toBe("9 PM");
    expect(formatHour(at, { ...zone, hourCycle: "h23" })).toMatch(/^21/);
    expect(
      formatDateRange(
        Date.parse("2026-12-14T00:00:00Z"),
        Date.parse("2026-12-18T00:00:00Z"),
        zone,
      ),
    ).toMatch(/^Dec 14\s*–\s*18$/u);
  });
});
