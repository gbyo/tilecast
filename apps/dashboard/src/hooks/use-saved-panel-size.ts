import { useState } from "react";

/**
 * How much of a split editor one pane takes, as a percentage. It is a viewing
 * preference of this browser, never part of what is being edited.
 */
export function useSavedPanelSize(
  key: string,
  { fallback, min, max }: { fallback: number; min: number; max: number },
) {
  // Read once: the panel keeps only its first size, so only the first render
  // should touch browser storage.
  const [size] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(key));
      return saved >= min && saved <= max ? saved : fallback;
    } catch {
      return fallback;
    }
  });
  const save = (next: number) => {
    try {
      window.localStorage.setItem(key, String(Math.round(next)));
    } catch {
      // The split still works for this visit without browser storage.
    }
  };
  return [size, save] as const;
}
