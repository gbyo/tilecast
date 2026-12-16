import { describe, expect, it } from "vitest";
import {
  TelemetryAccumulator,
  TelemetryQueue,
  telemetrySample,
  type TelemetrySample,
} from "./telemetry";

const tick = (
  connected: boolean,
  playing = true,
  healthy = true,
  bound = true,
) => ({ bound, connected, playing, healthy });

describe("TelemetryAccumulator", () => {
  it("counts the time each state held, including throttled gaps", () => {
    const accumulator = new TelemetryAccumulator();
    accumulator.observe(tick(true), 0);
    accumulator.observe(tick(true), 1_000);
    // A hidden page's timer fired 30 s late: the time still counts.
    accumulator.observe(tick(false, true, false), 30_000);
    accumulator.observe(tick(false, true, false), 1_500);
    accumulator.observe(tick(true, false), 600);
    expect(accumulator.take()).toEqual({
      seconds: 33,
      connectedSeconds: 31,
      disconnectedSeconds: 2,
      healthyPlaybackSeconds: 31,
      stalledPlaybackSeconds: 2,
      socketReconnectCount: 1,
    });
    expect(accumulator.take().seconds).toBe(0);
  });

  it("bounds an interval to one Server bucket", () => {
    const accumulator = new TelemetryAccumulator();
    accumulator.observe(tick(true), 0);
    accumulator.observe(tick(true), 3_600_000);
    expect(accumulator.take().seconds).toBe(300);
  });

  it("counts no connection time for an unbound page", () => {
    const accumulator = new TelemetryAccumulator();
    accumulator.observe(tick(false, false, false, false), 0);
    accumulator.observe(tick(false, false, false, false), 5_000);
    expect(accumulator.take()).toMatchObject({
      seconds: 5,
      connectedSeconds: 0,
      disconnectedSeconds: 0,
    });
  });
});

describe("telemetrySample", () => {
  it("omits absent and invalid gauges instead of sending zero", () => {
    const interval = new TelemetryAccumulator().take();
    expect(
      telemetrySample(
        Date.parse("2026-12-14T10:00:00Z"),
        {
          playerFamily: "browser",
          playerVersion: "1.7.0",
          rendererState: "healthy",
          processUptimeSeconds: 61.9,
          lastMeaningfulProgressAt: "2026-12-14T09:59:58.000Z",
          freeStorageBytes: Number.NaN,
          cacheUsedBytes: 10.5,
          clockOffsetSeconds: -1.6,
        },
        interval,
      ),
    ).toEqual({
      observedAt: "2026-12-14T10:00:00.000Z",
      playerFamily: "browser",
      playerVersion: "1.7.0",
      rendererState: "healthy",
      processUptimeSeconds: 61,
      lastMeaningfulProgressAt: "2026-12-14T09:59:58.000Z",
      cacheUsedBytes: 10,
      clockOffsetSeconds: -2,
      interval,
    });
  });
});

describe("TelemetryQueue", () => {
  const sample = (n: number) =>
    ({ observedAt: String(n) }) as unknown as TelemetrySample;

  it("keeps the newest samples and stops at the first failure", async () => {
    const queue = new TelemetryQueue();
    for (let n = 0; n < 20; n++) queue.push(sample(n));
    expect(queue.size).toBe(15);
    const sent: string[] = [];
    await expect(
      queue.flush(
        async (next) => {
          if (sent.length === 2) throw new Error("offline");
          sent.push(next.observedAt);
        },
        () => false,
      ),
    ).rejects.toThrow("offline");
    expect(sent).toEqual(["5", "6"]);
    expect(queue.size).toBe(13);
  });

  it("drops a sample the Server refuses as invalid", async () => {
    const queue = new TelemetryQueue();
    queue.push(sample(1));
    queue.push(sample(2));
    const sent: string[] = [];
    await queue.flush(
      async (next) => {
        if (next.observedAt === "1") throw new Error("refused");
        sent.push(next.observedAt);
      },
      () => true,
    );
    expect(sent).toEqual(["2"]);
    expect(queue.size).toBe(0);
  });
});
