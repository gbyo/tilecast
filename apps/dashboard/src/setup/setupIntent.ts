import { useSyncExternalStore } from "react";
import { isUuid, type SetupIntent } from "./setupJourney";

// What this browser did during setup: the presentation it assigned or the
// test it started, and the progress of a guided publish. It is a record of a
// Studio action, not Server state. Another browser reconstructs the intent
// from the playback plan instead.
const intentKey = (screenId: string) => `tilecast.setup.intent.v1.${screenId}`;
const publishKey = (screenId: string) =>
  `tilecast.setup.publish.v1.${screenId}`;
const changed = "tilecast-setup-intent-changed";
const memory = new Map<string, string>();

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    if (value === null) memory.delete(key);
    else memory.set(key, value);
  }
  window.dispatchEvent(new Event(changed));
}

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(changed, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(changed, listener);
  };
}

function parseIntent(raw: string | null, screenId: string) {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<SetupIntent>;
    if (
      value.screenId !== screenId ||
      (value.source !== "assignment" && value.source !== "quick_present") ||
      (value.presentationType !== "playlist" &&
        value.presentationType !== "layout") ||
      !isUuid(value.contentId) ||
      typeof value.presentationId !== "string" ||
      (value.manifestVersion !== undefined &&
        typeof value.manifestVersion !== "number")
    )
      return undefined;
    return value as SetupIntent;
  } catch {
    return undefined;
  }
}

export function saveSetupIntent(intent: SetupIntent) {
  write(intentKey(intent.screenId), JSON.stringify(intent));
}

export function clearSetupIntent(screenId: string) {
  write(intentKey(screenId), null);
}

export function useSetupIntent(screenId: string | undefined) {
  const raw = useSyncExternalStore(
    subscribe,
    () => (screenId ? read(intentKey(screenId)) : null),
    () => null,
  );
  return screenId ? parseIntent(raw, screenId) : undefined;
}

/**
 * Progress of one guided publish, so a retry after a reload or an ambiguous
 * network failure continues the same playlist instead of creating another.
 */
export type PublishProgress = {
  attempt: string;
  startedAt: string;
  name: string;
  assetIds: string[];
  playlistId?: string;
  published?: boolean;
  submissionId?: string;
};

export function readPublishProgress(
  screenId: string,
): PublishProgress | undefined {
  const raw = read(publishKey(screenId));
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<PublishProgress>;
    if (
      typeof value.attempt !== "string" ||
      typeof value.name !== "string" ||
      typeof value.startedAt !== "string" ||
      !Array.isArray(value.assetIds) ||
      !value.assetIds.every(isUuid) ||
      (value.playlistId !== undefined && !isUuid(value.playlistId))
    )
      return undefined;
    return value as PublishProgress;
  } catch {
    return undefined;
  }
}

export function savePublishProgress(
  screenId: string,
  progress: PublishProgress | undefined,
) {
  write(publishKey(screenId), progress ? JSON.stringify(progress) : null);
}

const testKey = (screenId: string) => `tilecast.setup.test.v1.${screenId}`;

/** The display test image this browser uploaded for a screen. */
export type TestAsset = { assetId: string; width: number; height: number };

export function readTestAsset(screenId: string): TestAsset | undefined {
  const raw = read(testKey(screenId));
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<TestAsset>;
    if (
      !isUuid(value.assetId) ||
      typeof value.width !== "number" ||
      typeof value.height !== "number"
    )
      return undefined;
    return value as TestAsset;
  } catch {
    return undefined;
  }
}

export function saveTestAsset(screenId: string, asset: TestAsset | undefined) {
  write(testKey(screenId), asset ? JSON.stringify(asset) : null);
}
