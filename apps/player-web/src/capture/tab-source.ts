import type { TypedCapabilityResult } from "../capability-providers";

/** The Companion capability that grants capture of this tab. */
export const TAB_CAPTURE = "capture.tab";

/** The part of the Companion bridge the capture source uses. */
export interface CaptureChannel {
  has(capability: string): boolean;
  invoke(
    operation: string,
    input: Record<string, unknown>,
  ): Promise<TypedCapabilityResult>;
  onChange(listener: () => void): () => void;
}

export type OpenStream = (streamId: string) => Promise<MediaStream>;

/**
 * Opens the stream the Companion granted. The ID names this tab as both
 * the captured tab and the consumer, so Chrome gives it to no other
 * document, and only once. Video only: capturing tab audio would mute the
 * Player's own playback.
 */
export const openTabStream: OpenStream = (streamId) =>
  navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFrameRate: 30,
      },
    },
  } as unknown as MediaStreamConstraints);

export type CaptureSourceState = "off" | "starting" | "on";

/** How a source knows when the frame it holds was captured. */
interface FrameTime {
  at: number;
  /** `at` is the capture time the browser reported, not arrival. */
  captured: boolean;
}

/** The settle delay applied when only the arrival time is known. */
export const ARRIVAL_MARGIN_MS = 1_000;

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (
      now: number,
      metadata: { captureTime?: number; presentedFrames?: number },
    ) => void,
  ) => number;
};

/**
 * The presented pixels of this Player tab, while the operator allows it.
 *
 * Capture starts only when the Companion describes `capture.tab` to this
 * page, which happens after someone turns capture on in the Companion
 * popup on this computer. It stops when the capability disappears (capture
 * turned off, origin disconnected, Companion disabled or gone), when the
 * browser ends the track, or when the page goes away. The source never
 * restarts capture by itself: a new grant needs the user again.
 */
export class TabCaptureSource {
  private current: CaptureSourceState = "off";
  private stream: MediaStream | undefined;
  private video: HTMLVideoElement | undefined;
  private attempt = 0;
  private latest: FrameTime | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly channel: CaptureChannel,
    private readonly open: OpenStream = openTabStream,
    private readonly createVideo: () => HTMLVideoElement = () =>
      document.createElement("video"),
  ) {}

  get state(): CaptureSourceState {
    return this.current;
  }

  /**
   * Changes whenever the stream starts or stops. A capture that began with
   * one stream never uploads after another replaced it.
   */
  get generation(): number {
    return this.attempt;
  }

  /**
   * Whether the frame this source holds was captured after `since`, the
   * moment a protected surface or the identify overlay left the screen.
   * The browser's capture time is evidence; when only the arrival time is
   * known, the frame must also be at least `ARRIVAL_MARGIN_MS` newer.
   * Before the source has seen a frame it proves nothing.
   */
  freshSince(since: number): boolean {
    if (since === -Infinity) return true;
    const latest = this.latest;
    if (!latest) return false;
    return latest.captured
      ? latest.at > since
      : latest.at > since + ARRIVAL_MARGIN_MS;
  }

  /**
   * Ends capture for a reason the page knows and the Companion does not:
   * the binding changed, so the grant must not carry over to it. A new
   * grant needs the user again.
   */
  revoke(reason: string): void {
    if (this.current === "off" && !this.channel.has(TAB_CAPTURE)) return;
    this.end(reason);
  }

  /** Follows the Companion's capability set. Call once. */
  attach(): () => void {
    const detach = this.channel.onChange(() => void this.sync());
    void this.sync();
    return () => {
      detach();
      this.stop();
    };
  }

  /** The video element showing this tab, once it has a frame. */
  frame(): HTMLVideoElement | undefined {
    const video = this.video;
    if (this.current !== "on" || !video || video.videoWidth === 0) return;
    return video;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async sync(): Promise<void> {
    const granted = this.channel.has(TAB_CAPTURE);
    if (granted && this.current === "off") await this.start();
    else if (!granted && this.current !== "off") this.stop();
  }

  private async start(): Promise<void> {
    const attempt = ++this.attempt;
    this.set("starting");
    const claimed = await this.channel.invoke(TAB_CAPTURE, {
      action: "claim",
    });
    if (attempt !== this.attempt) return;
    const streamId = claimed.data?.streamId;
    if (!claimed.success || typeof streamId !== "string") {
      this.end("capture_failed");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await this.open(streamId);
    } catch {
      if (attempt === this.attempt) this.end("capture_failed");
      return;
    }
    if (attempt !== this.attempt || !this.channel.has(TAB_CAPTURE)) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (!track) {
      for (const each of stream.getTracks()) each.stop();
      this.end("capture_failed");
      return;
    }
    track.addEventListener("ended", () => {
      if (attempt === this.attempt) this.end("track_ended");
    });
    const video = this.createVideo();
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    this.stream = stream;
    this.video = video;
    this.watchFrames(video);
    try {
      await video.play();
    } catch {
      if (attempt === this.attempt) this.end("capture_failed");
      return;
    }
    if (attempt !== this.attempt) return;
    this.set("on");
    void this.channel.invoke(TAB_CAPTURE, { action: "active" });
  }

  /**
   * Records when each frame of the captured stream was taken. Chrome
   * reports `captureTime` for tab capture; arrival time is the fallback.
   */
  private watchFrames(video: FrameCallbackVideo): void {
    if (typeof video.requestVideoFrameCallback !== "function") return;
    const next = () =>
      video.requestVideoFrameCallback!((now, metadata) => {
        if (this.video !== video) return;
        this.latest =
          typeof metadata.captureTime === "number" &&
          Number.isFinite(metadata.captureTime)
            ? { at: metadata.captureTime, captured: true }
            : { at: now, captured: false };
        next();
      });
    next();
  }

  /** Stops capture and tells the Companion why, while it still listens. */
  private end(reason: string): void {
    const report = this.channel.has(TAB_CAPTURE);
    this.stop();
    if (report)
      void this.channel.invoke(TAB_CAPTURE, { action: "ended", reason });
  }

  private stop(): void {
    this.attempt += 1;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    if (this.video) this.video.srcObject = null;
    this.stream = undefined;
    this.video = undefined;
    this.latest = undefined;
    this.set("off");
  }

  private set(state: CaptureSourceState): void {
    if (this.current === state) return;
    this.current = state;
    for (const listener of this.listeners) listener();
  }
}
