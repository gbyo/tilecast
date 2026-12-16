import { describe, expect, it, vi } from "vitest";
import type { TypedCapabilityResult } from "../capability-providers";
import {
  TAB_CAPTURE,
  TabCaptureSource,
  type CaptureChannel,
} from "./tab-source";

class FakeChannel implements CaptureChannel {
  granted = true;
  calls: Record<string, unknown>[] = [];
  answer: TypedCapabilityResult = {
    success: true,
    code: "granted",
    data: { streamId: "3YopXp+FiUbMMa5RGwg5+g==" },
  };
  private listeners = new Set<() => void>();
  has(capability: string) {
    return capability === TAB_CAPTURE && this.granted;
  }
  async invoke(_operation: string, input: Record<string, unknown>) {
    this.calls.push(input);
    return input.action === "claim"
      ? this.answer
      : { success: true, code: "recorded" };
  }
  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  set(granted: boolean) {
    this.granted = granted;
    for (const listener of this.listeners) listener();
  }
}

function fakeStream() {
  const ended = new EventTarget();
  const track = {
    stopped: false,
    stop() {
      this.stopped = true;
    },
    addEventListener: (type: string, listener: () => void) =>
      ended.addEventListener(type, listener),
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track, end: () => ended.dispatchEvent(new Event("ended")) };
}

const fakeVideo = () =>
  ({
    videoWidth: 1280,
    videoHeight: 720,
    play: async () => undefined,
  }) as unknown as HTMLVideoElement;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("tab capture source", () => {
  it("claims the grant once, opens the stream, and reports it active", async () => {
    const channel = new FakeChannel();
    const { stream } = fakeStream();
    const open = vi.fn(async () => stream);
    const source = new TabCaptureSource(channel, open, fakeVideo);
    source.attach();
    await settle();
    expect(open).toHaveBeenCalledExactlyOnceWith("3YopXp+FiUbMMa5RGwg5+g==");
    expect(source.state).toBe("on");
    expect(source.frame()?.videoWidth).toBe(1280);
    expect(channel.calls).toEqual([{ action: "claim" }, { action: "active" }]);
  });

  it("stops at once when the capability disappears, and does not restart", async () => {
    const channel = new FakeChannel();
    const { stream, track } = fakeStream();
    const open = vi.fn(async () => stream);
    const source = new TabCaptureSource(channel, open, fakeVideo);
    source.attach();
    await settle();
    channel.set(false);
    expect(source.state).toBe("off");
    expect(track.stopped).toBe(true);
    expect(source.frame()).toBeUndefined();
    await settle();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("reports why when the browser ends the track or the stream cannot open", async () => {
    const channel = new FakeChannel();
    const first = fakeStream();
    const source = new TabCaptureSource(
      channel,
      async () => first.stream,
      fakeVideo,
    );
    source.attach();
    await settle();
    first.end();
    expect(source.state).toBe("off");
    expect(channel.calls.at(-1)).toEqual({
      action: "ended",
      reason: "track_ended",
    });

    const refused = new FakeChannel();
    const failing = new TabCaptureSource(
      refused,
      async () => {
        throw new DOMException("no", "AbortError");
      },
      fakeVideo,
    );
    failing.attach();
    await settle();
    expect(failing.state).toBe("off");
    expect(refused.calls.at(-1)).toEqual({
      action: "ended",
      reason: "capture_failed",
    });
  });

  it("never opens a stream for a refused or used grant", async () => {
    const channel = new FakeChannel();
    channel.answer = { success: false, code: "capture_grant_used" };
    const open = vi.fn();
    const source = new TabCaptureSource(channel, open, fakeVideo);
    source.attach();
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(source.state).toBe("off");
  });

  it("drops a stream that arrives after capture was turned off", async () => {
    const channel = new FakeChannel();
    const { stream, track } = fakeStream();
    let resolve!: (value: MediaStream) => void;
    const source = new TabCaptureSource(
      channel,
      () => new Promise((done) => (resolve = done)),
      fakeVideo,
    );
    source.attach();
    await settle();
    channel.set(false);
    resolve(stream);
    await settle();
    expect(track.stopped).toBe(true);
    expect(source.state).toBe("off");
  });

  it("knows how fresh its frame is only from capture time or stream order", async () => {
    let deliver!: (now: number, metadata: { captureTime?: number }) => void;
    const video = () =>
      ({
        videoWidth: 1280,
        videoHeight: 720,
        play: async () => undefined,
        requestVideoFrameCallback: (
          callback: (now: number, metadata: { captureTime?: number }) => void,
        ) => {
          deliver = callback;
          return 1;
        },
      }) as unknown as HTMLVideoElement;
    const clock = { ms: 500 };
    const channel = new FakeChannel();
    const source = new TabCaptureSource(
      channel,
      async () => fakeStream().stream,
      video,
      () => clock.ms,
    );
    source.attach();
    await settle();
    // Nothing protected was shown: any frame will do.
    expect(source.freshSince(-Infinity)).toBe(true);
    // The stream was requested at 500: none of its frames is older.
    expect(source.freshSince(400)).toBe(true);
    // A protected surface left at 1000. No frame seen yet proves nothing.
    expect(source.freshSince(1_000)).toBe(false);
    deliver(1_500, { captureTime: 1_200 });
    expect(source.freshSince(1_000)).toBe(true);
    expect(source.freshSince(1_200)).toBe(false);
    // Arrival alone never proves freshness, however late the frame arrives,
    // and an earlier capture time does not vouch for a frame without one.
    deliver(60_000, {});
    expect(source.freshSince(1_000)).toBe(false);
    // A stream the user granted again after the protected surface is fresh.
    channel.set(false);
    clock.ms = 61_000;
    channel.set(true);
    await settle();
    expect(source.state).toBe("on");
    expect(source.freshSince(1_000)).toBe(true);
    expect(source.freshSince(61_000)).toBe(false);
  });

  it("revokes for the page's own reason and moves its generation", async () => {
    const channel = new FakeChannel();
    const { stream, track } = fakeStream();
    const source = new TabCaptureSource(channel, async () => stream, fakeVideo);
    source.attach();
    await settle();
    const generation = source.generation;
    source.revoke("binding_replaced");
    expect(source.state).toBe("off");
    expect(track.stopped).toBe(true);
    expect(source.generation).toBeGreaterThan(generation);
    expect(channel.calls.at(-1)).toEqual({
      action: "ended",
      reason: "binding_replaced",
    });
  });
});
