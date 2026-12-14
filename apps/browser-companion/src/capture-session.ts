import { ScreenshotError, TabScreenshot, type Screenshot } from "./screenshot";

/**
 * The binding is minted by the worker after the local user invokes capture.
 * It identifies the exact document, not merely the origin or window.
 */
export interface CaptureBinding {
  tabId: number;
  documentId: string;
  connectionId: string;
  grantId: string;
}

export function sameCaptureBinding(a: CaptureBinding, b: CaptureBinding): boolean {
  return (
    a.tabId === b.tabId &&
    a.documentId === b.documentId &&
    a.connectionId === b.connectionId &&
    a.grantId === b.grantId
  );
}

type Source = Pick<TabScreenshot, "ready" | "snapshot" | "close">;

async function openTabStream(streamId: string): Promise<Source> {
  // The Chrome-specific constraint is consumed only by the offscreen
  // extension document. Never request microphone or desktop access.
  const constraints = {
    audio: false,
    video: {
      mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId },
    },
  } as unknown as MediaStreamConstraints;
  return new TabScreenshot(await navigator.mediaDevices.getUserMedia(constraints));
}

/** At most one explicitly authorized source. Never persists a stream ID. */
export class OffscreenCaptureSession {
  private generation = 0;
  private binding: CaptureBinding | undefined;
  private source: Source | undefined;

  constructor(private readonly open = openTabStream) {}

  async start(binding: CaptureBinding, streamId: string): Promise<boolean> {
    this.stop();
    const generation = this.generation;
    this.binding = { ...binding };
    let source: Source;
    try {
      source = await this.open(streamId);
    } catch {
      if (generation === this.generation) this.stop();
      return false;
    }
    if (generation !== this.generation || !source.ready) {
      source.close();
      if (generation === this.generation) this.stop();
      return false;
    }
    this.source = source;
    return true;
  }

  ready(binding: CaptureBinding): boolean {
    return (
      this.binding !== undefined &&
      sameCaptureBinding(this.binding, binding) &&
      this.source?.ready === true
    );
  }

  stop(binding?: CaptureBinding): void {
    if (
      binding &&
      (!this.binding || !sameCaptureBinding(this.binding, binding))
    ) {
      return;
    }
    this.generation += 1;
    this.binding = undefined;
    const source = this.source;
    this.source = undefined;
    source?.close();
  }

  async snapshot(binding: CaptureBinding): Promise<Screenshot> {
    const generation = this.generation;
    const source = this.source;
    const current = () =>
      generation === this.generation && this.ready(binding);
    if (!source || !current()) throw new ScreenshotError("protected_state");
    const screenshot = await source.snapshot(current);
    if (!current()) throw new ScreenshotError("protected_state");
    return screenshot;
  }
}
