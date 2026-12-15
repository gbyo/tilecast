import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { constrainedBaseline, validAccessUnit } from "./h264";
import {
  H264_CODEC,
  LIVE_PROFILES,
  MAX_ACCESS_UNIT_BYTES,
  MAX_MJPEG_FRAME_BYTES,
  TCLS_V2_HEADER_BYTES,
  liveProfile,
  tclsV1,
  tclsV2,
} from "./tcls";

interface Fixture {
  codec: string;
  maxAccessUnitBytes: number;
  maxMjpegFrameBytes: number;
  tclsV2HeaderBytes: number;
  profiles: {
    id: string;
    code: number;
    transport: string;
    maxWidth: number;
    maxHeight: number;
    fps: number;
    frameIntervalMillis: number;
    targetBitrate: number;
  }[];
  tclsV2: {
    valid: {
      name: string;
      sessionId: string;
      profile: string;
      sequence: number;
      timestampMicros: number;
      width: number;
      height: number;
      keyframe: boolean;
      payloadHex: string;
      packetHex: string;
    }[];
    invalid: { name: string; keyframe: boolean; payloadHex: string }[];
  };
}

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../../packages/player-contracts/fixtures/watch-live.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as Fixture;

const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
const hex = (value: Uint8Array) =>
  [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("");

describe("Watch Live wire contract", () => {
  it("matches the shared profile table and limits", () => {
    expect(H264_CODEC).toBe(fixture.codec);
    expect(MAX_ACCESS_UNIT_BYTES).toBe(fixture.maxAccessUnitBytes);
    expect(MAX_MJPEG_FRAME_BYTES).toBe(fixture.maxMjpegFrameBytes);
    expect(TCLS_V2_HEADER_BYTES).toBe(fixture.tclsV2HeaderBytes);
    expect(LIVE_PROFILES).toEqual(fixture.profiles);
  });

  it("frames each valid vector byte for byte", () => {
    for (const vector of fixture.tclsV2.valid) {
      const packet = tclsV2({
        sessionId: vector.sessionId,
        profile: liveProfile(vector.profile)!,
        sequence: BigInt(vector.sequence),
        timestampMicros: BigInt(vector.timestampMicros),
        width: vector.width,
        height: vector.height,
        keyframe: vector.keyframe,
        payload: bytes(vector.payloadHex),
      });
      expect(hex(packet), vector.name).toBe(vector.packetHex);
      expect(
        validAccessUnit(bytes(vector.payloadHex), vector.keyframe),
        vector.name,
      ).toBe(true);
    }
  });

  it("refuses every invalid access unit the server refuses", () => {
    for (const vector of fixture.tclsV2.invalid) {
      expect(
        validAccessUnit(bytes(vector.payloadHex), vector.keyframe),
        vector.name,
      ).toBe(false);
    }
  });

  it("refuses sizes outside the profile and MJPEG for TCLS version 2", () => {
    const unit = {
      sessionId: "bffef4b1-f9b5-4b25-9d4f-864fba88d86d",
      profile: liveProfile("h264-540p15")!,
      sequence: 1n,
      timestampMicros: 0n,
      width: 960,
      height: 540,
      keyframe: false,
      payload: bytes("0000014188a0"),
    };
    expect(() => tclsV2({ ...unit, width: 1280 })).toThrow(RangeError);
    expect(() => tclsV2({ ...unit, width: 961 })).toThrow(RangeError);
    expect(() =>
      tclsV2({ ...unit, profile: liveProfile("mjpeg-360p8")! }),
    ).toThrow(RangeError);
    expect(() => tclsV2({ ...unit, payload: new Uint8Array() })).toThrow(
      RangeError,
    );
  });

  it("frames a JPEG as TCLS version 1", () => {
    const packet = tclsV1({
      sessionId: "bffef4b1-f9b5-4b25-9d4f-864fba88d86d",
      capturedAtMillis: 1_000,
      width: 640,
      height: 360,
      jpeg: bytes("ffd8ffd9"),
    });
    expect(hex(packet)).toBe(
      "54434c53" +
        "01" +
        "bffef4b1f9b54b259d4f864fba88d86d" +
        "00000000000003e8" +
        "0280" +
        "0168" +
        "ffd8ffd9",
    );
    expect(() =>
      tclsV1({
        sessionId: "bffef4b1-f9b5-4b25-9d4f-864fba88d86d",
        capturedAtMillis: 0,
        width: 640,
        height: 360,
        jpeg: new Uint8Array(MAX_MJPEG_FRAME_BYTES + 1),
      }),
    ).toThrow(RangeError);
  });
});

describe("constrainedBaseline", () => {
  it("accepts Constrained Baseline and refuses plain Baseline or a higher level", () => {
    // OpenH264 and VideoToolbox SPS heads, as Chromium produced them.
    expect(constrainedBaseline(bytes("000000016742c01fdeadbeef"))).toBe(true);
    expect(constrainedBaseline(bytes("000000016742001fdeadbeef"))).toBe(false);
    expect(constrainedBaseline(bytes("0000000167e0c028deadbeef"))).toBe(false);
    expect(constrainedBaseline(bytes("000000016742c028deadbeef"))).toBe(false);
    expect(constrainedBaseline(bytes("0000000167428020deadbeef"))).toBe(false);
    expect(constrainedBaseline(bytes("0000014188a0"))).toBe(false);
  });
});
