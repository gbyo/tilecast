import { describe, expect, it, vi } from "vitest";
import { OffscreenCaptureSession } from "./capture-session";

const binding = {
  tabId: 7,
  documentId: "document-a",
  connectionId: "connection-a",
  grantId: "grant-a",
};

function source() {
  return {
    ready: true,
    snapshot: vi.fn(async () => ({
      image: new Blob(["image"], { type: "image/jpeg" }),
      width: 2,
      height: 2,
      capturedAt: "2026-12-14T00:00:00.000Z",
    })),
    close: vi.fn(),
  };
}

describe("offscreen capture session", () => {
  it("only captures for the exact authorized document and grant", async () => {
    const fake = source();
    const session = new OffscreenCaptureSession(async () => fake);
    expect(await session.start(binding, "opaque")).toBe(true);
    await expect(
      session.snapshot({ ...binding, documentId: "document-b" }),
    ).rejects.toThrow("protected_state");
    await expect(
      session.snapshot({ ...binding, grantId: "grant-b" }),
    ).rejects.toThrow("protected_state");
    expect(fake.snapshot).not.toHaveBeenCalled();
    expect(await session.snapshot(binding)).toMatchObject({ width: 2 });
    session.stop(binding);
    expect(fake.close).toHaveBeenCalledOnce();
    expect(session.ready(binding)).toBe(false);
  });

  it("closes a stream that resolves after revocation", async () => {
    const fake = source();
    let resolve!: (value: ReturnType<typeof source>) => void;
    const session = new OffscreenCaptureSession(
      () => new Promise((done) => { resolve = done; }),
    );
    const start = session.start(binding, "opaque");
    session.stop(binding);
    resolve(fake);
    expect(await start).toBe(false);
    expect(fake.close).toHaveBeenCalledOnce();
  });

  it("discards a screenshot that completes after replacement", async () => {
    const fake = source();
    const next = source();
    let resolve!: (value: Awaited<ReturnType<typeof fake.snapshot>>) => void;
    fake.snapshot.mockImplementationOnce(
      () => new Promise((done) => { resolve = done; }),
    );
    const open = vi.fn().mockResolvedValueOnce(fake).mockResolvedValueOnce(next);
    const session = new OffscreenCaptureSession(open);
    await session.start(binding, "opaque");
    const pending = session.snapshot(binding);
    const replacement = { ...binding, grantId: "replacement" };
    await session.start(replacement, "another");
    session.stop(binding);
    resolve(await next.snapshot());
    await expect(pending).rejects.toThrow("protected_state");
    expect(fake.close).toHaveBeenCalledOnce();
    expect(session.ready(replacement)).toBe(true);
  });

  it("does not report a denied or ended source as ready", async () => {
    const fake = source();
    const session = new OffscreenCaptureSession(async () => fake);
    await session.start(binding, "opaque");
    fake.ready = false;
    expect(session.ready(binding)).toBe(false);
    session.stop();
    const denied = new OffscreenCaptureSession(async () => {
      throw new Error("denied");
    });
    expect(await denied.start(binding, "opaque")).toBe(false);
    expect(denied.ready(binding)).toBe(false);
  });
});
