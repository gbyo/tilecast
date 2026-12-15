import { describe, expect, it } from "vitest";
import type { HostMessageV1 } from "@tilecast/player-runtime/host-contract";
import { CaptureGate, SETTLE_MS } from "./gate";

const playing: HostMessageV1 = {
  type: "presentation",
  presentation: { state: "playing", items: [], generation: 1 },
};
const pairing: HostMessageV1 = {
  type: "presentation",
  presentation: { state: "pairing", code: "ABC123", approvalUrl: "x" },
};

describe("capture gate", () => {
  it("refuses before anything is shown and on every protected surface", () => {
    let now = 0;
    const gate = new CaptureGate(() => now);
    expect(gate.block()).toBe("nothing_shown");
    gate.observe(playing);
    expect(gate.block()).toBeUndefined();
    for (const state of [
      "setup",
      "pairing",
      "safe-mode",
      "external-presentation",
    ]) {
      gate.observe({
        type: "presentation",
        presentation: { state } as never,
      });
      expect(gate.block(), state).toBe("protected_state");
    }
    gate.observe({ type: "presentation", presentation: { state: "sleep" } });
    now += SETTLE_MS - 1;
    expect(gate.block()).toBe("protected_state");
    now += 1;
    expect(gate.block()).toBeUndefined();
  });

  it("holds capture until the pairing code has had time to leave the screen", () => {
    let now = 0;
    const gate = new CaptureGate(() => now);
    gate.observe(pairing);
    gate.observe(playing);
    expect(gate.block()).toBe("protected_state");
    now = SETTLE_MS;
    expect(gate.block()).toBeUndefined();
  });

  it("refuses while the identify overlay shows and briefly after", () => {
    let now = 0;
    const changes: number[] = [];
    const gate = new CaptureGate(() => now);
    gate.onChange(() => changes.push(now));
    gate.observe(playing);
    gate.observe({ type: "identify", name: "Lobby", durationSeconds: 5 });
    now = 5_000;
    expect(gate.block()).toBe("protected_state");
    now = 5_000 + SETTLE_MS;
    expect(gate.block()).toBeUndefined();
    expect(changes).toEqual([0, 0]);
  });
});
