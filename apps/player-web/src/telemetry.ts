/**
 * Telemetry samples (`POST /api/v1/player/telemetry`), with the interval
 * counters and gauges native Player Core sends where a browser can measure
 * them. A sample is taken once a minute. Samples wait in a small bounded
 * queue while the Server is unreachable; the oldest is dropped first, so an
 * outage never grows memory.
 */
import type { RendererState } from "./progress";

export const TELEMETRY_INTERVAL_MS = 60_000;
const MAX_QUEUED = 15;

/** What the page saw for one stretch of time. */
export interface TelemetryTick {
  bound: boolean;
  /** The Player socket is open: the screen is online. */
  connected: boolean;
  /** A playing presentation is on screen. */
  playing: boolean;
  /** The presented activation has made meaningful progress. */
  healthy: boolean;
}

export interface TelemetryGauges {
  playerFamily: "browser";
  playerVersion: string;
  currentItemId?: string;
  itemStartedAt?: string;
  lastMeaningfulProgressAt?: string;
  rendererState: RendererState;
  cacheUsedBytes?: number;
  cacheLimitBytes?: number;
  freeStorageBytes?: number;
  processUptimeSeconds: number;
  clockOffsetSeconds?: number;
}

export interface TelemetryInterval {
  seconds: number;
  connectedSeconds: number;
  disconnectedSeconds: number;
  healthyPlaybackSeconds: number;
  stalledPlaybackSeconds: number;
  socketReconnectCount: number;
}

export type TelemetrySample = TelemetryGauges & {
  observedAt: string;
  interval: TelemetryInterval;
};

/**
 * Accumulates time, not ticks: a browser throttles timers in a hidden page,
 * so each observation carries the time since the previous one.
 */
export class TelemetryAccumulator {
  private counts = emptyInterval();
  private previous: TelemetryTick | undefined;
  private carriedMs = 0;

  observe(tick: TelemetryTick, elapsedMs: number): void {
    // The state that held over the elapsed time is the previous one.
    const held = this.previous;
    if (held && elapsedMs > 0) {
      this.carriedMs += elapsedMs;
      const seconds = Math.floor(this.carriedMs / 1000);
      this.carriedMs -= seconds * 1000;
      const c = this.counts;
      c.seconds += seconds;
      if (held.bound) {
        if (held.connected) c.connectedSeconds += seconds;
        else c.disconnectedSeconds += seconds;
      }
      if (held.playing) {
        if (held.healthy) c.healthyPlaybackSeconds += seconds;
        else c.stalledPlaybackSeconds += seconds;
      }
    }
    if (held?.connected && !tick.connected) this.counts.socketReconnectCount++;
    this.previous = tick;
  }

  /** The counters since the previous sample, bounded to one Server bucket. */
  take(): TelemetryInterval {
    const counts = this.counts;
    this.counts = emptyInterval();
    const bucket = 300;
    return {
      seconds: Math.min(counts.seconds, bucket),
      connectedSeconds: Math.min(counts.connectedSeconds, bucket),
      disconnectedSeconds: Math.min(counts.disconnectedSeconds, bucket),
      healthyPlaybackSeconds: Math.min(counts.healthyPlaybackSeconds, bucket),
      stalledPlaybackSeconds: Math.min(counts.stalledPlaybackSeconds, bucket),
      socketReconnectCount: counts.socketReconnectCount,
    };
  }
}

function emptyInterval(): TelemetryInterval {
  return {
    seconds: 0,
    connectedSeconds: 0,
    disconnectedSeconds: 0,
    healthyPlaybackSeconds: 0,
    stalledPlaybackSeconds: 0,
    socketReconnectCount: 0,
  };
}

/** Omits absent and invalid optional gauges instead of sending zero. */
export function telemetrySample(
  observedAtMs: number,
  gauges: TelemetryGauges,
  interval: TelemetryInterval,
): TelemetrySample {
  const count = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : undefined;
  const sample: TelemetrySample = {
    observedAt: new Date(observedAtMs).toISOString(),
    playerFamily: "browser",
    playerVersion: gauges.playerVersion,
    rendererState: gauges.rendererState,
    processUptimeSeconds: Math.max(0, Math.floor(gauges.processUptimeSeconds)),
    interval,
  };
  if (gauges.currentItemId)
    sample.currentItemId = gauges.currentItemId.slice(0, 128);
  if (gauges.itemStartedAt) sample.itemStartedAt = gauges.itemStartedAt;
  if (gauges.lastMeaningfulProgressAt)
    sample.lastMeaningfulProgressAt = gauges.lastMeaningfulProgressAt;
  for (const name of [
    "cacheUsedBytes",
    "cacheLimitBytes",
    "freeStorageBytes",
  ] as const) {
    const value = count(gauges[name]);
    if (value !== undefined) sample[name] = value;
  }
  if (
    gauges.clockOffsetSeconds !== undefined &&
    Number.isFinite(gauges.clockOffsetSeconds)
  )
    sample.clockOffsetSeconds = Math.round(gauges.clockOffsetSeconds);
  return sample;
}

/** Samples waiting for the Server, oldest first. */
export class TelemetryQueue {
  private readonly samples: TelemetrySample[] = [];

  push(sample: TelemetrySample): void {
    this.samples.push(sample);
    if (this.samples.length > MAX_QUEUED) this.samples.shift();
  }

  get size(): number {
    return this.samples.length;
  }

  /**
   * Sends queued samples in order until one fails. A sample the Server
   * refuses as invalid is dropped; any other failure keeps it for later.
   */
  async flush(
    send: (sample: TelemetrySample) => Promise<void>,
    refused: (error: unknown) => boolean,
  ): Promise<void> {
    while (this.samples.length > 0) {
      try {
        await send(this.samples[0]!);
      } catch (error) {
        if (!refused(error)) throw error;
      }
      this.samples.shift();
    }
  }

  clear(): void {
    this.samples.length = 0;
  }
}
