/**
 * WebCodecs H.264 for Watch Live. The browser chooses the encoder, and a
 * hardware encoder can emit plain Baseline although `avc1.42e01f` asks for
 * Constrained Baseline. So the probe encodes one real frame for each
 * candidate and offers a profile only when the output is what Studio and the
 * server expect. This is feature detection, not user-agent sniffing.
 */
import { constrainedBaseline, validAccessUnit } from "./h264";
import { H264_CODEC, type LiveProfile } from "./tcls";

export type Acceleration = "prefer-hardware" | "prefer-software";

/**
 * Which encoders may serve each profile. A software encoder at 720p takes
 * CPU from playback, so 720p needs hardware. No 720p30: a browser tab cannot
 * hold it beside playback.
 */
export const CANDIDATES: Readonly<Record<string, readonly Acceleration[]>> = {
  "h264-720p15": ["prefer-hardware"],
  "h264-540p15": ["prefer-hardware", "prefer-software"],
  "h264-540p10": ["prefer-hardware", "prefer-software"],
};

const PROBE_TIMEOUT_MS = 3_000;

export interface EncodedUnit {
  payload: Uint8Array;
  keyframe: boolean;
  timestampMicros: number;
}

export interface H264Encoder {
  /** Frames waiting in the encoder. */
  readonly queued: number;
  encode(frame: VideoFrame, keyFrame: boolean): void;
  close(): void;
}

export type OpenEncoder = (
  profile: LiveProfile,
  size: { width: number; height: number },
  acceleration: Acceleration,
  output: (unit: EncodedUnit) => void,
  failed: () => void,
) => Promise<H264Encoder | undefined>;

function config(
  profile: LiveProfile,
  size: { width: number; height: number },
  acceleration: Acceleration,
): VideoEncoderConfig {
  return {
    codec: H264_CODEC,
    width: size.width,
    height: size.height,
    bitrate: profile.targetBitrate,
    framerate: profile.fps,
    hardwareAcceleration: acceleration,
    latencyMode: "realtime",
    avc: { format: "annexb" },
  };
}

/** A WebCodecs encoder that emits Annex B units, or nothing when refused. */
export const openWebCodecsEncoder: OpenEncoder = async (
  profile,
  size,
  acceleration,
  output,
  failed,
) => {
  if (typeof VideoEncoder === "undefined") return undefined;
  const wanted = config(profile, size, acceleration);
  try {
    if (!(await VideoEncoder.isConfigSupported(wanted)).supported) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  let open = true;
  const encoder = new VideoEncoder({
    output: (chunk) => {
      if (!open) return;
      const payload = new Uint8Array(chunk.byteLength);
      chunk.copyTo(payload);
      output({
        payload,
        keyframe: chunk.type === "key",
        timestampMicros: chunk.timestamp,
      });
    },
    error: () => {
      if (!open) return;
      open = false;
      failed();
    },
  });
  try {
    encoder.configure(wanted);
  } catch {
    return undefined;
  }
  return {
    get queued() {
      return encoder.encodeQueueSize;
    },
    encode(frame, keyFrame) {
      if (open) encoder.encode(frame, { keyFrame });
    },
    close() {
      open = false;
      if (encoder.state !== "closed") encoder.close();
    },
  };
};

/** One black frame of the given size, for the probe. */
function blackFrame(width: number, height: number): VideoFrame {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d")!;
  context.fillRect(0, 0, width, height);
  return new VideoFrame(canvas, { timestamp: 0 });
}

/**
 * True when this encoder produces a keyframe the server and Studio accept:
 * Constrained Baseline, SPS and PPS before the IDR.
 */
export async function encoderQualifies(
  profile: LiveProfile,
  acceleration: Acceleration,
  open: OpenEncoder = openWebCodecsEncoder,
  frame: (width: number, height: number) => VideoFrame = blackFrame,
): Promise<boolean> {
  const size = { width: profile.maxWidth, height: profile.maxHeight };
  let settle: (qualified: boolean) => void = () => {};
  const verdict = new Promise<boolean>((resolve) => (settle = resolve));
  const encoder = await open(
    profile,
    size,
    acceleration,
    (unit) =>
      settle(
        unit.keyframe &&
          validAccessUnit(unit.payload, true) &&
          constrainedBaseline(unit.payload),
      ),
    () => settle(false),
  );
  if (!encoder) return false;
  const timer = setTimeout(() => settle(false), PROBE_TIMEOUT_MS);
  const probe = frame(size.width, size.height);
  try {
    encoder.encode(probe, true);
  } catch {
    settle(false);
  } finally {
    probe.close();
  }
  const qualified = await verdict;
  clearTimeout(timer);
  encoder.close();
  return qualified;
}

/**
 * The H.264 profiles this browser can produce now, with the encoder that
 * qualified for each, in the server's preference order. A size and
 * acceleration are probed once.
 */
export async function probeH264(
  profiles: readonly LiveProfile[],
  qualifies: (
    profile: LiveProfile,
    acceleration: Acceleration,
  ) => Promise<boolean> = encoderQualifies,
): Promise<Map<string, Acceleration>> {
  const results = new Map<string, Promise<boolean>>();
  const chosen = new Map<string, Acceleration>();
  for (const profile of profiles) {
    for (const acceleration of CANDIDATES[profile.id] ?? []) {
      const key = `${profile.maxWidth}x${profile.maxHeight}:${acceleration}`;
      if (!results.has(key)) results.set(key, qualifies(profile, acceleration));
      if (await results.get(key)) {
        chosen.set(profile.id, acceleration);
        break;
      }
    }
  }
  return chosen;
}
