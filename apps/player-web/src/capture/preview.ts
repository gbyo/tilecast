import { PlayerAPIError } from "../api";
import type { CaptureBlock } from "./gate";
import { stillImage, type StillImage } from "./still";
import type { CaptureSourceState } from "./tab-source";

/** Same cadence as Player Core (`crates/player-core/src/preview.rs`). */
export const IDLE_POLL_MS = 15_000;
export const ACTIVE_CAPTURE_MS = 20_000;
/** A source that is starting gets a short wait instead of a failure. */
export const STARTING_RETRY_MS = 2_000;

/**
 * Failure status for a Browser Player whose operator has not turned on
 * capture in the Companion. The Server hides any earlier image for an
 * unknown status, so Studio shows the reason and no stale picture.
 */
export const NOT_AUTHORIZED = "capture_not_authorized";

export interface PreviewSession {
  active: boolean;
  captureIntervalSeconds: number;
  captureNow: boolean;
}

/** The capture source as previews and Watch Live read it. */
export interface CaptureFrames {
  readonly state: CaptureSourceState;
  /** Changes whenever the stream starts or stops. */
  readonly generation: number;
  frame(): HTMLVideoElement | undefined;
  freshSince(since: number): boolean;
}

/** The capture gate as previews and Watch Live read it. */
export interface CaptureAuthority {
  block(): CaptureBlock | undefined;
  readonly epoch: number;
  clearSince(): number;
}

/** What made a capture allowed when its pixels were read. */
export interface CaptureStamp {
  epoch: number;
  generation: number;
}

export function stampOf(gate: CaptureAuthority, source: CaptureFrames) {
  return { epoch: gate.epoch, generation: source.generation };
}

/**
 * Whether pixels read under `stamp` may still leave the page: nothing
 * protected started, the stream was not replaced, and capture is allowed.
 */
export function stillAuthorized(
  gate: CaptureAuthority,
  source: CaptureFrames,
  stamp: CaptureStamp,
): boolean {
  return (
    gate.epoch === stamp.epoch &&
    source.generation === stamp.generation &&
    source.state === "on" &&
    gate.block() === undefined
  );
}

export interface PreviewDependencies {
  request<T>(path: string): Promise<T>;
  upload(path: string, form: FormData): Promise<void>;
  source: CaptureFrames;
  gate: CaptureAuthority;
  playerVersion: string;
  /** Wall clock for `capturedAt`, corrected by server reconciliation. */
  wallNow(): number;
  monotonicNow?(): number;
  still?: (video: HTMLVideoElement) => Promise<StillImage | undefined>;
}

export type CaptureOutcome =
  | {
      kind: "image";
      image: StillImage;
      capturedAt: number;
      stamp: CaptureStamp;
    }
  | { kind: "failed"; status: string }
  | { kind: "retry" };

/**
 * Takes one capture now, or says why it cannot. The frame must be newer
 * than the last protected surface, not only past a timer. The authority is
 * checked again after the image is encoded, so a protected surface, a
 * replaced stream or a revoked binding during the capture never uploads.
 */
export async function captureOnce(
  dependencies: PreviewDependencies,
): Promise<CaptureOutcome> {
  const blocked = dependencies.gate.block();
  if (blocked) return { kind: "failed", status: blocked };
  const { source } = dependencies;
  if (source.state === "off") return { kind: "failed", status: NOT_AUTHORIZED };
  const video = source.frame();
  if (!video) return { kind: "retry" };
  // The frame on hand may predate the end of a protected surface.
  if (!source.freshSince(dependencies.gate.clearSince()))
    return { kind: "retry" };
  const stamp = stampOf(dependencies.gate, source);
  const capturedAt = dependencies.wallNow();
  let image: StillImage | undefined;
  try {
    image = await (dependencies.still ?? stillImage)(video);
  } catch {
    return { kind: "failed", status: "capture_invalid" };
  }
  if (!image) return { kind: "failed", status: "capture_out_of_bounds" };
  const after = dependencies.gate.block();
  if (after) return { kind: "failed", status: after };
  if (!stillAuthorized(dependencies.gate, source, stamp))
    return { kind: "retry" };
  return { kind: "image", image, capturedAt, stamp };
}

export function previewForm(
  outcome: Exclude<CaptureOutcome, { kind: "retry" }>,
  playerVersion: string,
): FormData {
  const form = new FormData();
  form.set("playerVersion", playerVersion);
  if (outcome.kind === "failed") {
    form.set("failureStatus", outcome.status);
    return form;
  }
  form.set("capturedAt", new Date(outcome.capturedAt).toISOString());
  form.set("width", String(outcome.image.width));
  form.set("height", String(outcome.image.height));
  form.set("preview", outcome.image.blob, "preview.jpg");
  return form;
}

/**
 * Answers Studio's preview leases for this Browser Player. It polls the
 * authenticated session, captures right away when Studio asks, and then
 * at the lease's interval. Without capture it reports
 * `capture_not_authorized`, so Studio can tell the operator what to do.
 */
export class PreviewCoordinator {
  private wakeUp: (() => void) | undefined;
  private lastUploadAt = -Infinity;

  constructor(private readonly dependencies: PreviewDependencies) {}

  /** Ends the current wait, for example after a session-change nudge. */
  wake(): void {
    this.wakeUp?.();
  }

  /**
   * Capture became available or stopped: the last upload no longer says
   * what Studio should show, so the next poll captures at once.
   */
  invalidate(): void {
    this.lastUploadAt = -Infinity;
    this.wake();
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let wait = IDLE_POLL_MS;
      try {
        wait = await this.step();
      } catch (error) {
        if (
          error instanceof PlayerAPIError &&
          [401, 403].includes(error.status)
        )
          return;
      }
      await this.pause(wait, signal);
    }
  }

  /** One poll, and a capture when one is due. Returns the next wait. */
  async step(): Promise<number> {
    const session = await this.dependencies.request<PreviewSession>(
      "/api/v1/player/preview-session",
    );
    if (!session.active) return IDLE_POLL_MS;
    const interval = Math.max(
      ACTIVE_CAPTURE_MS,
      session.captureIntervalSeconds * 1000,
    );
    const now = this.monotonic();
    if (!session.captureNow && now - this.lastUploadAt < interval) {
      return Math.min(IDLE_POLL_MS, interval - (now - this.lastUploadAt));
    }
    const outcome = await captureOnce(this.dependencies);
    if (outcome.kind === "retry") return STARTING_RETRY_MS;
    // The last point before the pixels leave the page.
    if (
      outcome.kind === "image" &&
      !stillAuthorized(
        this.dependencies.gate,
        this.dependencies.source,
        outcome.stamp,
      )
    )
      return STARTING_RETRY_MS;
    try {
      await this.dependencies.upload(
        "/api/v1/player/preview",
        previewForm(outcome, this.dependencies.playerVersion),
      );
    } catch (error) {
      // The lease ended between the poll and the upload.
      if (error instanceof PlayerAPIError && error.status === 409)
        return IDLE_POLL_MS;
      throw error;
    }
    this.lastUploadAt = this.monotonic();
    return Math.min(IDLE_POLL_MS, interval);
  }

  private monotonic(): number {
    return this.dependencies.monotonicNow?.() ?? performance.now();
  }

  private pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        this.wakeUp = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
      this.wakeUp = done;
    });
  }
}
