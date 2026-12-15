import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureController, popupRequest } from "./capture-control";

const url = "https://signage.example.org/player/lobby";
const origin = new URL(url).origin;

let stored: Record<string, unknown>;
let current: { id: number; url: string; active: boolean; status: string };
let permission: boolean;
let stream: ReturnType<typeof vi.fn>;
let close: ReturnType<typeof vi.fn>;
let relay: ReturnType<typeof vi.fn>;
let ping: ReturnType<typeof vi.fn>;
let controller: CaptureController;
const start = { target: "tilecast-screenshot-worker", kind: "start", tabId: 7 } as const;
const status = { ...start, kind: "status" } as const;

beforeEach(() => {
  stored = {};
  current = { id: 7, url, active: true, status: "complete" };
  permission = true;
  stream = vi.fn(async () => "opaque");
  close = vi.fn(async () => undefined);
  relay = vi.fn(async () => ({ ready: true }));
  ping = vi.fn(async () => ({ ready: true }));
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async () => stored,
        set: async (value: Record<string, unknown>) => Object.assign(stored, value),
        remove: async (keys: string[]) => { for (const key of keys) delete stored[key]; },
      },
    },
    tabs: { get: async () => current, sendMessage: ping },
    permissions: { contains: async () => permission },
    offscreen: { createDocument: async () => undefined, closeDocument: close },
    tabCapture: { getMediaStreamId: stream },
    runtime: { sendMessage: relay },
  });
  controller = new CaptureController(async () => ({
    origins: [origin],
    connections: [{ tabId: 7, url, origin, documentId: "doc", connectionId: "conn" }],
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("screenshot authorization controller", () => {
  it("rejects malformed local requests", () => {
    expect(popupRequest({ ...start, streamId: "injected" })).toBeUndefined();
    expect(popupRequest({ ...start, tabId: -1 })).toBeUndefined();
    expect(popupRequest(start)).toEqual(start);
  });

  it("arms only the exact granted document, retaining no stream ID", async () => {
    expect(await controller.popup(start)).toEqual({ ready: true });
    expect(stream).toHaveBeenCalledWith({ targetTabId: 7 });
    expect(ping).toHaveBeenCalledWith(
      7, { target: "tilecast-screenshot-content", connectionId: "conn" },
      { documentId: "doc" },
    );
    expect(JSON.stringify(stored)).not.toContain("opaque");
    expect(await controller.popup(status)).toEqual({ ready: true });
    expect(await controller.popup({ ...status, tabId: 8 })).toEqual({ ready: false });
  });

  it("refuses an inactive tab, a navigation, or a revoked permission", async () => {
    current.active = false;
    expect(await controller.popup(start)).toEqual({ ready: false });
    current.active = true;
    current.url = "https://other.example/";
    expect(await controller.popup(start)).toEqual({ ready: false });
    current.url = url;
    permission = false;
    expect(await controller.popup(start)).toEqual({ ready: false });
    expect(stream).not.toHaveBeenCalled();
  });

  it("reports readiness only to the exact authorized document", async () => {
    await controller.popup(start);
    expect(await controller.readyFor(7, "doc", "conn", url)).toBe(true);
    expect(await controller.readyFor(7, "other", "conn", url)).toBe(false);
    permission = false;
    expect(await controller.readyFor(7, "doc", "conn", url)).toBe(false);
    expect(stored).toEqual({});
  });

  it("closes the source on navigation and stops reporting readiness", async () => {
    await controller.popup(start);
    await controller.invalidate(7);
    expect(stored).toEqual({});
    expect(close).toHaveBeenCalled();
    expect(await controller.popup(status)).toEqual({ ready: false });
  });

  it("returns only a validated screenshot for the exact armed document", async () => {
    await controller.popup(start);
    const image = {
      jpegBase64: "YWJj",
      width: 2,
      height: 2,
      capturedAt: "2026-12-14T00:00:00.000Z",
    };
    relay.mockResolvedValueOnce(image);
    expect(await controller.snapshot(7, "other", "conn", url)).toBeNull();
    expect(await controller.snapshot(7, "doc", "conn", url)).toEqual(image);
    relay.mockResolvedValueOnce({ ...image, width: 961 });
    expect(await controller.snapshot(7, "doc", "conn", url)).toBeNull();
  });

  it("never samples an inactive tab even if its capture source survives", async () => {
    await controller.popup(start);
    current.active = false;
    expect(await controller.snapshot(7, "doc", "conn", url)).toBeNull();
    expect(relay.mock.calls.some(([message]) =>
      (message as { kind?: string }).kind === "snapshot",
    )).toBe(false);
    expect(stored).toEqual({});
  });

  it("times out a stalled offscreen request and releases the queue", async () => {
    vi.useFakeTimers();
    await controller.popup(start);
    relay.mockImplementationOnce(() => new Promise(() => {}));
    const pending = controller.snapshot(7, "doc", "conn", url);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toBeNull();
    expect(stored).toEqual({});
    expect(await controller.popup(status)).toEqual({ ready: false });
  });

  it("fails closed when the bound content document disappears", async () => {
    await controller.popup(start);
    ping.mockRejectedValueOnce(new Error("document replaced"));
    expect(await controller.popup(status)).toEqual({ ready: false });
    expect(stored).toEqual({});
  });
});
