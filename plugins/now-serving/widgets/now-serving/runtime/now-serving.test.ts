import { afterEach, describe, expect, it } from "vitest";
import {
  createManualClock,
  createTestContext,
  fixtureResources,
  mountForTest,
} from "@tilecast/widget-sdk/testing";
import counters from "../fixtures/counters.json";
import fixture from "../fixtures/default.json";
import noSource from "../fixtures/no-source.json";
import waiting from "../fixtures/waiting.json";
import widget from "./index.ts";
import {
  byCounter,
  FRESH_MS,
  MAX_COUNTERS,
  parseNowServingConfig,
} from "./now-serving.ts";

afterEach(() => document.body.replaceChildren());

function mount(
  input: { configuration: unknown; documents?: unknown },
  now = Date.parse(fixture.context.now),
) {
  const clock = createManualClock(now);
  const test = mountForTest(widget, {
    config: input.configuration,
    resources: fixtureResources({
      documents: (input.documents ?? {}) as never,
    }),
    context: createTestContext({ clock, locale: "en-US", timeZone: "UTC" }),
  });
  const root = () => test.element!.shadowRoot!;
  const settled = () =>
    (test.element as unknown as { updateComplete: Promise<unknown> })
      .updateComplete;
  return { test, clock, root, settled };
}

describe("Now Serving", () => {
  it("shows the newest call and the calls before it", async () => {
    const { test, root, settled } = mount(fixture);
    await settled();
    expect(root().querySelector(".ticket")?.textContent.trim()).toBe("A47");
    expect(root().querySelector(".counter")?.textContent).toBe("Window 2");
    const rows = [...root().querySelectorAll(".recent li")];
    expect(rows).toHaveLength(6);
    expect(rows[0]?.textContent).toContain("A46");
    expect(test.states.at(-1)).toEqual({ state: "ready" });
    test.dispose();
  });

  it("fills with the accent color for a moment after a call", async () => {
    const called = Date.parse("2026-12-16T15:18:40Z");
    const { test, clock, root, settled } = mount(fixture, called + 2_000);
    await settled();
    expect(root().querySelector(".now[data-fresh]")).not.toBeNull();
    clock.advance(FRESH_MS);
    await settled();
    expect(root().querySelector(".now[data-fresh]")).toBeNull();
    test.dispose();
  });

  it("gives each counter one row, in the order of their names", async () => {
    const { test, root, settled } = mount(counters);
    await settled();
    expect(
      [...root().querySelectorAll(".board li")].map((row) =>
        [...row.querySelectorAll("span")].map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["Window 1", "A46"],
      ["Window 2", "A47"],
      ["Window 3", "A45"],
    ]);
    test.dispose();
  });

  it("asks people to take a number before the first call", async () => {
    const { test, root, settled } = mount(waiting);
    await settled();
    expect(root().textContent).toContain("Please take a number");
    expect(test.states.at(-1)).toEqual({ state: "ready" });
    test.dispose();
  });

  it("is empty without a queue", async () => {
    const { test, settled } = mount(noSource);
    await settled();
    expect(test.states.at(-1)).toMatchObject({ state: "empty" });
    test.dispose();
  });

  it("sorts counters as people count them and keeps the busiest", () => {
    const calls = Array.from({ length: 20 }, (_, index) => ({
      id: String(index),
      ticket: String(index),
      counter: `Window ${index + 1}`,
      atMs: -index,
    }));
    const rows = byCounter(calls, "en-US");
    expect(rows).toHaveLength(MAX_COUNTERS);
    expect(rows.at(1)?.counter).toBe("Window 2");
    expect(rows.at(-1)?.counter).toBe("Window 12");
  });

  it("rejects a view it does not know", () => {
    expect(parseNowServingConfig({ view: "wall" }).ok).toBe(false);
    expect(parseNowServingConfig({ heading: "" })).toMatchObject({
      ok: true,
      config: { heading: "", ticketField: "ticket", view: "latest" },
    });
  });
});
