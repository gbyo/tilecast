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

  it("moves its epoch when something protected starts, and says since when pixels are clear", () => {
    let now = 0;
    const gate = new CaptureGate(() => now);
    expect(gate.clearSince()).toBe(-Infinity);
    gate.observe(pairing);
    const pairingEpoch = gate.epoch;
    now = 2_000;
    gate.observe(playing);
    // Leaving a protected surface narrows nothing that was already read.
    expect(gate.epoch).toBe(pairingEpoch);
    expect(gate.clearSince()).toBe(2_000);
    now = 3_000;
    gate.observe({ type: "identify", name: "Lobby", durationSeconds: 5 });
    expect(gate.epoch).toBe(pairingEpoch + 1);
    // The overlay is on screen until it ends, so only later pixels are clear.
    expect(gate.clearSince()).toBe(8_000);
  });

  it("refuses everything after the Host revokes capture", () => {
    const gate = new CaptureGate(() => 0);
    gate.observe(playing);
    const before = gate.epoch;
    gate.revoke();
    expect(gate.epoch).toBe(before + 1);
    expect(gate.block()).toBe("protected_state");
    gate.observe(playing);
    expect(gate.block()).toBe("protected_state");
  });

  it("refuses while a visitor enters text, and voids work in progress", () => {
    let now = 0;
    const gate = new CaptureGate(() => now);
    gate.observe(playing);
    const { epoch } = gate;
    gate.visitor(true);
    expect(gate.block()).toBe("protected_state");
    expect(gate.epoch).not.toBe(epoch);
    gate.visitor(false);
    expect(gate.block()).toBe("protected_state");
    now += SETTLE_MS;
    expect(gate.block()).toBeUndefined();
    // Another presentation ends the session, and so the entry of text.
    gate.visitor(true);
    gate.observe(playing);
    now += SETTLE_MS;
    expect(gate.block()).toBeUndefined();
  });
});
