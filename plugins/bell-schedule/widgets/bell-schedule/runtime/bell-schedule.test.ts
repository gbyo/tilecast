import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createManualClock,
  createTestContext,
  fixtureResources,
  mountForTest,
} from "@tilecast/widget-sdk/testing";
import after from "../fixtures/after.json";
import before from "../fixtures/before.json";
import closed from "../fixtures/closed.json";
import fixture from "../fixtures/default.json";
import minutes from "../fixtures/minutes.json";
import passing from "../fixtures/passing.json";
import stale from "../fixtures/stale.json";
import widget from "./index.ts";
import {
  bellState,
  countdownText,
  MAX_ROWS,
  nextBell,
  parseBellScheduleConfig,
  visibleRows,
  type BellPeriod,
} from "./bell-schedule.ts";

afterEach(() => document.body.replaceChildren());

const at = (clock: string) => Date.parse(`2026-12-16T${clock}Z`);
const period = (name: string, start: string, end: string): BellPeriod => ({
  id: name,
  name,
  closed: false,
  dayType: "Regular",
  startMs: at(start),
  endMs: at(end),
});

describe("bell state", () => {
  const day = [
    period("1", "08:00:00", "09:00:00"),
    period("2", "09:05:00", "11:00:00"),
    period("A lunch", "10:00:00", "10:30:00"),
  ];
  it("follows the day from before school to after it", () => {
    expect(bellState(day, at("07:30:00"), "UTC")).toMatchObject({
      phase: "before",
      next: { name: "1" },
      span: { endMs: at("08:00:00") },
    });
    // Hours away, the time is more useful than a countdown.
    expect(bellState(day, at("01:00:00"), "UTC").span).toBeNull();
    // A period starts on its first instant and ends before its last.
    expect(bellState(day, at("08:00:00"), "UTC").phase).toBe("period");
    expect(bellState(day, at("09:00:00"), "UTC")).toMatchObject({
      phase: "passing",
      span: { startMs: at("09:00:00"), endMs: at("09:05:00") },
    });
    expect(bellState(day, at("11:00:00"), "UTC").phase).toBe("after");
  });
  it("counts down to the end that comes first of overlapping periods", () => {
    const state = bellState(day, at("10:10:00"), "UTC");
    expect(state.current.map((item) => item.name)).toEqual(["A lunch", "2"]);
    expect(state.span?.endMs).toBe(at("10:30:00"));
  });
  it("uses the local day", () => {
    // 04:30Z on the 17th is still the 16th in New York.
    const late = Date.parse("2026-12-17T04:30:00Z");
    expect(bellState(day, late, "America/New_York").phase).toBe("after");
    expect(bellState(day, late, "UTC").phase).toBe("unknown");
  });
  it("finds the next bell", () => {
    expect(nextBell(day, at("09:02:00"))).toBe(at("09:05:00"));
    expect(nextBell(day, at("11:00:00"))).toBeNull();
  });
  it("drops ended periods first from a long day", () => {
    const long = Array.from({ length: 15 }, (_, index) =>
      period(
        String(index),
        `0${Math.floor(index / 6)}:${(index % 6) * 10 || "00"}:00`,
        `0${Math.floor(index / 6)}:${(index % 6) * 10 + 5 === 5 ? "05" : (index % 6) * 10 + 5}:00`,
      ),
    );
    expect(visibleRows(long, at("00:00:00"))[0]!.name).toBe("0");
    const rows = visibleRows(long, at("00:26:00"));
    expect(rows).toHaveLength(MAX_ROWS);
    expect(rows[0]!.name).toBe("3");
    expect(visibleRows(long, at("05:00:00")).at(-1)!.name).toBe("14");
  });
});

describe("countdown", () => {
  it("never shows zero while time is left", () => {
    expect(countdownText(61_000, "seconds")).toBe("1:01");
    expect(countdownText(400, "seconds")).toBe("0:01");
    expect(countdownText(3_725_000, "seconds")).toBe("1:02:05");
    expect(countdownText(61_000, "minutes")).toBe("2");
    expect(countdownText(90 * 60_000, "minutes")).toBe("90");
  });
});

describe("configuration", () => {
  it("bounds text and refuses unknown choices", () => {
    const parsed = parseBellScheduleConfig({
      passingLabel: "x".repeat(200),
      afterLabel: "",
      accent: "red",
    });
    expect(parsed.ok && parsed.config.passingLabel.length).toBe(40);
    expect(parsed.ok && parsed.config.afterLabel).toBe("School is out");
    expect(parsed.ok && parsed.config.accent).toBeNull();
    expect(parseBellScheduleConfig({ countdown: "days" }).ok).toBe(false);
    expect(parseBellScheduleConfig(null).ok).toBe(false);
  });
});

type Input = {
  configuration: unknown;
  documents?: unknown;
  context: { now: string };
};

async function mount(
  input: Input,
  now = input.context.now,
  reducedMotion = true,
) {
  const clock = createManualClock();
  clock.setNow(Date.parse(now));
  const test = mountForTest(widget, {
    config: input.configuration,
    resources: fixtureResources({ documents: input.documents as never }),
    context: createTestContext({
      clock,
      timeZone: "UTC",
      locale: "en-US",
      hourCycle: "h23",
      reducedMotion,
    }),
  });
  const element = test.element as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  await element.updateComplete;
  const read = () =>
    (element.shadowRoot!.querySelector(".tc-root")!.textContent ?? "").replace(
      /\s+/g,
      " ",
    );
  return { ...test, clock, element, read };
}

describe("bell schedule", () => {
  it("shows the period, the time left, the next one, and the day", async () => {
    const test = await mount(fixture);
    const text = test.read();
    expect(text).toContain("3rd Period");
    expect(text).toContain("24:18");
    expect(text).toContain("Next Lunch");
    const rows = [...test.element.shadowRoot!.querySelectorAll(".row")];
    expect(rows).toHaveLength(9);
    expect(
      rows.filter((row) => row.getAttribute("data-state") === "now"),
    ).toHaveLength(1);
    expect(test.states.at(-1)).toEqual({ state: "ready" });
    test.dispose();
  });
  it("moves on by itself when the bell rings", async () => {
    const test = await mount(fixture, "2026-12-16T11:00:59.500Z");
    expect(test.read()).toContain("3rd Period");
    test.clock.advance(600);
    await test.element.updateComplete;
    expect(
      test.element.shadowRoot!.querySelector(".name")!.textContent,
    ).toContain("Lunch");
    test.dispose();
  });
  it("reads times in the school's zone, not the organization's", async () => {
    const document = structuredClone(Object.values(fixture.documents)[0]!);
    for (const record of document.datasets[0]!.records) {
      (record.values as Record<string, unknown>)["timezone"] = {
        text: "America/New_York",
      };
    }
    const test = await mount({
      ...fixture,
      documents: { [fixture.configuration.dataSourceId]: document },
    });
    // 11:01Z is 06:01 in New York.
    expect(test.read()).toContain("06:01");
    expect(test.read()).not.toContain("11:01");
    test.dispose();
  });
  it("counts down to the next class between classes", async () => {
    const test = await mount(passing);
    expect(test.read()).toContain("Passing period");
    expect(test.read()).toContain("2:51");
    expect(test.read()).toContain("5th Period");
    test.dispose();
  });
  it("covers before school, after school, and a closed day", async () => {
    let test = await mount(before);
    expect(test.read()).toContain("Before school 1st Period 28:40");
    test.dispose();
    test = await mount(after);
    expect(test.read()).toContain("School is out");
    expect(test.read()).toContain("Thursday");
    test.dispose();
    test = await mount(closed);
    expect(test.read()).toContain("Snow day");
    expect(test.read()).toContain("Monday");
    // The next school day takes the list.
    expect(
      test.element.shadowRoot!.querySelector(".row.heading")!.textContent,
    ).toContain("Monday · Regular day");
    test.dispose();
  });
  it("counts whole minutes and hides the day when asked", async () => {
    const test = await mount(minutes);
    expect(test.read()).toContain("63 min");
    expect(test.element.shadowRoot!.querySelector(".row")).toBeNull();
    test.dispose();
  });
  it("says when the data is old, and is empty when it has run out", async () => {
    const old = await mount(stale);
    expect(old.read()).toContain("out of date");
    old.dispose();
    const ended = await mount(fixture, "2027-01-20T10:00:00Z");
    expect(ended.states.at(-1)).toEqual({
      state: "empty",
      reason: "no_current",
    });
    ended.dispose();
  });
});

describe("motion", () => {
  const original = Element.prototype.animate;
  afterEach(() => {
    Element.prototype.animate = original;
  });

  /** Mounts just before `bell` and returns what moves in the second after it. */
  async function ring(bell: string, reducedMotion = false) {
    const moved: { part: string; frames: Keyframe[] }[] = [];
    Element.prototype.animate = vi.fn(function (
      this: Element,
      frames: Keyframe[],
    ) {
      const period = this.closest<HTMLElement>(".row")?.dataset["period"];
      const part = this.classList[0]!;
      moved.push({
        part: [this.closest(".leaving") ? "old" : "", part, period?.slice(-2)]
          .filter(Boolean)
          .join(" "),
        frames,
      });
      return Object.assign(new EventTarget(), { cancel: () => {} });
    }) as never;
    const start = new Date(at(bell) - 400).toISOString();
    const test = await mount(fixture, start, reducedMotion);
    expect(moved).toEqual([]);
    test.clock.advance(1_000);
    await test.element.updateComplete;
    const text =
      test.element.shadowRoot!.querySelector(".bell > .now")!.textContent!;
    test.dispose();
    return { moved, parts: moved.map(({ part }) => part), text };
  }

  it("swaps the sign and slides the highlight at a bell", async () => {
    // 3rd Period ends as Lunch starts.
    const { moved, parts, text } = await ring("11:01:00");
    expect(parts).toEqual([
      ...["old name", "old left", "old ends", "old next"],
      "name",
      ...Array<string>(5).fill("digit"),
      ...["ends", "next", "fill", "mark 04", "mark 05"],
    ]);
    expect(moved.at(-1)!.frames.at(-1)).toMatchObject({
      top: "0px",
      bottom: "0px",
    });
    expect(text).toContain("Lunch");
    expect(text).not.toContain("3rd Period");
  });
  it("leaves the highlight to its own transition when a break starts", async () => {
    const { parts } = await ring("11:31:00");
    expect(parts).toContain("status");
    expect(parts.filter((part) => part.startsWith("mark"))).toEqual([]);
  });
  it("deals the rows of the next school day after the last bell", async () => {
    const { parts } = await ring("15:00:00");
    expect(parts).toContain("old left");
    expect(parts.filter((part) => /^row/.test(part)).length).toBe(10);
  });
  it("rolls only the digits that changed between bells", async () => {
    expect((await ring("10:36:42")).parts).toEqual(["was", "is"]);
  });
  it("beats in the last seconds", async () => {
    expect((await ring("11:00:55")).parts).toEqual(["was", "is", "left"]);
  });
  it("stays still with reduced motion", async () => {
    expect((await ring("11:01:00", true)).parts).toEqual([]);
    expect((await ring("11:00:55", true)).parts).toEqual([]);
  });
});
