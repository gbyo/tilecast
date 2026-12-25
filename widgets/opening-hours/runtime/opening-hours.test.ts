import { afterEach, describe, expect, it } from "vitest";
import {
  createManualClock,
  createTestContext,
  fixtureResources,
  mountForTest,
} from "@tilecast/widget-sdk/testing";
import fixture from "../fixtures/default.json";
import split from "../fixtures/split.json";
import widget from "./index.ts";
import {
  hoursOn,
  openStateAt,
  parseClockTime,
  parseDays,
  parseOpeningHoursConfig,
  resolveOpeningHoursData,
  specialDaysAfter,
  type HoursRule,
} from "./model.ts";

afterEach(() => document.body.replaceChildren());

function rulesOf(value: { configuration: unknown; documents: unknown }) {
  const parsed = parseOpeningHoursConfig(value.configuration);
  if (!parsed.ok) throw new Error(parsed.problem);
  const result = resolveOpeningHoursData(
    parsed.config,
    fixtureResources({ documents: value.documents as never }),
  );
  if (result.state !== "ready") throw new Error(result.state);
  return result.data.rules;
}

const weekly = (day: string, start: number, end: number): HoursRule => ({
  date: null,
  weekdays: parseDays(day),
  period: { start: start * 60, end: end * 60 },
  text: "",
  note: "",
});

describe("reading a timetable", () => {
  it.each([
    ["weekdays", [1, 2, 3, 4, 5]],
    ["Weekend", [0, 6]],
    ["Every day", [0, 1, 2, 3, 4, 5, 6]],
    ["Mon-Fri", [1, 2, 3, 4, 5]],
    ["Friday to Sunday", [0, 5, 6]],
    ["Tue, Thu", [2, 4]],
    ["Sat & Sun", [0, 6]],
    ["date", []],
    ["", []],
  ])("reads the days of %j", (text, days) => {
    expect([...parseDays(text)].sort()).toEqual(days);
  });

  it.each([
    ["9", 540],
    ["09:00", 540],
    ["9 AM", 540],
    ["5:30 p.m.", 1050],
    ["12 am", 0],
    ["12 pm", 720],
    ["17.30", 1050],
    ["24:00", 1440],
    ["25:00", null],
    ["9:75", null],
    ["noonish", null],
  ])("reads the time %j", (text, minutes) => {
    expect(parseClockTime(text)).toBe(minutes);
  });
});

describe("the hours of a day", () => {
  it.each([
    ["date", "2026-12-25"],
    ["Friday", "2026-12-25"],
    ["friday", "2026-12-25"],
  ])("reads the date of a row whose day is %j as %j", (day, date) => {
    const documents = structuredClone(fixture.documents) as unknown as Record<
      string,
      { datasets: { records: { values: Record<string, unknown> }[] }[] }
    >;
    const { records } = Object.values(documents)[0]!.datasets[0]!;
    const row = records.find(({ values }) => values["date"])!;
    row.values["day"] = { kind: "text", text: day };
    row.values["date"] = { kind: "date", date: "2026-12-25" };
    records.splice(0, records.length, row);
    expect(
      rulesOf({ configuration: fixture.configuration, documents })[0]!.date,
    ).toBe(date);
  });

  it("prefers a date, then one weekday, then several", () => {
    const rules = rulesOf(fixture);
    expect(hoursOn(rules, "2026-12-17").periods).toEqual([
      { start: 540, end: 1080 },
    ]);
    expect(hoursOn(rules, "2026-12-18").periods).toEqual([
      { start: 540, end: 1200 },
    ]);
    expect(hoursOn(rules, "2026-12-25")).toMatchObject({
      periods: [],
      special: true,
      note: "Christmas Day",
    });
    expect(hoursOn(rules, "2026-12-20").periods).toEqual([]);
  });

  it("lists special days once the week no longer shows them", () => {
    const keys = specialDaysAfter(rulesOf(fixture), "2026-12-18", 10);
    expect(keys.map(({ key }) => key)).toEqual(["2026-12-25"]);
  });
});

describe("open or closed", () => {
  // 2026-12-15 is a Tuesday.
  it("reopens after a break on the same day", () => {
    const rules = rulesOf(split);
    expect(openStateAt(rules, "2026-12-15", 15 * 60)).toEqual({
      open: false,
      opens: { key: "2026-12-15", minutes: 1020 },
    });
  });

  it("stays open past midnight", () => {
    const rules = rulesOf(split);
    // Saturday 00:30 belongs to Friday evening.
    expect(openStateAt(rules, "2026-12-19", 30)).toEqual({
      open: true,
      until: { key: "2026-12-19", minutes: 60 },
      left: 30,
    });
  });

  it("closes at the closing minute", () => {
    const rules = [weekly("weekdays", 9, 17)];
    expect(openStateAt(rules, "2026-12-15", 1019).open).toBe(true);
    expect(openStateAt(rules, "2026-12-15", 1020).open).toBe(false);
  });

  it("looks past the weekend for the next opening", () => {
    const rules = [weekly("weekdays", 9, 17)];
    expect(openStateAt(rules, "2026-12-18", 1100)).toEqual({
      open: false,
      opens: { key: "2026-12-21", minutes: 540 },
    });
  });

  it("has no closing time when it never closes", () => {
    const rules = [weekly("daily", 0, 24)];
    expect(openStateAt(rules, "2026-12-15", 600)).toMatchObject({
      open: true,
      until: null,
    });
  });
});

describe("the Widget", () => {
  async function text(now: string, locale = "en-US") {
    const { element } = await mountForTest(widget, {
      config: fixture.configuration,
      resources: fixtureResources({ documents: fixture.documents as never }),
      context: createTestContext({
        clock: createManualClock(Date.parse(now)),
        locale,
        timeZone: "America/Chicago",
      }),
    });
    return element!
      .shadowRoot!.querySelector(".now")!
      .textContent!.replace(/\s+/gu, " ")
      .trim();
  }

  it("says how long it is open", async () => {
    expect(await text("2026-12-15T16:50:00Z")).toBe(
      "Town Library Open Until 6:00 PM",
    );
    expect(await text("2026-12-15T23:40:00Z")).toContain("Closing soon");
  });

  it("explains a holiday and names the next opening", async () => {
    expect(await text("2026-12-25T16:50:00Z")).toBe(
      "Town Library Closed Opens tomorrow at 10:00 AM Christmas Day",
    );
  });

  it("speaks the screen's language", async () => {
    expect(await text("2026-12-15T16:50:00Z", "fr-FR")).toBe(
      "Town Library Ouvert Jusqu’à 18:00",
    );
  });
});
