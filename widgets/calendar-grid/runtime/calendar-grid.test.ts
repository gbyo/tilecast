import { afterEach, describe, expect, it } from "vitest";
import {
  fixtureResources,
  mountForTest,
  createManualClock,
  createTestContext,
} from "@tilecast/widget-sdk/testing";
import fixture from "../fixtures/default.json";
import noEvents from "../fixtures/no-events.json";
import noSource from "../fixtures/no-source.json";
import week from "../fixtures/week.json";
import widget from "./index.ts";
import {
  chooseLayout,
  hourRange,
  isPast,
  layOutDay,
  parseCalendarGridConfig,
  placeEvents,
  visibleWeeks,
  type SourceEvent,
} from "./model.ts";

afterEach(() => document.body.replaceChildren());

const ZONE = "America/New_York";
const event = (
  id: string,
  start: string,
  end: string | null,
  dates = false,
): SourceEvent => ({
  id,
  title: id,
  location: "",
  startMs: Date.parse(start),
  endMs: end === null ? null : Date.parse(end),
  startIsDate: dates,
  endIsDate: dates && end !== null,
});

const mount = async (source: {
  configuration: unknown;
  documents?: unknown;
  context?: { now?: string };
}) => {
  const test = mountForTest(widget, {
    config: source.configuration,
    resources: fixtureResources({
      documents: (source.documents ?? {}) as never,
    }),
    context: createTestContext({
      clock: createManualClock(
        Date.parse(source.context?.now ?? "2026-12-15T16:00:00Z"),
      ),
      locale: "en-US",
      timeZone: ZONE,
    }),
  });
  await (test.element as unknown as { updateComplete: Promise<unknown> })
    .updateComplete;
  return test;
};

describe("weeks", () => {
  const options = {
    weekStart: "sunday" as const,
    showWeekends: true,
    locale: "en-US",
  };

  it("shows every week of the month and no other", () => {
    const weeks = visibleWeeks("month", "2026-12-15", options);
    expect(weeks).toHaveLength(5);
    expect(weeks[0]![0]).toBe("2026-11-29");
    expect(weeks[4]![6]).toBe("2027-01-02");
    // February 2026 fills four weeks exactly; May 2027 needs six.
    expect(visibleWeeks("month", "2026-02-10", options)).toHaveLength(4);
    expect(visibleWeeks("month", "2027-05-10", options)).toHaveLength(6);
  });

  it("moves a working week on when the weekend starts", () => {
    const working = {
      ...options,
      weekStart: "monday" as const,
      showWeekends: false,
    };
    expect(visibleWeeks("week", "2026-12-18", working)[0]![0]).toBe(
      "2026-12-14",
    );
    expect(visibleWeeks("week", "2026-12-19", working)[0]).toEqual([
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
      "2026-12-25",
    ]);
  });
});

describe("events", () => {
  it("reads a date-only end as the last day", () => {
    const [placed] = placeEvents(
      [event("break", "2026-12-21T00:00:00Z", "2027-01-01T00:00:00Z", true)],
      ZONE,
    );
    expect(placed).toMatchObject({
      allDay: true,
      firstDay: "2026-12-21",
      lastDay: "2027-01-01",
    });
  });

  it("reads midnight to midnight as one all-day event", () => {
    const [placed] = placeEvents(
      [event("holiday", "2026-12-25T05:00:00Z", "2026-12-26T05:00:00Z")],
      ZONE,
    );
    expect(placed).toMatchObject({
      allDay: true,
      firstDay: "2026-12-25",
      lastDay: "2026-12-25",
    });
  });

  it("keeps an event without an end until its day is over", () => {
    const [placed] = placeEvents(
      [event("bell", "2026-12-15T13:00:00Z", null)],
      ZONE,
    );
    const now = Date.parse("2026-12-15T20:00:00Z");
    expect(isPast(placed!, now, "2026-12-15")).toBe(false);
    expect(isPast(placed!, now, "2026-12-16")).toBe(true);
  });

  it("puts overlapping events side by side and later ones full width", () => {
    const placed = placeEvents(
      [
        event("a", "2026-12-15T15:00:00Z", "2026-12-15T16:30:00Z"),
        event("b", "2026-12-15T15:30:00Z", "2026-12-15T17:00:00Z"),
        event("c", "2026-12-15T18:00:00Z", "2026-12-15T19:00:00Z"),
      ],
      ZONE,
    );
    const blocks = layOutDay(placed, "2026-12-15", ZONE);
    expect(
      blocks.map(({ event: { id }, lane, lanes }) => [id, lane, lanes]),
    ).toEqual([
      ["a", 0, 2],
      ["b", 1, 2],
      ["c", 0, 1],
    ]);
    expect(hourRange({ firstHour: 11, lastHour: 12 }, blocks)).toEqual({
      first: 10,
      last: 14,
    });
  });

  it("splits an event that crosses midnight", () => {
    const placed = placeEvents(
      [event("dance", "2026-12-16T02:00:00Z", "2026-12-16T06:00:00Z")],
      ZONE,
    );
    expect(layOutDay(placed, "2026-12-15", ZONE)[0]).toMatchObject({
      from: 21 * 60,
      to: 1440,
    });
    expect(layOutDay(placed, "2026-12-16", ZONE)[0]).toMatchObject({
      from: 0,
      to: 60,
    });
  });
});

it("picks a layout the box has room for", () => {
  expect(chooseLayout("month", 7, { width: 1920, height: 1080 })).toBe("cells");
  expect(chooseLayout("month", 7, { width: 1080, height: 1920 })).toBe("dots");
  expect(chooseLayout("week", 5, { width: 1920, height: 1080 })).toBe("times");
  expect(chooseLayout("week", 5, { width: 1920, height: 200 })).toBe("row");
});

it("rejects a configuration it cannot show", () => {
  const { configuration } = fixture;
  expect(parseCalendarGridConfig(configuration).ok).toBe(true);
  expect(parseCalendarGridConfig({ ...configuration, view: "year" }).ok).toBe(
    false,
  );
});

it("marks today and lists its events", async () => {
  const test = await mount(fixture);
  expect(test.states.at(-1)).toEqual({ state: "ready" });
  const today = test.element!.shadowRoot!.querySelector(".cell.today")!;
  expect(today.querySelector(".number")!.textContent!.trim()).toBe("15");
  expect(today.textContent).toContain("Vision screening");
  test.dispose();
});

it.each([
  [3, 3, null],
  [5, 2, "+3"],
])("shows %i all-day events as %i and a count", async (total, shown, more) => {
  const documents = structuredClone(week.documents) as unknown as Record<
    string,
    { datasets: { records: unknown[] }[] }
  >;
  Object.values(documents)[0]!.datasets[0]!.records = Array.from(
    { length: total },
    (_, index) => ({
      id: `e${index}`,
      values: {
        title: { kind: "text", text: `Event ${index}` },
        startTime: { kind: "date", date: "2026-12-15" },
      },
    }),
  );
  const test = await mount({ configuration: week.configuration, documents });
  const banner = [
    ...test.element!.shadowRoot!.querySelectorAll(".banner"),
  ].find((element) => element.querySelector(".event"))!;
  expect(banner.querySelectorAll(".event")).toHaveLength(shown);
  expect(banner.querySelector(".more")?.textContent?.trim() ?? null).toBe(more);
  test.dispose();
});

it("is a plain calendar without a source, and empty when its source is gone", async () => {
  const plain = await mount(noEvents as never);
  expect(plain.states.at(-1)).toEqual({ state: "ready" });
  plain.dispose();
  const lost = await mount(noSource as never);
  expect(lost.states.at(-1)).toMatchObject({ state: "empty" });
  lost.dispose();
});
