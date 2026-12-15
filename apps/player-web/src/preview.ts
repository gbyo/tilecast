import type { ScreenshotPayload } from "@tilecast/companion-protocol";

export type PreviewFailure = "sensitive_protected_state" | "renderer_unavailable";

interface PreviewSession {
  active: boolean;
  captureNow: boolean;
  expiresAt?: string;
}

interface PreviewHost {
  session(): Promise<PreviewSession>;
  ready(): boolean;
  current(): boolean;
  capture(): Promise<ScreenshotPayload | null>;
  upload(image: ScreenshotPayload): Promise<void>;
  failure(code: PreviewFailure): Promise<void>;
}

/** The existing Server lease owns request timing. Never capture on a timer
 * or upload after the authorized presentation changed. */
export async function fulfillPreviewRequest(host: PreviewHost): Promise<void> {
  const session = await host.session();
  if (!session.active || !session.captureNow) return;
  // The Server rechecks lease expiry at upload. No reliance on an uncorrected
  // local clock to decide whether the Server's lease is active.
  if (!host.current()) {
    await host.failure("sensitive_protected_state");
    return;
  }
  if (!host.ready()) {
    await host.failure("renderer_unavailable");
    return;
  }
  const image = await host.capture();
  if (!host.current()) {
    await host.failure("sensitive_protected_state");
    return;
  }
  if (!image || !host.ready()) {
    await host.failure("renderer_unavailable");
    return;
  }
  await host.upload(image);
}
