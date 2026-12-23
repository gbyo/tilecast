import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BAD_WINDOWS,
  DowngradeMonitor,
  MAX_RESYNCS,
  policyFor,
  WARM_UP_MS,
  WINDOW_MS,
  type Sustainability,
} from "./downgrade";
import { liveProfile } from "./tcls";

interface Window {
  chunks: number;
  samples: number;
  late: number;
  resyncs: number;
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      "../../../../packages/player-contracts/fixtures/watch-live-degradation.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  warmUpMs: number;
  windowMs: number;
  badWindows: number;
  maxResyncs: number;
  policies: Record<string, { minFpsRatio: number; maxLateRatio: number }>;
  profilePolicies: Record<string, string>;
  scenarios: {
    name: string;
    profile: string;
    windows: Window[];
    verdicts: string[];
  }[];
};

const verdict = (value: Sustainability) =>
  value.kind === "measuring" || value.kind === "sustainable"
    ? value.kind
    : `${value.kind}:${value.reason}`;

describe("Watch Live degradation", () => {
  it("uses the constants and policies Player Core uses", () => {
    expect([WARM_UP_MS, WINDOW_MS, BAD_WINDOWS, MAX_RESYNCS]).toEqual([
      corpus.warmUpMs,
      corpus.windowMs,
      corpus.badWindows,
      corpus.maxResyncs,
    ]);
    for (const [profile, name] of Object.entries(corpus.profilePolicies))
      expect(policyFor(profile), profile).toEqual(corpus.policies[name]);
  });

  for (const scenario of corpus.scenarios) {
    it(`follows the shared vector: ${scenario.name}`, () => {
      const fps = liveProfile(scenario.profile)!.fps;
      const monitor = new DowngradeMonitor(scenario.profile, fps);
      expect(monitor.tick(WARM_UP_MS).kind).toBe("measuring");
      const verdicts = scenario.windows.map((window) => {
        for (let n = 0; n < window.chunks; n++) monitor.chunk();
        for (let n = 0; n < window.samples; n++)
          monitor.sample({
            captureMs: 0,
            missedDeadline: n < window.late,
            backlog: 0,
          });
        for (let n = 0; n < window.resyncs; n++) monitor.resync();
        return verdict(monitor.tick(WINDOW_MS));
      });
      expect(verdicts).toEqual(scenario.verdicts);
    });
  }

  it("counts slow and backed-up slots as late, once each", () => {
    const monitor = new DowngradeMonitor("h264-540p15", 15);
    monitor.tick(WARM_UP_MS);
    for (let n = 0; n < 75; n++) monitor.chunk();
    for (let n = 0; n < 25; n++)
      monitor.sample({
        captureMs: 40,
        encodeMs: 40,
        missedDeadline: true,
        backlog: 3,
      });
    for (let n = 0; n < 50; n++)
      monitor.sample({ captureMs: 5, missedDeadline: false, backlog: 0 });
    // 25 of 75 is a third: above the 30 percent standard limit.
    expect(verdict(monitor.tick(WINDOW_MS))).toBe(
      "unsustainable:frame_deadline",
    );
  });
});
