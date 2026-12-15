/**
 * Watch Live frames for the Player socket (docs/live-streaming.md, "Wire
 * formats"). The producer side of the contract that
 * packages/player-contracts/fixtures/watch-live.json fixes; tcls.test.ts
 * checks both against it.
 */

export const H264_CODEC = "avc1.42e01f";
export const TCLS_V1_HEADER_BYTES = 33;
export const TCLS_V2_HEADER_BYTES = 48;
export const MAX_ACCESS_UNIT_BYTES = 512 * 1024;
export const MAX_MJPEG_FRAME_BYTES = 100 * 1024;

export type LiveTransport = "h264" | "mjpeg";

export interface LiveProfile {
  id: string;
  /** The permanent TCLS version 2 code; 0 for MJPEG. */
  code: number;
  transport: LiveTransport;
  maxWidth: number;
  maxHeight: number;
  fps: number;
  frameIntervalMillis: number;
  targetBitrate: number;
}

/** In the server's preference order. */
export const LIVE_PROFILES: readonly LiveProfile[] = [
  profile("h264-720p30", 4, "h264", 1280, 720, 30, 33, 2_500_000),
  profile("h264-720p15", 1, "h264", 1280, 720, 15, 67, 1_500_000),
  profile("h264-540p15", 2, "h264", 960, 540, 15, 67, 900_000),
  profile("h264-540p10", 3, "h264", 960, 540, 10, 100, 700_000),
  profile("mjpeg-540p10", 0, "mjpeg", 960, 960, 10, 100, 0),
  profile("mjpeg-360p8", 0, "mjpeg", 640, 640, 8, 125, 0),
];

function profile(
  id: string,
  code: number,
  transport: LiveTransport,
  maxWidth: number,
  maxHeight: number,
  fps: number,
  frameIntervalMillis: number,
  targetBitrate: number,
): LiveProfile {
  return {
    id,
    code,
    transport,
    maxWidth,
    maxHeight,
    fps,
    frameIntervalMillis,
    targetBitrate,
  };
}

export function liveProfile(id: string | undefined): LiveProfile | undefined {
  return LIVE_PROFILES.find((entry) => entry.id === id);
}

const MAGIC = [0x54, 0x43, 0x4c, 0x53];

function uuidBytes(id: string): Uint8Array {
  const hex = id.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new RangeError("session ID");
  const bytes = new Uint8Array(16);
  for (let index = 0; index < 16; index++) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function dimension(value: number, max: number, even: boolean): number {
  if (
    !Number.isInteger(value) ||
    value < (even ? 16 : 1) ||
    value > max ||
    (even && value % 2 !== 0)
  ) {
    throw new RangeError("frame size");
  }
  return value;
}

export interface JpegFrame {
  sessionId: string;
  capturedAtMillis: number;
  width: number;
  height: number;
  jpeg: Uint8Array;
}

/** One MJPEG frame: TCLS version 1. */
export function tclsV1(frame: JpegFrame): Uint8Array<ArrayBuffer> {
  if (
    frame.jpeg.byteLength === 0 ||
    frame.jpeg.byteLength > MAX_MJPEG_FRAME_BYTES
  ) {
    throw new RangeError("frame bytes");
  }
  const packet = new Uint8Array(TCLS_V1_HEADER_BYTES + frame.jpeg.byteLength);
  const view = new DataView(packet.buffer);
  packet.set(MAGIC, 0);
  packet[4] = 1;
  packet.set(uuidBytes(frame.sessionId), 5);
  view.setBigUint64(
    21,
    BigInt(Math.max(0, Math.trunc(frame.capturedAtMillis))),
  );
  view.setUint16(29, dimension(frame.width, 0xffff, false));
  view.setUint16(31, dimension(frame.height, 0xffff, false));
  packet.set(frame.jpeg, TCLS_V1_HEADER_BYTES);
  return packet;
}

export interface AccessUnit {
  sessionId: string;
  profile: LiveProfile;
  sequence: bigint;
  timestampMicros: bigint;
  width: number;
  height: number;
  keyframe: boolean;
  payload: Uint8Array;
}

/** One H.264 Annex B access unit: TCLS version 2. */
export function tclsV2(unit: AccessUnit): Uint8Array<ArrayBuffer> {
  if (unit.profile.transport !== "h264") throw new RangeError("profile");
  if (
    unit.payload.byteLength === 0 ||
    unit.payload.byteLength > MAX_ACCESS_UNIT_BYTES
  ) {
    throw new RangeError("access unit bytes");
  }
  const packet = new Uint8Array(TCLS_V2_HEADER_BYTES + unit.payload.byteLength);
  const view = new DataView(packet.buffer);
  packet.set(MAGIC, 0);
  packet[4] = 2;
  packet[5] = unit.profile.code;
  packet[6] = unit.keyframe ? 1 : 0;
  packet[7] = 0;
  packet.set(uuidBytes(unit.sessionId), 8);
  view.setBigUint64(24, unit.sequence);
  view.setBigUint64(32, unit.timestampMicros);
  view.setUint16(40, dimension(unit.width, unit.profile.maxWidth, true));
  view.setUint16(42, dimension(unit.height, unit.profile.maxHeight, true));
  view.setUint32(44, unit.payload.byteLength);
  packet.set(unit.payload, TCLS_V2_HEADER_BYTES);
  return packet;
}
