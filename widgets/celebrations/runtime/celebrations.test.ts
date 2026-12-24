import { afterEach, describe, expect, it } from "vitest";
import {
  fixtureResources,
  mountForTest,
  createManualClock,
  createTestContext,
} from "@tilecast/widget-sdk/testing";
import fixture from "../fixtures/default.json";
import nobody from "../fixtures/empty.json";
import photos from "../fixtures/photos.json";
import widget from "./index.ts";
import {
  celebrationKind,
  celebrationsAt,
  dayInYear,
  type CelebrationKind,
  type CelebrationRecord,
} from "./model.ts";

afterEach(() => document.body.replaceChildren());

const person = (
  name: string,
  kind: CelebrationKind,
  date: string,
): CelebrationRecord => ({
  id: name,
  name,
  kind,
  type: kind,
  note: "",
  photo: "",
  date,
});

const on = (
  day: string,
  records: CelebrationRecord[],
  options: { daysAhead?: number; showYears?: boolean } = {},
) =>
  celebrationsAt(records, {
    nowMs: Date.parse(`${day}T17:00:00Z`),
    timeZone: "America/New_York",
    daysAhead: 14,
    showYears: true,
    ...options,
  });

describe("who is celebrated", () => {
  it("repeats a birthday every year without an age", () => {
    const [entry] = on("2026-12-15", [
      person("Dana", "birthday", "1990-12-15"),
    ]);
    expect(entry).toMatchObject({ today: true, years: null });
  });

  it("looks across the new year", () => {
    const [entry] = on("2026-12-28", [
      person("Lee", "anniversary", "2020-01-04"),
    ]);
    expect(entry).toMatchObject({ day: "2027-01-04", today: false, years: 7 });
  });

  it("keeps February 29 on the 28th in other years", () => {
    expect(dayInYear("2000-02-29", 2028)).toBe("2028-02-29");
    expect(dayInYear("2000-02-29", 2027)).toBe("2027-02-28");
  });

  it("does not call a start date an anniversary", () => {
    expect(
      on("2026-12-15", [person("Ana", "anniversary", "2026-12-15")]),
    ).toEqual([]);
  });

  it("welcomes a new person for a week, once", () => {
    const records = [person("Priya", "welcome", "2026-12-14")];
    expect(on("2026-12-13", records)[0]).toMatchObject({ today: false });
    expect(on("2026-12-20", records)[0]).toMatchObject({ today: true });
    expect(on("2026-12-21", records)).toEqual([]);
    expect(on("2027-12-14", records)).toEqual([]);
  });

  it("limits how far ahead it looks, today first", () => {
    const records = [
      person("Zoe", "birthday", "2000-12-18"),
      person("Abe", "birthday", "2000-12-16"),
      person("Dana", "birthday", "2000-12-15"),
    ];
    const names = (daysAhead: number) =>
      on("2026-12-15", records, { daysAhead }).map(({ name }) => name);
    expect(names(14)).toEqual(["Dana", "Abe", "Zoe"]);
    expect(names(1)).toEqual(["Dana", "Abe"]);
    expect(names(0)).toEqual(["Dana"]);
  });
});

it("reads the occasion from ordinary words", () => {
  expect(celebrationKind("")).toBe("birthday");
  expect(celebrationKind("Work Anniversary")).toBe("anniversary");
  expect(celebrationKind("New hire")).toBe("welcome");
  expect(celebrationKind("Newsletter award")).toBe("other");
});

const mount = async (value: typeof fixture) => {
  const test = mountForTest(widget, {
    config: value.configuration,
    resources: fixtureResources({ documents: value.documents as never }),
    context: createTestContext({
      clock: createManualClock(Date.parse(value.context.now)),
      locale: "en-US",
      timeZone: "America/New_York",
    }),
  });
  await (test.element as unknown as { updateComplete: Promise<unknown> })
    .updateComplete;
  return test;
};

it("shows today's person and the ones coming up", async () => {
  const test = await mount(fixture);
  expect(test.states.at(-1)).toEqual({ state: "ready" });
  const root = test.element!.shadowRoot!;
  expect(root.querySelector(".today")!.textContent).toContain("Dana Whitfield");
  expect(root.querySelector(".next")!.textContent).toContain("12 years");
});

it("reports empty when nobody is in range, so a playlist can skip it", async () => {
  const test = await mount(nobody as never);
  expect(test.states.at(-1)).toEqual({
    state: "empty",
    reason: "nobody_in_range",
  });
});

it("shows a granted photo, and the icon for everyone else", async () => {
  const test = mountForTest(widget, {
    config: photos.configuration,
    resources: fixtureResources({
      documents: photos.documents as never,
      media: photos.media,
    }),
    context: createTestContext({
      clock: createManualClock(Date.parse(photos.context.now)),
      locale: "en-US",
      timeZone: "America/New_York",
    }),
  });
  const element = test.element as unknown as {
    updateComplete: Promise<unknown>;
  };
  await element.updateComplete;
  const root = test.element!.shadowRoot!;
  expect(root.querySelectorAll(".today .disc")).toHaveLength(3);
  expect(root.querySelectorAll(".today .photo img")).toHaveLength(2);

  // A photo that does not load leaves no broken image on the screen.
  root.querySelector("img")!.dispatchEvent(new Event("error"));
  await element.updateComplete;
  expect(root.querySelectorAll(".today .photo img")).toHaveLength(1);
});
