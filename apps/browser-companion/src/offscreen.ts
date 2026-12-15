import { OffscreenCaptureSession, type CaptureBinding } from "./capture-session";
import { validScreenshotPayload, type ScreenshotPayload } from "@tilecast/companion-protocol";

/**
 * Extension-internal transport only. The Player/content bridge cannot send
 * these messages. Stream IDs never enter the page protocol; only a bounded
 * JPEG result may leave the extension.
 * Only the worker can arm a source after the user explicitly authorizes it.
 * The internal data plane returns only one validated JPEG per request.
 */
const session = new OffscreenCaptureSession();

function isBinding(value: unknown): value is CaptureBinding {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    Object.keys(row).length === 4 &&
    Number.isSafeInteger(row.tabId) &&
    (row.tabId as number) >= 0 &&
    [row.documentId, row.connectionId, row.grantId].every(
      (id) => typeof id === "string" && id.length > 0 && id.length <= 128,
    )
  );
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.tab !== undefined ||
    (sender.url !== undefined &&
      sender.url !== chrome.runtime.getURL("background.js")) ||
    typeof message !== "object" ||
    message === null
  ) {
    return;
  }
  const request = message as Record<string, unknown>;
  if (request.target !== "tilecast-screenshot-offscreen") return;
  if (!isBinding(request.binding)) return;
  const binding = request.binding;
  switch (request.kind) {
    case "start":
      if (
        typeof request.streamId !== "string" ||
        request.streamId.length === 0 ||
        request.streamId.length > 4096
      ) {
        return;
      }
      void session.start(binding, request.streamId).then((ready) => respond({ ready }));
      return true;
    case "snapshot":
      void (async () => {
        try {
          const { image, ...metadata } = await session.snapshot(binding);
          const bytes = new Uint8Array(await image.arrayBuffer());
          let binary = "";
          for (let offset = 0; offset < bytes.length; offset += 8192) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
          }
          const screenshot: ScreenshotPayload = {
            ...metadata,
            jpegBase64: btoa(binary),
          };
          respond(session.ready(binding) && validScreenshotPayload(screenshot) ? screenshot : null);
        } catch {
          respond(null);
        }
      })();
      return true;
    case "status":
      respond({ ready: session.ready(binding) });
      return;
    case "stop":
      session.stop(binding);
      respond({ ready: false });
      return;
    default:
      return;
  }
});

window.addEventListener("pagehide", () => session.stop());
