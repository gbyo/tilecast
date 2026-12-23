import { describe, expect, it } from "vitest";
import { PlayerAPIError } from "../api";
import {
  ACTIVE_CAPTURE_MS,
  captureOnce,
  IDLE_POLL_MS,
  NOT_AUTHORIZED,
  PreviewCoordinator,
  STARTING_RETRY_MS,
  type PreviewDependencies,
  type PreviewSession,
} from "./preview";
import type { CaptureBlock } from "./gate";
import type { CaptureSourceState } from "./tab-source";

const video = { videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
const image = { blob: new Blob(["jpeg"]), width: 960, height: 540 };

function harness(options: {
  session?: Partial<PreviewSession>;
  state?: CaptureSourceState;
  block?: CaptureBlock;
  blockAfter?: CaptureBlock;
  fresh?: boolean;
  duringStill?: (authority: { epoch: number; generation: number }) => void;
}) {
  let now = 100_000;
  let block = options.block;
  const authority = { epoch: 1, generation: 1 };
  const uploads: Record<string, unknown>[] = [];
  const dependencies: PreviewDependencies = {
    request: async <T>() =>
      ({
        active: true,
        captureIntervalSeconds: 20,
        captureNow: false,
        ...options.session,
      }) as T,
    upload: async (_path, form) => {
      uploads.push(Object.fromEntries(form.entries()));
    },
    source: {
      state: options.state ?? "on",
      get generation() {
        return authority.generation;
      },
      frame: () => (options.state === "starting" ? undefined : video),
      freshSince: () => options.fresh ?? true,
    },
    gate: {
      block: () => block,
      get epoch() {
        return authority.epoch;
      },
      clearSince: () => 0,
    },
    playerVersion: "0.27.0",
    wallNow: () => Date.UTC(2026, 11, 14, 12),
    monotonicNow: () => now,
    still: async () => {
      if (options.blockAfter) block = options.blockAfter;
      options.duringStill?.(authority);
      return image;
    },
  };
  return {
    dependencies,
    uploads,
    advance: (ms: number) => (now += ms),
    coordinator: new PreviewCoordinator(dependencies),
  };
}

describe("preview capture", () => {
  it("waits for a frame newer than the last protected surface", async () => {
    const { coordinator, uploads, dependencies } = harness({ fresh: false });
    expect((await captureOnce(dependencies)).kind).toBe("retry");
    expect(await coordinator.step()).toBe(STARTING_RETRY_MS);
    expect(uploads).toEqual([]);
  });

  it("drops a still when the stream or the authority changed while it encoded", async () => {
    for (const change of [
      (authority: { epoch: number }) => (authority.epoch += 1),
      (authority: { generation: number }) => (authority.generation += 1),
    ]) {
      const { coordinator, uploads } = harness({ duringStill: change });
      expect(await coordinator.step()).toBe(STARTING_RETRY_MS);
      expect(uploads).toEqual([]);
    }
  });

  it("uploads the captured tab with its size and capture time", async () => {
    const { coordinator, uploads } = harness({});
    expect(await coordinator.step()).toBe(IDLE_POLL_MS);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toMatchObject({
      playerVersion: "0.27.0",
      width: "960",
      height: "540",
      capturedAt: "2026-12-14T12:00:00.000Z",
    });
    expect(uploads[0]!.preview).toBeInstanceOf(Blob);
    expect(uploads[0]!.failureStatus).toBeUndefined();
  });

  it("says capture is off instead of uploading anything", async () => {
    const { coordinator, uploads } = harness({ state: "off" });
    await coordinator.step();
    expect(uploads).toEqual([
      { playerVersion: "0.27.0", failureStatus: NOT_AUTHORIZED },
    ]);
  });

  it("never uploads pixels of a protected screen, even one that appears during capture", async () => {
    const before = harness({ block: "protected_state" });
    await before.coordinator.step();
    expect(before.uploads).toEqual([
      { playerVersion: "0.27.0", failureStatus: "protected_state" },
    ]);
    const during = harness({ blockAfter: "protected_state" });
    await during.coordinator.step();
    expect(during.uploads).toEqual([
      { playerVersion: "0.27.0", failureStatus: "protected_state" },
    ]);
  });

  it("follows the lease cadence and captures at once when Studio asks", async () => {
    const steady = harness({});
    await steady.coordinator.step();
    steady.advance(5_000);
    expect(await steady.coordinator.step()).toBe(ACTIVE_CAPTURE_MS - 5_000);
    expect(steady.uploads).toHaveLength(1);
    steady.advance(ACTIVE_CAPTURE_MS);
    await steady.coordinator.step();
    expect(steady.uploads).toHaveLength(2);

    const asked = harness({ session: { captureNow: true } });
    await asked.coordinator.step();
    await asked.coordinator.step();
    expect(asked.uploads).toHaveLength(2);

    const idle = harness({ session: { active: false } });
    expect(await idle.coordinator.step()).toBe(IDLE_POLL_MS);
    expect(idle.uploads).toEqual([]);
  });

  it("waits briefly for a starting capture and captures again once it changes", async () => {
    const starting = harness({ state: "starting" });
    expect(await starting.coordinator.step()).toBe(STARTING_RETRY_MS);
    expect(starting.uploads).toEqual([]);
    const changed = harness({});
    await changed.coordinator.step();
    changed.coordinator.invalidate();
    await changed.coordinator.step();
    expect(changed.uploads).toHaveLength(2);
  });

  it("treats an expired lease as idle and stops on a revoked binding", async () => {
    const expired = harness({});
    expired.dependencies.upload = async () => {
      throw new PlayerAPIError(409, "preview_session_expired");
    };
    expect(await expired.coordinator.step()).toBe(IDLE_POLL_MS);
    const revoked = harness({});
    revoked.dependencies.request = async () => {
      throw new PlayerAPIError(401, "browser_session_required");
    };
    await expect(
      revoked.coordinator.run(new AbortController().signal),
    ).resolves.toBeUndefined();
  });

  it("refuses an image the bounds cannot hold", async () => {
    const { dependencies } = harness({});
    dependencies.still = async () => undefined;
    expect(await captureOnce(dependencies)).toEqual({
      kind: "failed",
      status: "capture_out_of_bounds",
    });
  });
});
