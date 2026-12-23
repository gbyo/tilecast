import { describe, expect, it } from "vitest";
import { hostContractProblem } from "./contract";
import { runtimeSupport } from "./support";
import { SHARED_RUNTIME_DECLARATIVE_PRESENTATION_CAPABILITIES } from "../compat/projection/presentation-capabilities.gen";

describe("Runtime readiness support", () => {
  it("uses live Widget discovery, including absent and changed components", () => {
    const discovered = { "widget.custom.counter": 3 };
    const support = runtimeSupport(discovered, false);
    expect(support.presentationSchemas).toEqual([1, 2, 3]);
    expect(support.widgetComponents).toEqual(discovered);
    expect(support.widgetComponents["widget.tilecast.clock"]).toBeUndefined();
    discovered["widget.custom.counter"] = 4;
    expect(support.widgetComponents["widget.custom.counter"]).toBe(3);
    expect(support.declarativeCapabilities).toEqual(
      SHARED_RUNTIME_DECLARATIVE_PRESENTATION_CAPABILITIES,
    );
  });

  it("reports remote web only when the running host provides its port", () => {
    expect(
      runtimeSupport({}, false).declarativeCapabilities["web.remote"],
    ).toBeUndefined();
    expect(runtimeSupport({}, true).declarativeCapabilities["web.remote"]).toBe(
      3,
    );
  });
});

describe("visitor input", () => {
  it("reports input only for a host that supports sessions", () => {
    const input = (interaction: boolean) =>
      Object.keys(
        runtimeSupport({}, false, false, false, null, interaction)
          .declarativeCapabilities,
      ).filter((name) => name.startsWith("interaction."));
    expect(input(false)).toEqual([]);
    expect(input(true)).toEqual(["interaction.session", "interaction.widget"]);
  });

  it("refuses a host that advertises input without the session report", () => {
    const host = {
      contractVersion: 1,
      capabilities: { interaction: true },
      ...Object.fromEntries(
        [
          "subscribe",
          "ready",
          "presentationResult",
          "reportEvidence",
          "reportPlaybackError",
        ].map((name) => [name, () => undefined]),
      ),
    };
    expect(hostContractProblem(host)).toContain("interaction.reportSession");
    expect(
      hostContractProblem({
        ...host,
        interaction: { reportSession: () => undefined },
      }),
    ).toBeNull();
  });
});

describe("external frame execution", () => {
  it("reports the frame ABI only when the host serves frames", () => {
    expect(
      runtimeSupport({}, false).widgetComponents["widget.external-runtime"],
    ).toBeUndefined();
    expect(
      runtimeSupport({}, false, true).widgetComponents[
        "widget.external-runtime"
      ],
    ).toBe(2);
  });
});

describe("Plugin API v2 host", () => {
  it("reports the host and its live services only for a forwarding host", () => {
    const services = { "player.clock": 1, "player.surface": 1 };
    const without = runtimeSupport({}, false, false, false, null);
    expect(without.declarativeCapabilities["plugin.host"]).toBeUndefined();
    expect(without.declarativeCapabilities["player.clock"]).toBeUndefined();
    const with_ = runtimeSupport({}, false, false, false, services);
    expect(with_.declarativeCapabilities).toMatchObject({
      "plugin.host": 2,
      "player.clock": 1,
      "player.surface": 1,
    });
    // The v2 host never implies the external surface ABI.
    expect(
      with_.declarativeCapabilities["plugin.external-runtime"],
    ).toBeUndefined();
  });
});
