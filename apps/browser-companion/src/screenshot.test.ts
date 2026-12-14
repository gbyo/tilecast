import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PREVIEW_MAX_BYTES,
  TabScreenshot,
  previewDimensions,
} from "./screenshot";

function source(sizes = [100], audio = false) {
  const track = {
    readyState: "live",
    muted: false,
    stop: vi.fn(),
    addEventListener: vi.fn(),
  };
  const audioTrack = { stop: vi.fn() };
  const stream = {
    getVideoTracks: () => [track],
    getAudioTracks: () => (audio ? [audioTrack] : []),
    getTracks: () => (audio ? [track, audioTrack] : [track]),
  } as unknown as MediaStream;
  let frame: (() => void) | undefined;
  const video = {
    muted: false,
    playsInline: false,
    srcObject: null,
    videoWidth: 1920,
    videoHeight: 1080,
    pause: vi.fn(),
    play: vi.fn(async () => undefined),
    requestVideoFrameCallback: vi.fn((callback: () => void) => {
      frame = callback;
      return 1;
    }),
    cancelVideoFrameCallback: vi.fn(() => {
      frame = undefined;
    }),
  };
  const drawImage = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage }),
    toBlob: vi.fn((callback: (blob: Blob) => void) => {
      callback(
        new Blob([new Uint8Array(sizes.shift() ?? 100)], {
          type: "image/jpeg",
        }),
      );
    }),
  };
  vi.stubGlobal("document", {
    createElement: (tag: string) => (tag === "video" ? video : canvas),
  });
  return {
    stream,
    track,
    audioTrack,
    video,
    canvas,
    drawImage,
    frame: () => frame?.(),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Companion screenshot engine", () => {
  it("fits landscape and portrait without upscaling", () => {
    expect(previewDimensions(1920, 1080)).toEqual({ width: 960, height: 540 });
    expect(previewDimensions(1080, 1920)).toEqual({ width: 304, height: 540 });
    expect(previewDimensions(100, 50)).toEqual({ width: 100, height: 50 });
    expect(() => previewDimensions(0, 100)).toThrow("capture_invalid");
  });

  it("captures a fresh frame and retries oversized JPEGs", async () => {
    const fake = source([PREVIEW_MAX_BYTES + 1, 200]);
    const capture = new TabScreenshot(fake.stream);
    const result = capture.snapshot(() => true);
    fake.frame();
    expect(await result).toMatchObject({
      width: 960,
      height: 540,
      image: { size: 200, type: "image/jpeg" },
    });
    expect(fake.drawImage).toHaveBeenCalledTimes(1);
    expect(fake.canvas.toBlob).toHaveBeenCalledTimes(2);
    expect(fake.canvas.width).toBe(0);
    expect(fake.video.pause).toHaveBeenCalled();
    capture.close();
    expect(fake.track.stop).toHaveBeenCalledOnce();
  });

  it("rejects audio tracks and stops them", () => {
    const fake = source([], true);
    expect(() => new TabScreenshot(fake.stream)).toThrow("capture_invalid");
    expect(fake.track.stop).toHaveBeenCalledOnce();
    expect(fake.audioTrack.stop).toHaveBeenCalledOnce();
  });

  it("refuses protected states before sampling or after encoding", async () => {
    const fake = source();
    const capture = new TabScreenshot(fake.stream);
    await expect(capture.snapshot(() => false)).rejects.toThrow(
      "protected_state",
    );
    expect(fake.drawImage).not.toHaveBeenCalled();
    let checks = 0;
    const result = capture.snapshot(() => ++checks < 3);
    fake.frame();
    await expect(result).rejects.toThrow("protected_state");
    expect(fake.canvas.width).toBe(0);
    capture.close();
  });

  it("cancels a pending snapshot when its source closes", async () => {
    const fake = source();
    const capture = new TabScreenshot(fake.stream);
    const result = capture.snapshot(() => true);
    capture.close();
    await expect(result).rejects.toThrow("renderer_unavailable");
    expect(fake.drawImage).not.toHaveBeenCalled();
    expect(capture.ready).toBe(false);
  });

  it("refuses concurrent snapshots and times out without a frame", async () => {
    vi.useFakeTimers();
    const fake = source();
    const capture = new TabScreenshot(fake.stream);
    const result = capture.snapshot(() => true);
    const failure = expect(result).rejects.toThrow("renderer_timeout");
    await expect(capture.snapshot(() => true)).rejects.toThrow(
      "renderer_unavailable",
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await failure;
    expect(fake.drawImage).not.toHaveBeenCalled();
    capture.close();
  });

  it("never returns an oversized image", async () => {
    const fake = source(Array(4).fill(PREVIEW_MAX_BYTES + 1));
    const capture = new TabScreenshot(fake.stream);
    const result = capture.snapshot(() => true);
    fake.frame();
    await expect(result).rejects.toThrow("capture_out_of_bounds");
    expect(fake.canvas.toBlob).toHaveBeenCalledTimes(4);
    capture.close();
  });
});
