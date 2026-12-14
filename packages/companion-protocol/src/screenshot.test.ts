import { describe, expect, it } from "vitest";
import {
  COMPANION_PROTOCOL,
  SCREENSHOT_SOURCE,
  PREVIEW_MAX_BYTES,
  parseCompanionMessage,
  parseScreenshotMessage,
  validScreenshotPayload,
} from "./protocol";

const envelope = {
  source: SCREENSHOT_SOURCE,
  protocol: COMPANION_PROTOCOL,
  connectionId: "connection",
  id: "request",
};
const screenshot = {
  jpegBase64: "YWJj",
  width: 960,
  height: 540,
  capturedAt: "2026-12-14T00:00:00.000Z",
};

describe("bounded screenshot data channel", () => {
  it("separates data from the existing Companion control protocol", () => {
    const request = { ...envelope, kind: "request" };
    const result = { ...envelope, kind: "result", screenshot };
    expect(parseScreenshotMessage(request)).toEqual(request);
    expect(parseScreenshotMessage(result)).toEqual(result);
    expect(parseCompanionMessage(request)).toBeUndefined();
    expect(parseCompanionMessage(result)).toBeUndefined();
    expect(parseScreenshotMessage({ ...request, url: "https://other.example" })).toBeUndefined();
  });

  it("enforces the exact decoded byte and dimension limits", () => {
    expect(validScreenshotPayload(screenshot)).toBe(true);
    const exact = Buffer.alloc(PREVIEW_MAX_BYTES).toString("base64");
    const oversized = Buffer.alloc(PREVIEW_MAX_BYTES + 1).toString("base64");
    expect(validScreenshotPayload({ ...screenshot, jpegBase64: exact })).toBe(true);
    expect(validScreenshotPayload({ ...screenshot, jpegBase64: oversized })).toBe(false);
    expect(validScreenshotPayload({ ...screenshot, jpegBase64: "!!!!" })).toBe(false);
    expect(validScreenshotPayload({ ...screenshot, width: 961 })).toBe(false);
    expect(validScreenshotPayload({ ...screenshot, height: 541 })).toBe(false);
    expect(validScreenshotPayload({ ...screenshot, capturedAt: "yesterday" })).toBe(false);
  });
});
