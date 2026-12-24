// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestPlayer,
  type TestPlayerOptions,
} from "@tilecast/plugin-sdk/player/testing";
import manifest from "../tilecast.plugin.json";
import { barView, clockText, type BarState } from "./bar";
import bellSchedule, { TICK_MS } from "./index";

const at = (clock: string, date = "2026-12-16") =>
  Date.parse(`${date}T${clock}:00Z`);
const seconds = (clock: string, date?: string) => at(clock, date) / 1000;

const state = (over: Partial<BarState> = {}): BarState => ({
  timezone: "UTC",
  when: "always",
  leadSeconds: 600,
  warnSeconds: 120,
  showNext: true,
  displayMode: "overlay",
  heightPx: 72,
  endsText: "ends in",
  startsText: "starts in",
  nextText: "Next",
  days: [
    [
      ["1st Period", seconds("08:00"), seconds("09:00")],
      ["2nd Period", seconds("09:05"), seconds("10:00")],
      ["A Lunch", seconds("09:05"), seconds("09:35")],
    ],
    [
      [
        "1st Period",
        seconds("10:00", "2026-12-17"),
        seconds("11:00", "2026-12-17"),
      ],
    ],
  ],
  ...over,
});

describe("barView", () => {
  it.each([
    ["07:29", null],
    ["07:45", "1st Period starts in"],
    ["08:30", "1st Period ends in"],
    ["09:02", "2nd Period starts in"],
    ["09:10", "A Lunch ends in"],
    ["09:40", "2nd Period ends in"],
    ["10:00", null],
  ])("at %s", (clock, expected) => {
    const view = barView(state(), at(clock));
    expect(view && `${view.name} ${view.words}`).toBe(expected);
  });

  it("follows the next day's own bells", () => {
    expect(barView(state(), at("08:30", "2026-12-17"))).toBeNull();
    expect(barView(state(), at("10:15", "2026-12-17"))?.remainingMs).toBe(
      45 * 60_000,
    );
  });

  it("waits for the last minutes when asked to", () => {
    const ending = state({ when: "ending" });
    expect(barView(ending, at("08:49"))).toBeNull();
    expect(barView(ending, at("08:51"))?.name).toBe("1st Period");
  });

  it("empties over the period and warns near the bell", () => {
    expect(barView(state(), at("08:15"))).toMatchObject({
      fraction: 0.75,
      warning: false,
      next: { name: "2nd Period", startMs: at("09:05") },
    });
    expect(barView(state(), at("08:58"))?.warning).toBe(true);
  });

  it("writes the time left", () => {
    expect(clockText(65_000)).toBe("1:05");
    expect(clockText(3_661_000)).toBe("1:01:01");
  });
});

describe("Bell Schedule bar", () => {
  const surfaces = manifest.player.runtime
    .surfaces as TestPlayerOptions["surfaces"];
  const entry = (value: BarState, id = "s1") => ({
    id,
    type: "bell_schedule_bar",
    version: 1,
    state: value as unknown as Record<string, unknown>,
    media: [],
    fonts: [],
    validUntil: null,
  });

  it("requests what its manifest declares", () => {
    expect(bellSchedule.services).toEqual(manifest.player.runtime.services);
  });

  it("holds the strip through the day and lets go after the last bell", () => {
    const test = createTestPlayer(bellSchedule, {
      surfaces,
      now: at("08:58") - 30_000,
    });
    test.setState([entry(state())]);
    const bar = test
      .container("bar", "strip.bottom")
      .querySelector(".tc-bell-schedule")!;
    expect(test.claims("bar")).toEqual([
      {
        slot: "strip.bottom",
        priority: -1,
        heightPx: 72,
        displayMode: "overlay",
      },
    ]);
    test.grant("bar", ["strip.bottom"]);
    expect(bar.textContent).toMatch(
      /^1st Period ends in 2:30 Next 2nd Period 0?9:05/,
    );
    test.advance(TICK_MS * 30);
    test.grant("bar", ["strip.bottom"]);
    expect(bar.classList.contains("tc-bell-schedule--warning")).toBe(true);
    test.advance(at("10:00") - at("08:58"));
    expect(test.claims("bar")).toEqual([]);
  });

  it("shows the first bell of two schools on one screen", () => {
    const test = createTestPlayer(bellSchedule, { surfaces, now: at("08:30") });
    test.setState([
      entry(state()),
      entry(
        state({ days: [[["Block A", seconds("08:00"), seconds("08:40")]]] }),
        "s2",
      ),
    ]);
    test.grant("bar", ["strip.bottom"]);
    expect(test.container("bar", "strip.bottom").textContent).toContain(
      "Block A ends in 10:00",
    );
  });

  describe("motion", () => {
    const original = Element.prototype.animate;
    afterEach(() => {
      Element.prototype.animate = original;
    });

    /** Starts at `clock`, and returns what moved and how to go on. */
    function play(clock: string, reducedMotion = false) {
      const moved: string[] = [];
      const running: EventTarget[] = [];
      Element.prototype.animate = vi.fn(function (this: Element) {
        const leaving = this.classList.contains("tc-bell-schedule__leaving");
        moved.push(
          (leaving ? "old " : "") +
            this.classList[0]!.replace("tc-bell-schedule__", ""),
        );
        const animation = new EventTarget();
        running.push(animation);
        return animation;
      }) as never;
      const test = createTestPlayer(bellSchedule, {
        surfaces,
        now: at(clock),
        reducedMotion,
      });
      test.setState([entry(state())]);
      const bar = test
        .container("bar", "strip.bottom")
        .querySelector(".tc-bell-schedule")!;
      const step = (seconds: number) => {
        moved.length = 0;
        test.advance(TICK_MS * seconds);
        test.grant("bar", test.claims("bar").length ? ["strip.bottom"] : []);
        return [...moved];
      };
      return { bar, step, running, first: step(0) };
    }

    it("comes in, then rolls only the digits that changed", () => {
      const { first, step } = play("08:30");
      expect(first).toEqual(["now", ...Array(5).fill("digit"), "next"]);
      expect(step(1)).toEqual(Array(4).fill(["was", "is"]).flat());
      expect(step(1)).toEqual(["was", "is"]);
    });
    it("swaps the text at a bell and drops the old copy", () => {
      const { bar, step, running } = play("08:59");
      step(58);
      expect(step(1)).toEqual(["was", "is", "value"]);
      const moved = step(1);
      expect(moved.slice(0, 2)).toEqual(["old now", "old next"]);
      expect(bar.classList.contains("tc-bell-schedule--bell")).toBe(true);
      for (const animation of running)
        animation.dispatchEvent(new Event("finish"));
      expect(bar.querySelector(".tc-bell-schedule__leaving")).toBeNull();
      step(1);
      expect(bar.classList.contains("tc-bell-schedule--bell")).toBe(false);
    });
    it("stays still with reduced motion", () => {
      const { first, step } = play("08:59", true);
      expect([...first, ...step(59), ...step(1)]).toEqual([]);
    });
  });
});
