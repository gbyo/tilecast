// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { PlayerStateEntry } from "@tilecast/plugin-sdk/player";
import {
  createTestPlayer,
  type TestPlayerOptions,
} from "@tilecast/plugin-sdk/player/testing";
import alerts, { TICK_MS } from "./index";
import manifest from "../tilecast.plugin.json";

const NOW = Date.parse("2026-09-01T16:00:00Z");

const entry = (
  config: Record<string, unknown> = {},
  id = "rule-1",
): PlayerStateEntry => ({
  id,
  type: "alert_ticker",
  version: 1,
  state: {
    name: "Tornado ticker",
    message: "Tornado Warning — Take shelter now",
    severity: "Extreme",
    event: "Tornado Warning",
    displayMode: "push",
    heightPx: 120,
    speed: "fast",
    priority: 1000,
    expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
    ...config,
  },
  media: [],
  fonts: [],
  validUntil: null,
});

const surfaces = manifest.player.runtime
  .surfaces as TestPlayerOptions["surfaces"];

function player(options: TestPlayerOptions = {}) {
  const test = createTestPlayer(alerts, { surfaces, now: NOW, ...options });
  const bar = () =>
    test
      .container("ticker", "strip.bottom")
      .querySelector<HTMLElement>(".tc-emergency-alerts")!;
  return { test, bar };
}

describe("Emergency Alerts runtime", () => {
  it("requests exactly the services and contribution its manifest declares", () => {
    expect(alerts.services.required).toEqual(
      manifest.player.runtime.services.required,
    );
    expect(alerts.services.optional).toEqual([]);
    expect(manifest.player.runtime.surfaces).toEqual([
      { id: "ticker", slots: ["strip.bottom"], tier: "emergency" },
    ]);
  });

  it("claims the bottom strip while an alert is live", () => {
    const { test } = player();
    test.setState([entry()]);
    expect(test.claims("ticker")).toEqual([
      {
        slot: "strip.bottom",
        priority: 1000,
        heightPx: 120,
        displayMode: "push",
      },
    ]);
  });

  it("draws the alert only while it holds the strip", () => {
    const { test, bar } = player();
    test.setState([entry()]);
    test.grant("ticker", ["strip.bottom"]);
    expect(bar().classList.contains("tc-emergency-alerts--visible")).toBe(true);
    expect(bar().getAttribute("role")).toBe("alert");
    expect(test.describe("ticker", "strip.bottom")).toBe(
      "Extreme Tornado Warning — Take shelter now",
    );
    const element = bar();
    test.grant("ticker", []);
    expect(element.classList.contains("tc-emergency-alerts--visible")).toBe(
      false,
    );
    expect(element.textContent).toBe("");
    expect(bar()).toBe(element);
  });

  it("takes the bar down at the alert's expiry on cached state", () => {
    const { test } = player();
    test.setState([entry({ expiresAt: new Date(NOW + 2_000).toISOString() })]);
    expect(test.claims("ticker")).toHaveLength(1);
    test.advance(3 * TICK_MS);
    expect(test.claims("ticker")).toEqual([]);
  });

  it("shows the most severe of two live alerts", () => {
    const { test } = player();
    test.setState([
      entry({ severity: "Severe", message: "Watch" }, "rule-1"),
      entry({ severity: "Extreme", message: "Warning" }, "rule-2"),
    ]);
    test.grant("ticker", ["strip.bottom"]);
    expect(test.describe("ticker", "strip.bottom")).toBe("Extreme Warning");
  });

  it("holds still for deterministic frames and reduced motion", () => {
    const frozen = player({ animationScale: 0 });
    frozen.test.setState([entry()]);
    frozen.test.grant("ticker", ["strip.bottom"]);
    const track = frozen
      .bar()
      .querySelector<HTMLElement>(".tc-emergency-alerts__track")!;
    expect(track.style.transform).toMatch(/^translateX\(/);

    const still = player({ reducedMotion: true });
    still.test.setState([entry()]);
    still.test.grant("ticker", ["strip.bottom"]);
    const stillTrack = still
      .bar()
      .querySelector<HTMLElement>(".tc-emergency-alerts__track")!;
    expect(stillTrack.getAnimations?.() ?? []).toEqual([]);
  });

  it("releases the strip when the state is withdrawn", () => {
    const { test } = player();
    test.setState([entry()]);
    test.setState([]);
    // Without state the host closes the plugin, and its claims with it.
    let held: unknown[] = [];
    try {
      held = test.claims("ticker");
    } catch {
      held = [];
    }
    expect(held).toEqual([]);
  });
});
