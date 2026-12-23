import { describe, expect, it, vi } from "vitest";
import type { EncodedUnit, H264Encoder, OpenEncoder } from "./encoder";
import {
  LiveCoordinator,
  LiveStream,
  MJPEG_FALLBACK,
  liveSize,
  sessionProfile,
  type FrameCanvas,
  type LiveDependencies,
  type LiveSession,
} from "./live";
import { liveProfile } from "./tcls";

const SESSION = "bffef4b1-f9b5-4b25-9d4f-864fba88d86d";
const KEY = Uint8Array.from([
  0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0xff, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80,
  0, 0, 0, 1, 0x65, 0x88, 0x84,
]);
const DELTA = Uint8Array.from([0, 0, 1, 0x41, 0x88, 0xa0]);
const PLAIN_BASELINE_KEY = Uint8Array.from(
  [...KEY].map((byte, index) => (index === 6 ? 0 : byte)),
);

function session(overrides: Partial<LiveSession> = {}): LiveSession {
  return {
    id: SESSION,
    active: true,
    profile: "h264-540p15",
    transport: "h264",
    codec: "avc1.42e01f",
    profileGeneration: 0,
    frameIntervalMillis: 67,
    maxWidth: 960,
    maxHeight: 540,
    maxFrameBytes: 512 * 1024,
    ...overrides,
  };
}

const video = { videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement;

function rig(overrides: Partial<LiveDependencies> = {}) {
  const sent: Uint8Array[] = [];
  const requests: string[] = [];
  let accept = true;
  let blocked: "protected_state" | undefined;
  let now = 0;
  let fresh = true;
  const authority = { epoch: 1, generation: 1 };
  const encoders: {
    encoded: boolean[];
    closed: boolean;
    output: (unit: EncodedUnit) => void;
    failed: () => void;
  }[] = [];
  const openEncoder: OpenEncoder = async (
    _profile,
    _size,
    _acceleration,
    output,
    failed,
  ) => {
    const record = { encoded: [] as boolean[], closed: false, output, failed };
    encoders.push(record);
    const encoder: H264Encoder = {
      queued: 0,
      encode: (_frame, keyFrame) => record.encoded.push(keyFrame),
      close: () => (record.closed = true),
    };
    return encoder;
  };
  const canvas = (): FrameCanvas => ({
    draw: () => {},
    jpeg: async (quality) =>
      new Blob([new Uint8Array(quality > 0.6 ? 2_000 : 500)]),
    videoFrame: () => ({ close: () => {} }) as VideoFrame,
  });
  const deps: LiveDependencies = {
    request: async <T>(path: string) => {
      requests.push(path);
      return session() as T;
    },
    socket: {
      send: (frame) => {
        if (accept) sent.push(frame);
        return accept;
      },
    },
    source: {
      state: "on",
      frame: () => video,
      get generation() {
        return authority.generation;
      },
      freshSince: () => fresh,
    },
    gate: {
      block: () => blocked,
      get epoch() {
        return authority.epoch;
      },
      clearSince: () => 0,
    },
    probe: async () => new Map([["h264-540p15", "prefer-software" as const]]),
    openEncoder,
    canvas,
    monotonicNow: () => now,
    wallNow: () => 1_000,
    setTimer: () => undefined,
    clearTimer: () => {},
    ...overrides,
  };
  return {
    deps,
    sent,
    requests,
    encoders,
    refuse: (value: boolean) => (accept = !value),
    /** Moves the monotonic clock to `ms`. */
    at: (ms: number) => (now = ms),
    stale: (value: boolean) => (fresh = !value),
    authority,
    block: (value: boolean) =>
      (blocked = value ? "protected_state" : undefined),
  };
}

describe("liveSize", () => {
  it("fits the profile, keeps sides even for H.264, and never upscales", () => {
    expect(liveSize(1280, 720, session(), true)).toEqual({
      width: 960,
      height: 540,
    });
    expect(liveSize(1366, 768, session(), true)).toEqual({
      width: 960,
      height: 540,
    });
    expect(liveSize(1365, 767, session(), true)).toEqual({
      width: 960,
      height: 538,
    });
    expect(liveSize(640, 360, session(), true)).toEqual({
      width: 640,
      height: 360,
    });
    expect(liveSize(10, 10, session(), true)).toBeUndefined();
  });
});

describe("sessionProfile", () => {
  const offered = new Set(["h264-540p15", MJPEG_FALLBACK]);
  it("accepts only a consistent profile this Player offered", () => {
    expect(sessionProfile(session(), offered)?.id).toBe("h264-540p15");
    expect(
      sessionProfile(session({ codec: undefined }), offered),
    ).toBeUndefined();
    expect(
      sessionProfile(session({ transport: "mjpeg" }), offered),
    ).toBeUndefined();
    expect(
      sessionProfile(session({ profile: "h264-720p15" }), offered),
    ).toBeUndefined();
    expect(
      sessionProfile(
        session({
          profile: MJPEG_FALLBACK,
          transport: "mjpeg",
          codec: undefined,
        }),
        offered,
      )?.id,
    ).toBe(MJPEG_FALLBACK);
  });
});

describe("LiveCoordinator", () => {
  it("does nothing without capture, and offers probed profiles when it is on", async () => {
    const off = rig({
      source: {
        state: "off",
        generation: 0,
        frame: () => undefined,
        freshSince: () => true,
      },
    });
    await new LiveCoordinator(off.deps).step();
    expect(off.requests).toEqual([]);

    const on = rig();
    await new LiveCoordinator(on.deps).step();
    expect(on.requests).toEqual([
      "/api/v1/player/live-stream-session?profile=h264-540p15&profile=mjpeg-360p8",
    ]);
  });

  it("reports a failed encoder as degraded on the next poll", async () => {
    const live = rig();
    const coordinator = new LiveCoordinator(live.deps);
    await coordinator.step();
    const stream = (coordinator as unknown as { stream: LiveStream }).stream;
    await stream.tick();
    await Promise.resolve();
    live.encoders[0]!.failed();
    await coordinator.step();
    expect(live.requests[1]).toBe(
      `/api/v1/player/live-stream-session?profile=h264-540p15&profile=mjpeg-360p8&degradedSession=${SESSION}&degradedProfile=h264-540p15`,
    );
    await coordinator.step();
    expect(live.requests[2]).not.toContain("degraded");
  });
});

async function h264Stream(live: ReturnType<typeof rig>, failed = vi.fn()) {
  const stream = new LiveStream(
    live.deps,
    session(),
    liveProfile("h264-540p15")!,
    "prefer-software",
    failed,
  );
  stream.start();
  await stream.tick(); // opens the encoder
  await Promise.resolve();
  return { stream, failed };
}

/** Ticks the stream at each time, in milliseconds since it started. */
async function ticks(
  live: ReturnType<typeof rig>,
  stream: LiveStream,
  times: number[],
) {
  for (const time of times) {
    live.at(time);
    await stream.tick();
  }
}

describe("LiveStream (H.264)", () => {
  it("starts on a keyframe and frames units as TCLS version 2", async () => {
    const live = rig();
    const { stream } = await h264Stream(live);
    await ticks(live, stream, [67, 134, 201]);
    expect(live.encoders[0]!.encoded).toEqual([true, false, false]);
    live.encoders[0]!.output({
      payload: DELTA,
      keyframe: false,
      timestampMicros: 67_000,
    });
    expect(live.sent).toHaveLength(0);
    live.encoders[0]!.output({
      payload: KEY,
      keyframe: true,
      timestampMicros: 134_000,
    });
    live.encoders[0]!.output({
      payload: DELTA,
      keyframe: false,
      timestampMicros: 201_000,
    });
    expect(live.sent).toHaveLength(2);
    const view = new DataView(live.sent[0]!.buffer);
    expect(live.sent[0]![4]).toBe(2);
    expect(live.sent[0]![5]).toBe(2);
    expect(live.sent[0]![6]).toBe(1);
    expect(view.getBigUint64(24)).toBe(1n);
    expect(view.getUint16(40)).toBe(960);
    expect(view.getUint16(42)).toBe(540);
    expect(new DataView(live.sent[1]!.buffer).getBigUint64(24)).toBe(2n);
  });

  it("waits for a keyframe after a refused unit, and asks for one", async () => {
    const live = rig();
    const { stream } = await h264Stream(live);
    await ticks(live, stream, [67, 134, 201]);
    live.encoders[0]!.output({
      payload: KEY,
      keyframe: true,
      timestampMicros: 67_000,
    });
    live.refuse(true);
    live.encoders[0]!.output({
      payload: DELTA,
      keyframe: false,
      timestampMicros: 134_000,
    });
    live.refuse(false);
    live.encoders[0]!.output({
      payload: DELTA,
      keyframe: false,
      timestampMicros: 201_000,
    });
    expect(live.sent).toHaveLength(1);
    await ticks(live, stream, [268]);
    expect(live.encoders[0]!.encoded.at(-1)).toBe(true);
  });

  it("stops the encoder in a protected state and sends nothing from it", async () => {
    const live = rig();
    const { stream } = await h264Stream(live);
    await ticks(live, stream, [67]);
    live.block(true);
    live.encoders[0]!.output({
      payload: KEY,
      keyframe: true,
      timestampMicros: 67_000,
    });
    await ticks(live, stream, [134]);
    expect(live.sent).toHaveLength(0);
    expect(live.encoders[0]!.closed).toBe(true);
    live.block(false);
    await ticks(live, stream, [201]);
    await Promise.resolve();
    expect(live.encoders).toHaveLength(2);
  });

  it("drops a unit whose authority changed while it was encoded", async () => {
    for (const change of [
      (authority: { epoch: number }) => (authority.epoch += 1),
      (authority: { generation: number }) => (authority.generation += 1),
    ]) {
      const live = rig();
      const { stream } = await h264Stream(live);
      await ticks(live, stream, [67]);
      change(live.authority);
      live.encoders[0]!.output({
        payload: KEY,
        keyframe: true,
        timestampMicros: 67_000,
      });
      expect(live.sent).toHaveLength(0);
      // A unit the encoder never received has no authority either.
      live.encoders[0]!.output({
        payload: KEY,
        keyframe: true,
        timestampMicros: 999_000,
      });
      expect(live.sent).toHaveLength(0);
      await ticks(live, stream, [134]);
      expect(live.encoders[0]!.encoded.at(-1)).toBe(true);
    }
  });

  it("never reads a frame older than the last protected surface", async () => {
    const live = rig();
    const { stream } = await h264Stream(live);
    live.stale(true);
    await ticks(live, stream, [67, 134]);
    expect(live.encoders[0]!.encoded).toEqual([]);
    live.stale(false);
    await ticks(live, stream, [201]);
    expect(live.encoders[0]!.encoded).toEqual([true]);
  });

  it("degrades a profile whose output stays too low, and not before", async () => {
    const live = rig();
    const { stream, failed } = await h264Stream(live);
    live.refuse(true);
    let time = 0;
    // Every unit is refused: no output. Warm-up, then two bad windows.
    while (time < 12_900) {
      time += 67;
      await ticks(live, stream, [time]);
      live.encoders.at(-1)!.output({
        payload: KEY,
        keyframe: true,
        timestampMicros: time * 1000,
      });
    }
    expect(failed).not.toHaveBeenCalled();
    while (time < 13_400) {
      time += 67;
      await ticks(live, stream, [time]);
    }
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("holds a profile that delivers its rate", async () => {
    const live = rig();
    const { stream, failed } = await h264Stream(live);
    for (let time = 67; time < 30_000; time += 67) {
      await ticks(live, stream, [time]);
      live.encoders[0]!.output({
        payload: KEY,
        keyframe: true,
        timestampMicros: time * 1000,
      });
    }
    expect(failed).not.toHaveBeenCalled();
    expect(live.sent.length).toBeGreaterThan(400);
  });

  it("fails the stream on output that is not Constrained Baseline", async () => {
    const live = rig();
    const { stream, failed } = await h264Stream(live);
    await ticks(live, stream, [67]);
    live.encoders[0]!.output({
      payload: PLAIN_BASELINE_KEY,
      keyframe: true,
      timestampMicros: 67_000,
    });
    expect(failed).toHaveBeenCalledTimes(1);
    expect(live.sent).toHaveLength(0);
    expect(live.encoders[0]!.closed).toBe(true);
  });
});

describe("LiveStream (MJPEG)", () => {
  it("lowers JPEG quality to fit the frame limit and frames TCLS version 1", async () => {
    const live = rig();
    const stream = new LiveStream(
      live.deps,
      session({
        profile: MJPEG_FALLBACK,
        transport: "mjpeg",
        codec: undefined,
        maxWidth: 640,
        maxHeight: 640,
        maxFrameBytes: 1_000,
      }),
      liveProfile(MJPEG_FALLBACK)!,
      undefined,
      vi.fn(),
    );
    stream.start();
    await stream.tick();
    expect(live.sent).toHaveLength(1);
    const view = new DataView(live.sent[0]!.buffer);
    expect(live.sent[0]![4]).toBe(1);
    expect(view.getUint16(29)).toBe(640);
    expect(view.getUint16(31)).toBe(360);
    expect(live.sent[0]!.byteLength).toBe(33 + 500);
  });
});
