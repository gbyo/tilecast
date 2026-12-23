import { afterEach, describe, expect, it } from "vitest";
import {
  createManualClock,
  createTestContext,
  fixtureResources,
  mountForTest,
} from "@tilecast/widget-sdk/testing";
import fixture from "../fixtures/default.json";
import gone from "../fixtures/unavailable.json";
import manifest from "../tilecast.widget.json";
import widget from "./index.ts";
import {
  departuresAt,
  minutesUntil,
  NAMES,
  nextChange,
  parseDeparturesConfig,
  resolveDeparturesData,
  type DeparturesData,
} from "./model.ts";

afterEach(() => document.body.replaceChildren());

const NOW = Date.parse("2026-12-15T16:50:00Z");
const resources = (value: { documents: unknown }) =>
  fixtureResources({ documents: value.documents as never });

function parsed(overrides: Record<string, unknown> = {}) {
  const result = parseDeparturesConfig({
    ...fixture.configuration,
    ...overrides,
  });
  if (!result.ok) throw new Error(result.problem);
  return result.config;
}

it("tells Studio the fields that a source has to have", () => {
  const field = manifest.configurationSchema.fields.find(
    ({ key }) => key === "dataSourceId",
  );
  expect(field?.ui).toMatchObject({
    needs: [
      [...NAMES.destination, ...NAMES.route].join("|"),
      [...NAMES.expected, ...NAMES.scheduled].join("|"),
    ],
  });
});

function board(): DeparturesData {
  const result = resolveDeparturesData(parsed(), resources(fixture));
  if (result.state !== "ready") throw new Error(result.state);
  return result.data;
}

async function mount(overrides: Record<string, unknown> = {}, now = NOW) {
  const clock = createManualClock(now);
  const { element } = await mountForTest(widget, {
    config: { ...fixture.configuration, ...overrides },
    resources: resources(fixture),
    context: createTestContext({
      clock,
      locale: "en-US",
      timeZone: "America/Chicago",
    }),
  });
  const text = () =>
    element!.shadowRoot!.textContent!.replace(/\s+/gu, " ").trim();
  return { element, clock, text };
}

describe("the departures on a board", () => {
  it("rounds down, so nobody arrives too late", () => {
    expect(minutesUntil(NOW + 119_000, NOW)).toBe(1);
    expect(minutesUntil(NOW - 5_000, NOW)).toBe(0);
  });

  it("hides what cannot be reached on foot", () => {
    const shown = departuresAt(
      board(),
      { maximumDepartures: 2, minimumMinutes: 5 },
      NOW,
    );
    expect(shown.map(({ route }) => route)).toEqual(["12X", "44"]);
  });

  it("wakes when the first count changes", () => {
    const next = nextChange(board(), parsed(), NOW)!;
    // Every departure is 20 seconds past a whole minute away.
    expect(next - NOW).toBe(20_001);
  });

  it("reads delays, cancellations and the agency's colors", () => {
    const [first, late, , cancelled] = board().departures;
    expect(first).toMatchObject({ color: "#0b6e4f", delay: 0 });
    expect(late).toMatchObject({ delay: 3, cancelled: false });
    expect(cancelled!.cancelled).toBe(true);
  });

  it("does not call an expired feed a quiet stop", () => {
    expect(resolveDeparturesData(parsed(), resources(gone))).toMatchObject({
      state: "empty",
      reason: "source_unavailable",
    });
  });

  it("rejects limits outside their range", () => {
    for (const bad of [
      { maximumDepartures: 0 },
      { minimumMinutes: 61 },
      { timeStyle: "relative" },
      { showClock: "yes" },
    ]) {
      expect(
        parseDeparturesConfig({ ...fixture.configuration, ...bad }).ok,
      ).toBe(false);
    }
  });
});

describe("the board", () => {
  it("writes the state of each departure in words", async () => {
    const { text } = await mount();
    expect(text()).toContain("Riverside & 4th");
    expect(text()).toContain("Now");
    expect(text()).toContain("3 min late");
    expect(text()).toContain("Cancelled");
    expect(text()).toContain("Route 44 is not running");
  });

  it("counts down and drops a departure that has left", async () => {
    const { element, clock, text } = await mount();
    clock.advance(60_000);
    await (element as unknown as { updateComplete: Promise<unknown> })
      .updateComplete;
    expect(text()).not.toContain("Now");
    expect(text()).toMatch(/Airport via Terminal 2 ?3 ?min/u);
  });

  it("uses a clock time past an hour", async () => {
    const { text } = await mount({ minimumMinutes: 40 });
    expect(text()).toContain("12:05 PM");
  });
});
