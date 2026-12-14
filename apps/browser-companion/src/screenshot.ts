/**
 * Snapshot engine for an already-authorized, video-only tab capture stream.
 * Runs in an extension DOM context, not the service worker or Player page.
 *
 * The caller must own authorization, navigation/document binding, and
 * the authenticated preview request. No capture permissions or capability
 * advertisement are enabled by this module.
 */

// Existing Server preview limits (internal/previews/service.go).
import {
  PREVIEW_MAX_WIDTH,
  PREVIEW_MAX_HEIGHT,
  PREVIEW_MAX_BYTES,
} from "@tilecast/companion-protocol";
export { PREVIEW_MAX_WIDTH, PREVIEW_MAX_HEIGHT, PREVIEW_MAX_BYTES };

export type ScreenshotFailure =
  | "protected_state"
  | "renderer_unavailable"
  | "renderer_timeout"
  | "capture_out_of_bounds"
  | "capture_invalid";

export class ScreenshotError extends Error {
  constructor(readonly code: ScreenshotFailure) {
    super(code);
  }
}

export interface Screenshot {
  image: Blob;
  width: number;
  height: number;
  capturedAt: string;
}

export function previewDimensions(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1
  ) {
    throw new ScreenshotError("capture_invalid");
  }
  const scale = Math.min(
    1,
    PREVIEW_MAX_WIDTH / width,
    PREVIEW_MAX_HEIGHT / height,
  );
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function jpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

/** Owns the stream and stops all of its tracks on close or invalid input. */
export class TabScreenshot {
  private closed = false;
  private busy = false;
  private cancelFrame: (() => void) | undefined;
  private readonly video: HTMLVideoElement;

  constructor(private readonly stream: MediaStream) {
    if (
      stream.getAudioTracks().length !== 0 ||
      stream.getVideoTracks().length !== 1 ||
      stream.getVideoTracks()[0]?.readyState !== "live"
    ) {
      for (const track of stream.getTracks()) track.stop();
      throw new ScreenshotError("capture_invalid");
    }
    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = stream;
    stream.getVideoTracks()[0]!.addEventListener(
      "ended",
      () => this.close(),
      { once: true },
    );
  }

  get ready(): boolean {
    const track = this.stream.getVideoTracks()[0];
    return !this.closed && track?.readyState === "live" && !track.muted;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelFrame?.();
    this.video.pause();
    this.video.srcObject = null;
    for (const track of this.stream.getTracks()) track.stop();
  }

  private requireCurrent(isCurrent: () => boolean): void {
    if (!isCurrent()) throw new ScreenshotError("protected_state");
    if (!this.ready) throw new ScreenshotError("renderer_unavailable");
  }

  private freshFrame(): Promise<void> {
    return new Promise((resolve, reject) => {
      let callback = 0;
      let settled = false;
      const finish = (error?: ScreenshotError) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.video.cancelVideoFrameCallback(callback);
        this.cancelFrame = undefined;
        if (error) reject(error);
        else resolve();
      };
      const timeout = setTimeout(
        () => finish(new ScreenshotError("renderer_timeout")),
        2_000,
      );
      this.cancelFrame = () =>
        finish(new ScreenshotError("renderer_unavailable"));
      callback = this.video.requestVideoFrameCallback(() => finish());
      void this.video.play().catch(() =>
        finish(new ScreenshotError("renderer_unavailable")),
      );
    });
  }

  /**
   * Capture actual tab pixels once, not a DOM approximation or a recording.
   * The caller's live policy check must cover the bound document and active
   * presentation, including protected states. Check it before sampling and
   * again before returning bytes after asynchronous encoding.
   */
  async snapshot(isCurrent: () => boolean): Promise<Screenshot> {
    this.requireCurrent(isCurrent);
    if (this.busy) throw new ScreenshotError("renderer_unavailable");
    this.busy = true;
    let canvas: HTMLCanvasElement | undefined;
    try {
      await this.freshFrame();
      this.requireCurrent(isCurrent);
      const dimensions = previewDimensions(
        this.video.videoWidth,
        this.video.videoHeight,
      );
      const capturedAt = new Date().toISOString();
      canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new ScreenshotError("capture_invalid");
      canvas.width = dimensions.width;
      canvas.height = dimensions.height;
      context.drawImage(this.video, 0, 0, canvas.width, canvas.height);
      // Stop processing video frames while encoding or waiting for a request.
      // The user-authorized source stream itself remains open until close().
      this.video.pause();
      for (const quality of [0.5, 0.42, 0.34, 0.28]) {
        const image = await jpeg(canvas, quality);
        this.requireCurrent(isCurrent);
        if (!image || image.type !== "image/jpeg" || image.size === 0) {
          throw new ScreenshotError("capture_invalid");
        }
        if (image.size <= PREVIEW_MAX_BYTES) {
          return { image, ...dimensions, capturedAt };
        }
      }
      throw new ScreenshotError("capture_out_of_bounds");
    } finally {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      this.video.pause();
      this.busy = false;
    }
  }
}
