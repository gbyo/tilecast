import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Asset, LayoutDocument, LayoutPlacement } from "../../api/types";
import { stillUrl } from "./LayoutPlacementView";
import { applyCrop, sameCrop, startCrop, type CropView } from "./mediaCrop";

export interface CropSession {
  id: string;
  /** The placement when the crop began. The view turns with it. */
  item: LayoutPlacement;
  src: string;
  start: CropView;
  view: CropView;
}

export const canCrop = (item: LayoutPlacement) =>
  item.type === "asset" && !item.locked && item.visible;

/** The picture that the canvas already shows gives the exact shape. */
function shapeOf(item: LayoutPlacement, asset?: Asset): number | undefined {
  const drawn = window.document.querySelector<HTMLImageElement>(
    `[data-layout-placement="${item.id}"] img`,
  );
  const width = drawn?.naturalWidth || asset?.width;
  const height = drawn?.naturalHeight || asset?.height;
  return width && height ? width / height : undefined;
}

/** Crops one picture on the canvas and stores the result as one change. */
export function useMediaCrop(
  documentRef: RefObject<LayoutDocument | undefined>,
  update: (change: (draft: LayoutDocument) => void) => void,
) {
  const [session, setSession] = useState<CropSession | null>(null);
  const sessionRef = useRef(session);
  const store = useCallback((next: CropSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);
  const begin = useCallback(
    (item: LayoutPlacement, asset?: Asset) => {
      const src = asset?.thumbnailUrl && stillUrl(asset);
      const ratio = shapeOf(item, asset);
      if (!canCrop(item) || !src || !ratio) return false;
      const start = startCrop(item, ratio);
      store({
        id: item.id,
        item,
        src,
        start,
        view: start,
      });
      return true;
    },
    [store],
  );
  const change = useCallback(
    (next: (view: CropView) => CropView) => {
      const current = sessionRef.current;
      if (current) store({ ...current, view: next(current.view) });
    },
    [store],
  );
  const cancel = useCallback(() => store(null), [store]);
  const finish = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return;
    store(null);
    if (
      sameCrop(current.start, current.view) ||
      !documentRef.current?.placements.some((item) => item.id === current.id)
    )
      return;
    update((draft) => {
      const target = draft.placements.find((item) => item.id === current.id);
      if (target) applyCrop(target, current.view, draft.canvas);
    });
  }, [documentRef, store, update]);
  const active = session !== null;
  useEffect(() => {
    if (!active) return;
    // A press anywhere else keeps the crop, before it does anything itself.
    const onPress = (event: Event) => {
      const inside = (event.target as Element | null)?.closest?.(
        "[data-canvas-crop]",
      );
      // Panning the canvas is not a way out.
      const pans = event instanceof MouseEvent && event.button === 1;
      if (!inside && !pans) finish();
    };
    window.addEventListener("pointerdown", onPress, true);
    return () => window.removeEventListener("pointerdown", onPress, true);
  }, [active, finish]);
  return { session, sessionRef, begin, change, cancel, finish };
}
