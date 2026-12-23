/**
 * Watch Live from the captured tab (docs/live-streaming.md). The Player
 * polls its live session only while capture is on, offers the profiles its
 * encoders can produce now, and sends TCLS frames on the Player socket. The
 * Host owns that socket; Watch Live only sends on it, so capture never
 * decides whether the Screen is online.
 * Frames are dropped, never queued: a refused H.264 unit makes the stream
 * wait for the next keyframe, and the socket may hold at most about one
 * frame, so little can still leave after capture is withdrawn. The capture
 * gate is checked for every frame, a protected state stops the encoder, and
 * a frame older than the last protected surface is never read. Each encoded
 * unit carries the authority of the frame it came from and is dropped if
 * that authority changed before the WebCodecs output callback ran.
 *
 * An encoder that fails, or a profile the downgrade monitor finds
 * unsustainable (the policy of Player Core), reports the profile as
 * degraded on the next poll, and the Server selects a lower one.
 */
import { PlayerAPIError } from "../api";
import { DowngradeMonitor } from "./downgrade";
import { constrainedBaseline, validAccessUnit } from "./h264";
import {
  openWebCodecsEncoder,
  probeH264,
  type Acceleration,
  type EncodedUnit,
  type H264Encoder,
  type OpenEncoder,
} from "./encoder";
import {
  stampOf,
  stillAuthorized,
  type CaptureAuthority,
  type CaptureFrames,
  type CaptureStamp,
} from "./preview";
import { fitWithin } from "./still";
import {
  H264_CODEC,
  LIVE_PROFILES,
  liveProfile,
  tclsV1,
  tclsV2,
  type LiveProfile,
} from "./tcls";

export const IDLE_POLL_MS = 15_000;
export const ACTIVE_POLL_MS = 5_000;
export const KEYFRAME_INTERVAL_MS = 1_000;
/** Frames an encoder may hold before new frames are dropped unencoded. */
const MAX_ENCODER_QUEUE = 2;
const JPEG_QUALITIES = [0.7, 0.5, 0.35];
/** The one MJPEG profile a Browser Player offers. */
export const MJPEG_FALLBACK = "mjpeg-360p8";

export interface LiveSession {
  id: string;
  active: boolean;
  profile?: string;
  transport: string;
  codec?: string;
  profileGeneration: number;
  frameIntervalMillis: number;
  maxWidth: number;
  maxHeight: number;
  maxFrameBytes: number;
}

export interface FrameCanvas {
  draw(source: CanvasImageSource): void;
  jpeg(quality: number): Promise<Blob>;
  videoFrame(timestampMicros: number): VideoFrame;
}

export interface LiveSocket {
  /** Refuses the frame when more than `maxQueuedBytes` already wait. */
  send(frame: Uint8Array<ArrayBuffer>, maxQueuedBytes?: number): boolean;
}

export interface LiveDependencies {
  request: <T>(path: string) => Promise<T>;
  socket: LiveSocket;
  source: CaptureFrames;
  gate: CaptureAuthority;
  probe?: () => Promise<Map<string, Acceleration>>;
  openEncoder?: OpenEncoder;
  canvas?: (width: number, height: number) => FrameCanvas;
  monotonicNow?: () => number;
  wallNow?: () => number;
  setTimer?: (run: () => void, delay: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

function offscreenCanvas(width: number, height: number): FrameCanvas {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { alpha: false })!;
  return {
    draw: (source) => context.drawImage(source, 0, 0, width, height),
    jpeg: (quality) => canvas.convertToBlob({ type: "image/jpeg", quality }),
    videoFrame: (timestamp) => new VideoFrame(canvas, { timestamp }),
  };
}

/** The frame size within the profile; H.264 needs even sides of 16 or more. */
export function liveSize(
  width: number,
  height: number,
  session: Pick<LiveSession, "maxWidth" | "maxHeight">,
  even: boolean,
): { width: number; height: number } | undefined {
  if (width <= 0 || height <= 0) return undefined;
  const fitted = fitWithin(width, height, session.maxWidth, session.maxHeight);
  if (!even) return fitted;
  const size = {
    width: fitted.width - (fitted.width % 2),
    height: fitted.height - (fitted.height % 2),
  };
  return size.width >= 16 && size.height >= 16 ? size : undefined;
}

/** The profile a session names, when it is one this Player can produce. */
export function sessionProfile(
  session: LiveSession,
  offered: ReadonlySet<string>,
): LiveProfile | undefined {
  const profile = liveProfile(session.profile);
  if (!profile || !offered.has(profile.id)) return undefined;
  if (profile.transport !== session.transport) return undefined;
  // An inconsistent H.264 session fails closed to no streaming.
  if (profile.transport === "h264" && session.codec !== H264_CODEC) {
    return undefined;
  }
  return profile;
}

interface Degradation {
  session: string;
  profile: string;
}

export class LiveCoordinator {
  private wakeUp: (() => void) | undefined;
  private encoders: Map<string, Acceleration> | undefined;
  private stream: LiveStream | undefined;
  private degraded: Degradation | undefined;

  constructor(private readonly deps: LiveDependencies) {}

  wake(): void {
    this.wakeUp?.();
  }

  async run(signal: AbortSignal): Promise<void> {
    signal.addEventListener("abort", () => this.halt(), { once: true });
    while (!signal.aborted) {
      let wait = IDLE_POLL_MS;
      try {
        wait = await this.step();
      } catch (error) {
        if (
          error instanceof PlayerAPIError &&
          [401, 403].includes(error.status)
        ) {
          this.halt();
          return;
        }
      }
      await this.pause(wait, signal);
    }
  }

  /** One reconcile. Returns the next wait. */
  async step(): Promise<number> {
    if (this.deps.source.state !== "on") {
      this.halt();
      return IDLE_POLL_MS;
    }
    this.encoders ??= await (
      this.deps.probe ?? (() => probeH264(LIVE_PROFILES))
    )();
    const offered = [...this.encoders.keys(), MJPEG_FALLBACK];
    const query = new URLSearchParams();
    for (const id of offered) query.append("profile", id);
    const degraded = this.degraded;
    if (degraded) {
      query.set("degradedSession", degraded.session);
      query.set("degradedProfile", degraded.profile);
    }
    const session = await this.deps.request<LiveSession>(
      `/api/v1/player/live-stream-session?${query}`,
    );
    if (this.degraded === degraded) this.degraded = undefined;
    const profile = session.active
      ? sessionProfile(session, new Set(offered))
      : undefined;
    if (!profile) {
      this.stopStream();
      return IDLE_POLL_MS;
    }
    if (!this.stream?.serves(session)) {
      this.stopStream();
      this.stream = new LiveStream(
        this.deps,
        session,
        profile,
        this.encoders.get(profile.id),
        () => {
          this.degraded = { session: session.id, profile: profile.id };
          this.stopStream();
          this.wake();
        },
      );
      this.stream.start();
    }
    return ACTIVE_POLL_MS;
  }

  private stopStream(): void {
    this.stream?.stop();
    this.stream = undefined;
  }

  /** Capture ended: no stream, and a fresh probe next time. */
  private halt(): void {
    this.stopStream();
    this.encoders = undefined;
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

/** One session and profile generation, until it is replaced or stops. */
export class LiveStream {
  private timer: unknown;
  private running = false;
  private busy = false;
  private encoder: H264Encoder | undefined;
  private opening = false;
  private encoderSize: string | undefined;
  private canvasKey: string | undefined;
  private canvas: FrameCanvas | undefined;
  private sequence = 0n;
  private needKey = true;
  private waitingForKey = true;
  private lastKeyAt = -Infinity;
  /** The authority of each frame given to the encoder, by timestamp. */
  private readonly stamps = new Map<number, CaptureStamp & { at: number }>();
  private readonly monitor: DowngradeMonitor | undefined;
  private lastSlotAt: number | undefined;
  private readonly startedAt: number;
  private readonly setTimer: (run: () => void, delay: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(
    private readonly deps: LiveDependencies,
    private readonly session: LiveSession,
    private readonly profile: LiveProfile,
    private readonly acceleration: Acceleration | undefined,
    private readonly failed: () => void,
  ) {
    this.startedAt = this.monotonic();
    this.monitor =
      profile.transport === "h264"
        ? new DowngradeMonitor(profile.id, profile.fps)
        : undefined;
    this.setTimer = deps.setTimer ?? ((run, delay) => setTimeout(run, delay));
    this.clearTimer =
      deps.clearTimer ??
      ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  serves(session: LiveSession): boolean {
    return (
      this.running &&
      session.id === this.session.id &&
      session.profileGeneration === this.session.profileGeneration &&
      session.profile === this.session.profile
    );
  }

  start(): void {
    this.running = true;
    this.schedule();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    this.closeEncoder();
  }

  private schedule(): void {
    if (!this.running) return;
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      void this.tick().finally(() => this.schedule());
    }, this.session.frameIntervalMillis);
  }

  /** One frame slot. */
  async tick(): Promise<void> {
    if (!this.running) return;
    const slotAt = this.monotonic();
    const late = this.judgeSlot(slotAt);
    if (!this.running) return;
    if (this.busy) {
      this.sampleSlot(0, true);
      return;
    }
    if (this.deps.gate.block()) {
      // Nothing protected reaches the encoder. The next frame after the
      // state ends is a keyframe from a new encoder.
      this.closeEncoder();
      return;
    }
    const video = this.deps.source.frame();
    if (!video) return;
    // A frame presented before the protected surface left is never read.
    if (!this.deps.source.freshSince(this.deps.gate.clearSince())) return;
    const even = this.profile.transport === "h264";
    const size = liveSize(
      video.videoWidth,
      video.videoHeight,
      this.session,
      even,
    );
    if (!size) return;
    const canvas = this.canvasFor(size);
    const stamp = stampOf(this.deps.gate, this.deps.source);
    if (this.profile.transport === "mjpeg") {
      this.busy = true;
      try {
        await this.sendJpeg(canvas, video, size, stamp);
      } finally {
        this.busy = false;
      }
      return;
    }
    const before = this.monotonic();
    const queued = this.encodeFrame(canvas, video, size, stamp);
    if (queued !== undefined)
      this.sampleSlot(this.monotonic() - before, late, queued);
  }

  /**
   * Advances the downgrade monitor to this slot. Returns whether the slot
   * came more than one frame interval late (a throttled or busy page).
   */
  private judgeSlot(now: number): boolean {
    const previous = this.lastSlotAt;
    this.lastSlotAt = now;
    if (!this.monitor || previous === undefined) return false;
    const delta = Math.max(0, now - previous);
    const verdict = this.monitor.tick(delta);
    if (verdict.kind === "degrade") {
      this.fail();
      return false;
    }
    return delta > 2 * this.session.frameIntervalMillis;
  }

  private sampleSlot(captureMs: number, missed: boolean, backlog = 0): void {
    this.monitor?.sample({
      captureMs,
      missedDeadline: missed,
      backlog,
    });
  }

  private canvasFor(size: { width: number; height: number }): FrameCanvas {
    const key = `${size.width}x${size.height}`;
    if (this.canvasKey !== key || !this.canvas) {
      this.canvas = (this.deps.canvas ?? offscreenCanvas)(
        size.width,
        size.height,
      );
      this.canvasKey = key;
    }
    return this.canvas;
  }

  private async sendJpeg(
    canvas: FrameCanvas,
    video: HTMLVideoElement,
    size: { width: number; height: number },
    stamp: CaptureStamp,
  ): Promise<void> {
    canvas.draw(video);
    const capturedAt = this.wall();
    for (const quality of JPEG_QUALITIES) {
      const blob = await canvas.jpeg(quality);
      if (blob.size > this.session.maxFrameBytes) continue;
      const jpeg = new Uint8Array(await blob.arrayBuffer());
      // The last point before the pixels leave the page.
      if (!this.running || !this.authorized(stamp)) return;
      this.deps.socket.send(
        tclsV1({
          sessionId: this.session.id,
          capturedAtMillis: capturedAt,
          width: size.width,
          height: size.height,
          jpeg,
        }),
        this.session.maxFrameBytes,
      );
      return;
    }
  }

  private authorized(stamp: CaptureStamp): boolean {
    return stillAuthorized(this.deps.gate, this.deps.source, stamp);
  }

  /**
   * Gives one frame to the encoder. Returns the encoder backlog when the
   * slot was measured, or undefined while no encoder is open.
   */
  private encodeFrame(
    canvas: FrameCanvas,
    video: HTMLVideoElement,
    size: { width: number; height: number },
    stamp: CaptureStamp,
  ): number | undefined {
    const key = `${size.width}x${size.height}`;
    if (this.encoderSize !== key) {
      // A delta cannot change the dimensions.
      this.closeEncoder();
      this.encoderSize = key;
    }
    if (!this.encoder) {
      if (!this.opening) void this.openEncoder(size);
      return undefined;
    }
    const backlog = this.encoder.queued;
    if (backlog > MAX_ENCODER_QUEUE) {
      // Encoder pressure: the slot is missed, not queued.
      this.sampleSlot(0, true, backlog);
      return undefined;
    }
    const now = this.monotonic();
    const keyFrame =
      this.needKey || now - this.lastKeyAt >= KEYFRAME_INTERVAL_MS;
    canvas.draw(video);
    const timestamp = Math.round((now - this.startedAt) * 1000);
    const frame = canvas.videoFrame(timestamp);
    this.remember(timestamp, stamp, now);
    try {
      this.encoder.encode(frame, keyFrame);
    } catch {
      this.fail();
      return undefined;
    } finally {
      frame.close();
    }
    if (keyFrame) {
      this.needKey = false;
      this.lastKeyAt = now;
    }
    return backlog;
  }

  private remember(timestamp: number, stamp: CaptureStamp, at: number): void {
    this.stamps.set(timestamp, { ...stamp, at });
    // Units the encoder dropped never come back; keep the map bounded.
    while (this.stamps.size > 2 * (MAX_ENCODER_QUEUE + 2)) {
      this.stamps.delete(this.stamps.keys().next().value!);
    }
  }

  private async openEncoder(size: { width: number; height: number }) {
    if (!this.acceleration) {
      this.fail();
      return;
    }
    this.opening = true;
    const encoder = await (this.deps.openEncoder ?? openWebCodecsEncoder)(
      this.profile,
      size,
      this.acceleration,
      (unit) => this.sendUnit(unit, size),
      () => this.fail(),
    ).catch(() => undefined);
    this.opening = false;
    if (!this.running || `${size.width}x${size.height}` !== this.encoderSize) {
      encoder?.close();
      return;
    }
    if (!encoder) {
      this.fail();
      return;
    }
    this.encoder = encoder;
    this.needKey = true;
    this.waitingForKey = true;
  }

  private sendUnit(unit: EncodedUnit, size: { width: number; height: number }) {
    if (!this.running) return;
    if (
      !validAccessUnit(unit.payload, unit.keyframe) ||
      (unit.keyframe && !constrainedBaseline(unit.payload))
    ) {
      this.fail();
      return;
    }
    const sequence = this.sequence;
    this.sequence += 1n;
    const stamp = this.stamps.get(Math.round(unit.timestampMicros));
    this.stamps.delete(Math.round(unit.timestampMicros));
    // The frame's authority may have ended while it was encoded.
    if (!stamp || !this.authorized(stamp)) {
      this.needKey = true;
      this.waitingForKey = true;
      return;
    }
    if (this.waitingForKey && !unit.keyframe) return;
    const sent = this.deps.socket.send(
      tclsV2({
        sessionId: this.session.id,
        profile: this.profile,
        sequence,
        timestampMicros: BigInt(Math.max(0, Math.round(unit.timestampMicros))),
        width: size.width,
        height: size.height,
        keyframe: unit.keyframe,
        payload: unit.payload,
      }),
      this.session.maxFrameBytes,
    );
    if (sent) {
      this.monitor?.chunk();
      if (unit.keyframe) this.waitingForKey = false;
    } else {
      // The server would see a gap: every delta waits for the next keyframe.
      this.monitor?.resync();
      this.needKey = true;
      this.waitingForKey = true;
    }
  }

  private fail(): void {
    if (!this.running) return;
    this.stop();
    this.failed();
  }

  private closeEncoder(): void {
    this.encoder?.close();
    this.encoder = undefined;
    this.stamps.clear();
    this.needKey = true;
    this.waitingForKey = true;
  }

  private monotonic(): number {
    return this.deps.monotonicNow?.() ?? performance.now();
  }

  private wall(): number {
    return this.deps.wallNow?.() ?? Date.now();
  }
}
