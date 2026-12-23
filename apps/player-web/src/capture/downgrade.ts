/**
 * Watch Live degradation for one H.264 session, by the policy of Player Core
 * (`crates/player-core/src/watch_live.rs`, `DowngradeMonitor`). Both run
 * `packages/player-contracts/fixtures/watch-live-degradation.json`.
 *
 * Fixed windows are judged after a warm-up. A profile is degraded only after
 * `BAD_WINDOWS` consecutive unsustainable windows; a good window resets the
 * count. The monitor never recommends an upgrade, so a session degrades
 * monotonically and a new session starts again from its negotiated profile.
 */

export const WARM_UP_MS = 3_000;
export const WINDOW_MS = 5_000;
export const BAD_WINDOWS = 2;
/** Transport resyncs per window that are unsustainable. */
export const MAX_RESYNCS = 2;

export interface SustainabilityPolicy {
  minFpsRatio: number;
  maxLateRatio: number;
}

/** 60 percent of the nominal rate and 30 percent late frames. */
export const STANDARD: SustainabilityPolicy = {
  minFpsRatio: 0.6,
  maxLateRatio: 0.3,
};
/** 80 percent of the nominal rate and 20 percent late frames. */
export const HIGH_FRAME_RATE: SustainabilityPolicy = {
  minFpsRatio: 0.8,
  maxLateRatio: 0.2,
};

export function policyFor(profileId: string): SustainabilityPolicy {
  return profileId === "h264-720p30" ? HIGH_FRAME_RATE : STANDARD;
}

/** One frame slot's timing, as native hosts report `EncoderSample`. */
export interface EncoderSample {
  /** Time spent reading and converting the frame. */
  captureMs: number;
  /** Time from encoder input to output, when known. */
  encodeMs?: number;
  /** The slot was missed: late, or dropped because the encoder was busy. */
  missedDeadline: boolean;
  /** Frames waiting in the encoder. */
  backlog: number;
}

export type Sustainability =
  | { kind: "measuring" }
  | { kind: "sustainable" }
  | { kind: "unsustainable"; reason: DegradeReason }
  | { kind: "degrade"; reason: DegradeReason };

export type DegradeReason =
  "output_fps" | "transport_resync" | "frame_deadline";

export class DowngradeMonitor {
  private readonly policy: SustainabilityPolicy;
  private elapsedMs = 0;
  private window = emptyWindow();
  private badWindows = 0;

  constructor(
    profileId: string,
    private readonly fps: number,
  ) {
    this.policy = policyFor(profileId);
  }

  /** One access unit reached the Server's socket. */
  chunk(): void {
    this.window.chunks += 1;
  }

  sample(sample: EncoderSample): void {
    const budgetMs = 1_000 / Math.max(1, this.fps);
    this.window.samples += 1;
    // A slot that is both missed and slow is one late frame, not two.
    if (
      sample.missedDeadline ||
      sample.captureMs + (sample.encodeMs ?? 0) > budgetMs ||
      sample.backlog > 2
    )
      this.window.late += 1;
  }

  /** The transport refused a unit, so the stream waits for a keyframe. */
  resync(): void {
    this.window.resyncs += 1;
  }

  /** Advances the clock and judges a window when one is full. */
  tick(deltaMs: number): Sustainability {
    this.elapsedMs += deltaMs;
    if (this.elapsedMs <= WARM_UP_MS) {
      this.window = emptyWindow();
      return { kind: "measuring" };
    }
    this.window.elapsedMs += deltaMs;
    if (this.window.elapsedMs < WINDOW_MS) return { kind: "measuring" };
    const window = this.window;
    this.window = emptyWindow();
    const outputFps = window.chunks / (window.elapsedMs / 1_000);
    const lateRatio = window.samples > 0 ? window.late / window.samples : 0;
    const reason: DegradeReason | undefined =
      outputFps < this.fps * this.policy.minFpsRatio
        ? "output_fps"
        : window.resyncs >= MAX_RESYNCS
          ? "transport_resync"
          : window.samples > 0 && lateRatio > this.policy.maxLateRatio
            ? "frame_deadline"
            : undefined;
    if (!reason) {
      this.badWindows = 0;
      return { kind: "sustainable" };
    }
    this.badWindows += 1;
    return this.badWindows >= BAD_WINDOWS
      ? { kind: "degrade", reason }
      : { kind: "unsustainable", reason };
  }
}

function emptyWindow() {
  return { elapsedMs: 0, chunks: 0, samples: 0, late: 0, resyncs: 0 };
}
