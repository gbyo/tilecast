import { describe, expect, it } from "vitest";
import { VisitorHold, changesOverride } from "./visitor-hold";

const visit = { activation: null, away: false, pages: 1, actions: [] };

const setup = () => {
  const clock = { ms: 0 };
  const hold = new VisitorHold(() => clock.ms);
  const start = (sessionId: string) =>
    hold.report({
      ...visit,
      sessionId,
      state: "active",
      privateInput: false,
      maxSessionSeconds: 300,
    });
  const end = (sessionId: string) =>
    hold.report({
      ...visit,
      sessionId,
      state: "ended",
      reason: "idle_timeout",
    });
  return { clock, hold, start, end };
};

describe("a content change during a visit", () => {
  it("waits for one visitor, not for a line of visitors", () => {
    const { hold, start, end } = setup();
    expect(hold.holds(false)).toBe(false);
    start("a");
    expect(hold.holds(false)).toBe(true);
    expect(hold.holds(false)).toBe(true);
    expect(end("a")).toBe(true);
    start("b");
    expect(hold.holds(false)).toBe(false);
    hold.settled();
    expect(hold.holds(false)).toBe(true);
  });

  it("does not wait past the session limit, even if the report repeats", () => {
    const { clock, hold, start } = setup();
    start("a");
    clock.ms = 299_999;
    start("a");
    expect(hold.holds(false)).toBe(true);
    clock.ms = 300_000;
    expect(hold.holds(false)).toBe(false);
  });

  it("does not wait when the change is urgent or nobody is there", () => {
    const { hold, start, end } = setup();
    start("a");
    expect(hold.holds(true)).toBe(false);
    expect(end("other")).toBe(false);
    expect(end("a")).toBe(false);
    start("b");
    hold.presented();
    expect(hold.holds(false)).toBe(false);
  });

  it("treats the start and the end of an override as urgent", () => {
    expect(changesOverride("schedule", "takeover")).toBe(true);
    expect(changesOverride("quick_present", "direct")).toBe(true);
    expect(changesOverride("quick_present", undefined)).toBe(true);
    expect(changesOverride("schedule", "direct")).toBe(false);
    expect(changesOverride(undefined, undefined)).toBe(false);
  });
});
