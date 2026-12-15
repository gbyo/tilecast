import { describe, expect, it, vi } from "vitest";
import { fulfillPreviewRequest } from "./preview";

const image = {
  jpegBase64: "YWJj",
  width: 320,
  height: 180,
  capturedAt: "2026-12-14T00:00:00.000Z",
};

function host() {
  return {
    session: vi.fn(async () => ({ active: true, captureNow: true })),
    ready: vi.fn(() => true),
    current: vi.fn(() => true),
    capture: vi.fn(async () => image),
    upload: vi.fn(async () => undefined),
    failure: vi.fn(async () => undefined),
  };
}

describe("Browser preview lease", () => {
  it("captures only when an active lease requests a frame", async () => {
    const h = host();
    h.session.mockResolvedValueOnce({ active: false, captureNow: true });
    h.session.mockResolvedValueOnce({ active: true, captureNow: false });
    await fulfillPreviewRequest(h);
    await fulfillPreviewRequest(h);
    expect(h.capture).not.toHaveBeenCalled();
    await fulfillPreviewRequest(h);
    expect(h.upload).toHaveBeenCalledWith(image);
  });

  it("never captures a protected presentation", async () => {
    const h = host();
    h.current.mockReturnValue(false);
    await fulfillPreviewRequest(h);
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.failure).toHaveBeenCalledWith("sensitive_protected_state");
  });

  it("drops frames if the presentation changes during capture", async () => {
    const h = host();
    h.current.mockReturnValueOnce(true).mockReturnValue(false);
    await fulfillPreviewRequest(h);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.failure).toHaveBeenCalledWith("sensitive_protected_state");
  });

  it("reports unavailable capture if the Companion is revoked", async () => {
    const h = host();
    h.ready.mockReturnValueOnce(true).mockReturnValue(false);
    await fulfillPreviewRequest(h);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.failure).toHaveBeenCalledWith("renderer_unavailable");
  });
});
