import { expect, it } from "vitest";
import { heartbeatPayload } from "./heartbeat";

const support = {
  presentationSchemas: [1, 2, 3],
  declarativeCapabilities: { "content.text": 1 },
  widgetComponents: { "widget.tilecast.clock": 2 },
};

it("reports the Runtime's capability names exactly as the contract defines them", () => {
  const payload = heartbeatPayload({
    screenWidth: 1280,
    screenHeight: 720,
    hostVersion: "0.1.0",
    uptimeSeconds: 12.7,
    playing: true,
    support,
  });
  expect(payload.playerFamily).toBe("browser");
  expect(payload.nativePresentationCapabilities).toEqual({
    "content.text": 1,
    "widget.tilecast.clock": 2,
  });
  expect(payload.presentationSchemaVersions).toEqual([1, 2, 3]);
  expect(payload.webRuntimeVersion).toBe(0);
  expect(payload.uptimeSeconds).toBe(12);
});

it("reports remote web support in the field the server reads", () => {
  const payload = heartbeatPayload({
    screenWidth: 1280,
    screenHeight: 720,
    hostVersion: "0.1.0",
    uptimeSeconds: 1,
    playing: true,
    support: {
      ...support,
      declarativeCapabilities: { "content.text": 1, "web.remote": 3 },
    },
  });
  expect(payload.webRuntimeVersion).toBe(3);
});

it("omits the presentation report until the Runtime is ready", () => {
  const payload = heartbeatPayload({
    screenWidth: 1280,
    screenHeight: 720,
    hostVersion: "0.1.0",
    uptimeSeconds: 1,
    playing: false,
    support: undefined,
  });
  // An empty table here would replace the last full report on the server.
  expect(payload).not.toHaveProperty("presentationSchemaVersions");
  expect(payload).not.toHaveProperty("nativePresentationCapabilities");
  expect(payload).not.toHaveProperty("webRuntimeVersion");
});

it("repeats the server's selection and omits what it does not know", () => {
  const playlistId = "11111111-1111-4111-8111-111111111111";
  const payload = heartbeatPayload({
    screenWidth: 0,
    screenHeight: 0,
    hostVersion: "0.1.0",
    uptimeSeconds: 1,
    playing: false,
    support,
    currentItemId: "not-a-uuid",
    selection: {
      source: "schedule",
      contentType: "playlist",
      contentId: playlistId,
      selectionId: null,
      playlistId,
      layoutId: null,
      scheduleId: null,
      takeoverId: null,
      nextTransitionAt: "2026-10-01T12:00:00.000Z",
    },
  });
  expect(payload).toMatchObject({
    screenWidth: 1,
    screenHeight: 1,
    playbackState: "idle",
    selectionSource: "schedule",
    currentPlaylistId: playlistId,
    nextTransitionAt: "2026-10-01T12:00:00.000Z",
  });
  expect(payload).not.toHaveProperty("currentItemId");
  expect(payload).not.toHaveProperty("activeManifestVersion");
});

it("reports a resting screen as asleep, never as playing", () => {
  const payload = heartbeatPayload({
    screenWidth: 1280,
    screenHeight: 720,
    hostVersion: "0.1.0",
    uptimeSeconds: 1,
    playing: true,
    resting: true,
    support,
  });
  expect(payload.playbackState).toBe("sleep");
});

it("sends generic reliability facts and the bounded browser section", () => {
  const payload = heartbeatPayload({
    screenWidth: 1280,
    screenHeight: 720,
    hostVersion: "0.1.0",
    uptimeSeconds: 1,
    playing: false,
    support,
    reliability: {
      foregroundState: "background",
      immersiveModeActive: true,
      keepScreenOn: false,
      activeHoursState: "off_hours",
      cachedFallbackAvailable: true,
      lastHealthyPlaybackAt: "2026-10-01T11:00:00.000Z",
      cacheUsedBytes: 10.9,
      deviceClockOffsetSeconds: -3.4,
      browser: {
        browserName: "edge",
        browserMajorVersion: 154,
        wakeLock: "released",
      },
    },
  });
  expect(payload).toMatchObject({
    safeMode: false,
    foregroundState: "background",
    immersiveModeActive: true,
    keepScreenOn: false,
    activeHoursState: "off_hours",
    cachedFallbackAvailable: true,
    lastHealthyPlaybackAt: "2026-10-01T11:00:00.000Z",
    cacheUsedBytes: 10,
    deviceClockOffsetSeconds: -3,
    browser: { browserName: "edge", wakeLock: "released" },
  });
  expect(payload).not.toHaveProperty("availableStorageBytes");
  expect(payload).not.toHaveProperty("lastSuccessfulSyncAt");
});

it("carries the generic capability report when the caller sends one", () => {
  const base = {
    screenWidth: 1280,
    screenHeight: 720,
    hostVersion: "0.1.0",
    uptimeSeconds: 12.7,
    playing: true,
    support,
  };
  expect(heartbeatPayload(base)).not.toHaveProperty("playerCapabilities");
  const reported = heartbeatPayload({
    ...base,
    capabilities: {
      "display.power": { version: 1, provider: "fake" },
    },
  });
  expect(reported.playerCapabilities).toEqual({
    "display.power": { version: 1, provider: "fake" },
  });
  // An explicit empty set clears the stored report.
  expect(
    heartbeatPayload({ ...base, capabilities: {} }).playerCapabilities,
  ).toEqual({});
});

it("reports a disabled screen as disabled unless an override plays", () => {
  const base = {
    screenWidth: 1280,
    screenHeight: 720,
    hostVersion: "0.1.0",
    uptimeSeconds: 1,
    support,
    playbackDisabled: true,
  };
  const held = heartbeatPayload({ ...base, playing: false });
  expect(held).toMatchObject({
    playbackState: "disabled",
    playbackDisabled: true,
  });
  // A Takeover or Quick Present still plays on a disabled Screen.
  expect(heartbeatPayload({ ...base, playing: true }).playbackState).toBe(
    "playing",
  );
  expect(
    heartbeatPayload({ ...base, playing: false, resting: true }).playbackState,
  ).toBe("sleep");
});
