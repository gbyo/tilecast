import { useMemo, useSyncExternalStore } from "react";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import { newUuid } from "../../lib/uuid";
import { keepOnCanvas, withDescendants } from "./placementGeometry";
import { rescaleLayout } from "./rescaleLayout";

/** Copied layers. They stay available in other Layouts, tabs and visits. */
export interface LayoutClipboard {
  /** Only this account can paste them. */
  userId: string;
  layoutId: string;
  canvas: { width: number; height: number };
  /** The source of a details page. */
  detailsSource?: string;
  items: LayoutPlacement[];
}

const KEY = "tilecast.layout-clipboard";
const listeners = new Set<() => void>();
/** Used when the browser refuses to store the layers. */
let memory: string | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function stored(): string | null {
  try {
    return window.localStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

function parse(value: string | null, userId?: string): LayoutClipboard | null {
  if (!value || !userId) return null;
  try {
    const clipboard = JSON.parse(value) as LayoutClipboard;
    return clipboard.userId === userId &&
      Array.isArray(clipboard.items) &&
      clipboard.items.length > 0 &&
      clipboard.canvas.width > 0 &&
      clipboard.canvas.height > 0
      ? clipboard
      : null;
  } catch {
    return null;
  }
}

/** Copies the selected layers with the members of the selected groups. */
export function copyLayers(
  document: LayoutDocument,
  selection: ReadonlySet<string>,
  owner: { userId: string; layoutId: string },
): void {
  const copied = withDescendants(document.placements, selection);
  const clipboard: LayoutClipboard = {
    ...owner,
    canvas: { width: document.canvas.width, height: document.canvas.height },
    detailsSource: document.interaction?.record?.dataSourceId,
    items: document.placements.filter((item) => copied.has(item.id)),
  };
  if (!clipboard.items.length) return;
  memory = JSON.stringify(clipboard);
  try {
    window.localStorage.setItem(KEY, memory);
  } catch {
    // An older copy must not win over this one.
    try {
      window.localStorage.removeItem(KEY);
    } catch {
      // Storage is off, so the copy lasts until this page closes.
    }
  }
  for (const listener of listeners) listener();
}

export function useLayoutClipboard(userId?: string): LayoutClipboard | null {
  const value = useSyncExternalStore(subscribe, stored);
  return useMemo(() => parse(value, userId), [value, userId]);
}

export interface LayerReference {
  kind: "asset" | "playlist" | "layout" | "dataSource" | "font";
  id: string;
}

/**
 * Everything that a layer shows or opens. The Server refuses to save a draft
 * that names something which does not exist.
 */
export function layerReferences(item: LayoutPlacement): LayerReference[] {
  const actions = [
    item.interaction?.on.activate,
    ...Object.values(item.widgetInput?.on ?? {}),
  ];
  const references: [LayerReference["kind"], string | undefined][] = [
    ["asset", item.assetId ?? item.widgetId],
    ["playlist", item.playlistId],
    ["dataSource", item.primitive?.binding?.dataSourceId],
    ["font", item.primitive?.fontId],
    ...actions.flatMap(
      (action): [LayerReference["kind"], string | undefined][] => [
        ["layout", action?.layoutId],
        ["playlist", action?.playlistId],
      ],
    ),
  ];
  return references.flatMap(([kind, id]) => (id ? [{ kind, id }] : []));
}

const NUDGE = 20;

/** The layers as new ones for `document`, in the proportions of its canvas. */
export function pastedLayers(
  clipboard: LayoutClipboard,
  document: LayoutDocument,
  layoutId: string,
): LayoutPlacement[] {
  const { canvas } = document;
  const from = clipboard.canvas;
  const scale = Math.min(
    canvas.width / from.width,
    canvas.height / from.height,
  );
  const width = from.width * scale;
  const height = from.height * scale;
  const page: LayoutDocument = {
    ...document,
    canvas: { ...canvas, ...from },
    placements: structuredClone(clipboard.items),
  };
  rescaleLayout(page, width, height);
  const nudge = clipboard.layoutId === layoutId ? NUDGE : 0;
  const ids = new Map(page.placements.map((item) => [item.id, newUuid()]));
  const samePage =
    clipboard.detailsSource === document.interaction?.record?.dataSourceId;
  const top = Math.max(0, ...document.placements.map((item) => item.layer)) + 1;
  return page.placements
    .sort((a, b) => a.layer - b.layer)
    .map((item, index) => {
      item.id = ids.get(item.id)!;
      const group = item.groupId && ids.get(item.groupId);
      if (group) item.groupId = group;
      else delete item.groupId;
      item.layer = top + index;
      item.x += (canvas.width - width) / 2 + nudge;
      item.y += (canvas.height - height) / 2 + nudge;
      keepOnCanvas(item, canvas);
      // Only a page for the same items can show the selected one.
      if (!samePage) {
        delete item.record;
        delete item.primitive?.binding?.record;
      }
      return item;
    });
}
