import { describe, expect, it } from "vitest";
import type {
  PlayerAudioCueEnd,
  PlayerStateEntry,
} from "@tilecast/plugin-sdk/player";
import type { PluginReportMessageV1 } from "../host/contract";
import { AudioCues, type CueAudio } from "./audio-cues";
import { REPORTS_PER_WINDOW, reportService } from "./report-service";
import type { ServiceBindingContext } from "./services";

const asset = (n: number) => ({
  assetId: `00000000-0000-4000-8000-00000000000${n}`,
  variantId: `00000000-0000-4000-9000-00000000000${n}`,
});

function context(
  pluginId: string,
  media: ReturnType<typeof asset>[] = [],
  diagnostics: string[] = [],
): ServiceBindingContext {
  const entry = { media } as unknown as PlayerStateEntry;
  return {
    pluginId,
    declaration: {} as ServiceBindingContext["declaration"],
    entries: () => [entry],
    report: (message) => diagnostics.push(message),
    guard: (callback) => callback(),
  };
}

describe("player.report@1", () => {
  it("sends bounded objects for the bound plugin only", () => {
    const sent: PluginReportMessageV1[] = [];
    let now = 0;
    const provider = reportService({
      send: (message) => sent.push(message) > 0,
      monotonicNow: () => now,
    });
    const diagnostics: string[] = [];
    const binding = provider.bind(context("scoreboard", [], diagnostics));
    expect(binding.api.send({ home: 3 })).toBe(true);
    expect(sent).toEqual([
      { type: "plugin-report", plugin: "scoreboard", report: { home: 3 } },
    ]);
    for (const bad of [
      [1],
      "text",
      null,
      new Date(),
      { text: "x".repeat(2048) },
    ]) {
      expect(binding.api.send(bad as Record<string, unknown>)).toBe(false);
    }
    for (let n = 1; n < REPORTS_PER_WINDOW; n += 1)
      expect(binding.api.send({ n })).toBe(true);
    expect(binding.api.send({ late: true })).toBe(false);
    expect(diagnostics).toEqual(["report refused: too many reports"]);
    now += 60_000;
    expect(binding.api.send({ next: true })).toBe(true);
    binding.dispose();
    expect(binding.api.send({ after: true })).toBe(false);
  });
});

class FakeAudio implements CueAudio {
  static all: FakeAudio[] = [];
  src = "";
  volume = 1;
  preload = "";
  playing = false;
  private listeners: Record<string, (() => void)[]> = {};
  constructor(private readonly refuse = false) {
    FakeAudio.all.push(this);
  }
  play() {
    this.playing = true;
    return this.refuse
      ? Promise.reject(new Error("blocked"))
      : Promise.resolve();
  }
  pause() {
    this.playing = false;
  }
  addEventListener(type: string, listener: () => void) {
    (this.listeners[type] ??= []).push(listener);
  }
  end() {
    this.playing = false;
    for (const listener of this.listeners["ended"] ?? []) listener();
  }
}

function cues(refuse = false) {
  FakeAudio.all = [];
  return new AudioCues({
    resolve: (assetId, variantId) =>
      `tcmedia://variant/${assetId}/${variantId}`,
    createAudio: () => new FakeAudio(refuse),
  });
}

const playing = () => FakeAudio.all.filter((audio) => audio.playing);

describe("player.audio.cue@1", () => {
  it("plays held items in order, one sequence at a time", async () => {
    const queue = cues();
    const calls = queue.provider().bind(context("queue", [asset(1), asset(2)]));
    const chime = queue.provider().bind(context("chime", [asset(3)]));
    const first = calls.api.cue({ items: [asset(1), asset(2)], volume: 0.5 });
    const second = chime.api.cue({ items: [asset(3)], volume: 1 });
    if (!first.accepted || !second.accepted) throw new Error("refused");
    expect(playing().map((audio) => audio.src)).toEqual([
      `tcmedia://variant/${asset(1).assetId}/${asset(1).variantId}`,
    ]);
    // The second item is loaded while the first plays.
    expect(FakeAudio.all).toHaveLength(2);
    expect(FakeAudio.all[0]!.volume).toBe(0.5);
    FakeAudio.all[0]!.end();
    expect(playing()[0]).toBe(FakeAudio.all[1]);
    FakeAudio.all[1]!.end();
    await expect(first.ended).resolves.toBe("played");
    expect(playing()[0]!.src).toContain(asset(3).assetId);
    playing()[0]!.end();
    await expect(second.ended).resolves.toBe("played");
  });

  it("refuses what it cannot play", () => {
    const queue = cues();
    const binding = queue.provider().bind(context("queue", [asset(1)]));
    expect(binding.api.cue({ items: [asset(2)], volume: 1 })).toEqual({
      accepted: false,
      code: "audio_item_missing",
    });
    for (const cue of [
      { items: [], volume: 1 },
      { items: Array(17).fill(asset(1)), volume: 1 },
      { items: [asset(1)], volume: 2 },
    ])
      expect(binding.api.cue(cue)).toEqual({
        accepted: false,
        code: "invalid",
      });
    queue.setAwake(false);
    expect(binding.api.cue({ items: [asset(1)], volume: 1 })).toEqual({
      accepted: false,
      code: "asleep",
    });
  });

  it("keeps at most four waiting sequences for each plugin", async () => {
    const queue = cues();
    const binding = queue.provider().bind(context("queue", [asset(1)]));
    const results = Array.from({ length: 6 }, () =>
      binding.api.cue({ items: [asset(1)], volume: 1 }),
    );
    const ends: Promise<PlayerAudioCueEnd>[] = results.map((result) =>
      result.accepted ? result.ended : Promise.reject(new Error("refused")),
    );
    // One plays; of five waiting, the oldest waiting one was dropped.
    await expect(ends[1]).resolves.toBe("dropped");
    binding.dispose();
    await expect(ends[0]).resolves.toBe("stopped");
    for (const end of ends.slice(2)) await expect(end).resolves.toBe("stopped");
  });

  it("stops on sleep and on a failed item", async () => {
    const queue = cues();
    const binding = queue.provider().bind(context("queue", [asset(1)]));
    const result = binding.api.cue({ items: [asset(1)], volume: 1 });
    if (!result.accepted) throw new Error("refused");
    queue.setAwake(false);
    await expect(result.ended).resolves.toBe("stopped");
    expect(playing()).toHaveLength(0);

    const blocked = cues(true);
    const refused = blocked.provider().bind(context("queue", [asset(1)]));
    const failed = refused.api.cue({ items: [asset(1)], volume: 1 });
    if (!failed.accepted) throw new Error("refused");
    await expect(failed.ended).resolves.toBe("failed");
  });
});
