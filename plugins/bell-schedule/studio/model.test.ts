import { describe, expect, it } from "vitest";
import {
  bodyOf,
  dayStatus,
  draftOf,
  planDay,
  problemsOf,
  refitDay,
} from "./model";
import type { SchoolDocument } from "./types";

const names = { period: (n: number) => `Period ${n}`, lunch: "Lunch" };
const times = (rows: { start: string; end: string }[] | null) =>
  rows?.map((row) => `${row.start}-${row.end}`);

const school: SchoolDocument = {
  id: "s",
  name: "High School",
  enabled: true,
  revision: 3,
  timezone: "America/New_York",
  closedLabel: "No school",
  dayTypes: [
    { name: "A day", weekdays: [] },
    { name: "B day", weekdays: [1] },
  ],
  periods: [
    {
      dayType: "a day",
      name: "1",
      kind: "class",
      start: "08:00",
      end: "09:00",
    },
    {
      dayType: "B day",
      name: "2",
      kind: "class",
      start: "08:00",
      end: "09:00",
    },
  ],
  rotation: ["A day", "B day"],
  rotationStart: "2026-09-01",
  rotationDays: [1, 2, 3, 4, 5],
  calendar: [
    { start: "2026-12-21", end: "2027-01-01", label: "Winter break" },
    { start: "2027-01-04", dayType: "B day" },
  ],
};

describe("draft", () => {
  it("follows a renamed day type everywhere", () => {
    const draft = draftOf(school);
    draft.dayTypes[1]!.name = "Blue day";
    const body = bodyOf(draft, 3);
    expect(body.periods[1]!.dayType).toBe("Blue day");
    expect(body.periods[0]!.dayType).toBe("A day");
    expect(body.rotation).toEqual(["A day", "Blue day"]);
    expect(body.calendar).toEqual([
      { start: "2026-12-21", end: "2027-01-01", label: "Winter break" },
      { start: "2027-01-04", dayType: "Blue day" },
    ]);
    expect(body.expectedRevision).toBe(3);
  });
  it("keeps the chosen screens while the bar is off", () => {
    const draft = draftOf(school);
    draft.bar = { ...draft.bar, targetScope: "screens", targetIds: ["scr1"] };
    expect(bodyOf(draft)).toMatchObject({
      barEnabled: false,
      targetScope: "screens",
      targetIds: ["scr1"],
    });
    draft.bar.targetIds = [];
    expect(problemsOf(draft).map((problem) => problem.code)).toEqual([
      "barTargets",
    ]);
  });
  it("reports what the Server would refuse", () => {
    const draft = draftOf(school);
    expect(problemsOf(draft)).toEqual([]);
    draft.name = " ";
    draft.dayTypes[1]!.name = "a DAY";
    draft.dayTypes[0]!.periods[0]!.end = "07:00";
    draft.rotationStart = "";
    draft.calendar[0]!.end = "2026-12-01";
    expect(problemsOf(draft).map((problem) => problem.code)).toEqual([
      "nameRequired",
      "periodTimes",
      "dayTypeDuplicate",
      "rotationStart",
      "calendarDates",
    ]);
  });
});

describe("planning a day", () => {
  const plan = {
    start: "08:00",
    end: "15:00",
    classes: 7,
    passing: 5,
    lunchAfter: 4,
    lunchMinutes: 30,
  };
  it("fills the day exactly from the first bell to the last", () => {
    const day = planDay(plan, names)!;
    expect(day).toHaveLength(8);
    expect(day[0]!.start).toBe("08:00");
    expect(day.at(-1)!.end).toBe("15:00");
    expect(day[4]).toMatchObject({ name: "Lunch", kind: "lunch" });
    expect(day[5]!.name).toBe("Period 5");
  });
  it("answers null when the classes do not fit", () => {
    expect(planDay({ ...plan, end: "09:00" }, names)).toBeNull();
    expect(planDay({ ...plan, start: "" }, names)).toBeNull();
  });
  it("refits a day and keeps passing time and lunch", () => {
    const day = planDay(plan, names)!;
    const delayed = refitDay(day, "10:00", "15:00")!;
    expect(delayed[0]!.start).toBe("10:00");
    expect(delayed.at(-1)!.end).toBe("15:00");
    const lunch = delayed.find((period) => period.kind === "lunch")!;
    expect(times([lunch])).toHaveLength(1);
    const minutes = (clock: string) =>
      Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
    expect(minutes(lunch.end) - minutes(lunch.start)).toBe(30);
    delayed.slice(1).forEach((period, index) => {
      expect(minutes(period.start) - minutes(delayed[index]!.end)).toBe(5);
    });
    expect(refitDay(day, "14:00", "15:00")).toBeNull();
  });
  it("does not refit overlapping lunch waves", () => {
    const day = planDay(plan, names)!;
    day[5]!.start = "10:00";
    expect(refitDay(day, "10:00", "15:00")).toBeNull();
  });
});

describe("day status", () => {
  const periods = [
    { name: "1", start: "2026-12-16T13:00:00Z", end: "2026-12-16T14:00:00Z" },
    { name: "2", start: "2026-12-16T14:05:00Z", end: "2026-12-16T15:00:00Z" },
  ];
  it("names the period, the next one, or the end of the day", () => {
    expect(dayStatus(periods, Date.parse("2026-12-16T13:30:00Z"))).toEqual({
      phase: "period",
      name: "1",
      until: "2026-12-16T14:00:00Z",
    });
    expect(
      dayStatus(periods, Date.parse("2026-12-16T14:01:00Z")),
    ).toMatchObject({ phase: "next", name: "2" });
    expect(dayStatus(periods, Date.parse("2026-12-16T16:00:00Z"))).toEqual({
      phase: "ended",
    });
  });
});
