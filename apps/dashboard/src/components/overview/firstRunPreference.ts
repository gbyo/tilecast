import { useEffect, useSyncExternalStore } from "react";

const guideKey = (ownerId: string) => `tilecast.first-run.v1.${ownerId}`;

export function startFirstRunGuide(ownerId: string) {
  const key = guideKey(ownerId);
  if (!read(key)) write(key, "started");
}

type GuidePreference = "started" | "dismissed" | "";
const localFallback = new Map<string, GuidePreference>();
const preferenceEvent = "tilecast-first-run-changed";
function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(preferenceEvent, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(preferenceEvent, listener);
  };
}
function read(key: string): GuidePreference {
  try {
    const value = localStorage.getItem(key);
    return value === "started" || value === "dismissed" ? value : "";
  } catch {
    return localFallback.get(key) ?? "";
  }
}
function write(key: string, value: GuidePreference) {
  try {
    localStorage.setItem(key, value);
  } catch {
    localFallback.set(key, value);
  }
  window.dispatchEvent(new Event(preferenceEvent));
}

/** This is a convenience preference, not a record of system completion.
 * Every milestone is re-derived from the live server when the guide is open.
 */
export function useFirstRunGuide(
  ownerId: string | undefined,
  empty: boolean,
  inventoryReady: boolean,
  finished = false,
) {
  const key = guideKey(ownerId ?? "");
  const preference = useSyncExternalStore(
    subscribe,
    () => (ownerId ? read(key) : ""),
    () => "",
  );
  const visible = Boolean(
    ownerId &&
    inventoryReady &&
    !finished &&
    preference !== "dismissed" &&
    (empty || preference === "started"),
  );
  useEffect(() => {
    if (ownerId && inventoryReady && empty && preference === "")
      startFirstRunGuide(ownerId);
  }, [ownerId, inventoryReady, empty, preference]);
  return { visible, dismiss: () => write(key, "dismissed") };
}
