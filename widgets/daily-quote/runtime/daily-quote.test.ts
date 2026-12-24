import { afterEach, expect, it } from "vitest";
import {
  fixtureResources,
  mountForTest,
  createManualClock,
  createTestContext,
} from "@tilecast/widget-sdk/testing";
import source from "../fixtures/source.json";
import fixture from "../fixtures/default.json";
import { FACTS, QUOTES } from "./collections.ts";
import { entryIndex } from "./daily-quote.ts";
import widget from "./index.ts";

afterEach(() => document.body.replaceChildren());

const ZONE = "America/New_York";
const at = (iso: string) => Date.parse(iso);

it("changes at local midnight and shows every entry in turn", () => {
  const index = (iso: string) => entryIndex(30, at(iso), ZONE, "day");
  expect(index("2026-12-15T05:00:00Z")).toBe(index("2026-12-16T04:59:00Z"));
  expect(index("2026-12-16T05:00:00Z")).toBe(
    (index("2026-12-15T05:00:00Z") + 1) % 30,
  );
  const seen = new Set(
    Array.from({ length: 30 }, (_, day) =>
      entryIndex(
        30,
        at("2026-12-01T12:00:00Z") + day * 86_400_000,
        ZONE,
        "day",
      ),
    ),
  );
  expect(seen.size).toBe(30);
});

it("changes on the hour", () => {
  const index = (iso: string) => entryIndex(30, at(iso), ZONE, "hour");
  expect(index("2026-12-15T16:59:00Z")).toBe(index("2026-12-15T16:00:00Z"));
  expect(index("2026-12-15T17:00:00Z")).toBe(
    (index("2026-12-15T16:00:00Z") + 1) % 30,
  );
});

it("names an author and a work for every built-in quote", () => {
  expect(QUOTES.every(({ author, work }) => author && work)).toBe(true);
  for (const list of [QUOTES, FACTS]) {
    expect(new Set(list.map(({ text }) => text)).size).toBe(list.length);
  }
});

const mount = async (value: {
  configuration: unknown;
  documents?: unknown;
}) => {
  const test = mountForTest(widget, {
    config: value.configuration,
    resources: fixtureResources({
      documents: (value.documents ?? {}) as never,
    }),
    context: createTestContext({
      clock: createManualClock(at("2026-12-15T16:00:00Z")),
    }),
  });
  await (test.element as unknown as { updateComplete: Promise<unknown> })
    .updateComplete;
  return test;
};

it("shows a built-in quote or the author's own list", async () => {
  const builtIn = await mount(fixture);
  expect(builtIn.states.at(-1)).toEqual({ state: "ready" });
  const own = await mount(source as never);
  expect(own.element!.shadowRoot!.textContent).toContain("Bring a friend");
  expect(own.element!.shadowRoot!.textContent).toContain("Ms. Okafor");
});

it("is empty when its list is missing", async () => {
  const test = await mount({ configuration: source.configuration });
  expect(test.states.at(-1)).toMatchObject({ state: "empty" });
});
