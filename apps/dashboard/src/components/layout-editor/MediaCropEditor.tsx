import {
  useEffect,
  useEffectEvent,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type { LayoutDocument } from "../../api/types";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { Slider } from "../ui/slider";
import type { Box } from "./placementGeometry";
import { canvasLength } from "./layoutPrimitiveStyle";
import {
  cropZoom,
  imageBox,
  MAX_CROP_ZOOM,
  moveImage,
  resizeFrame,
  resizeImage,
  zoomImage,
  type CropView,
} from "./mediaCrop";
import type { CropSession } from "./useMediaCrop";

const HANDLES = ["n", "e", "s", "w", "nw", "ne", "sw", "se"] as const;
const CORNERS = ["nw", "ne", "sw", "se"] as const;

type Change = (next: (view: CropView) => CropView) => void;

const place = (box: Box, origin: Box) => ({
  left: box.x - origin.x,
  top: box.y - origin.y,
  width: box.width,
  height: box.height,
});

/**
 * Crops a picture where it sits on the canvas. The whole picture shows, dimmed
 * outside the frame. The picture moves behind the frame, and the sides of the
 * frame cut it off.
 */
export function MediaCropEditor({
  session,
  canvas,
  scale,
  onChange,
  onDone,
  onCancel,
}: {
  session: CropSession;
  canvas: LayoutDocument["canvas"];
  /** Screen pixels for each canvas unit. */
  scale: number;
  onChange: Change;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("layouts");
  const { item, view, src } = session;
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  const zoomBy = (factor: number) =>
    onChange((current) => zoomImage(current, cropZoom(current) * factor));
  const pinch = useEffectEvent(zoomBy);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    // React listens passively, and the canvas zooms with the same gesture.
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      pinch(Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.16 : 0.01)));
    };
    let last = 1;
    const onGesture = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      const { scale: next } = event as Event & { scale: number };
      if (event.type === "gesturechange") pinch(next / last);
      last = event.type === "gesturestart" ? 1 : next;
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("gesturestart", onGesture);
    element.addEventListener("gesturechange", onGesture);
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("gesturestart", onGesture);
      element.removeEventListener("gesturechange", onGesture);
    };
  }, []);

  const angle = ((item.rotation ?? 0) * Math.PI) / 180;
  /** Follows the pointer in the directions of the turned picture. */
  const drag = (
    event: ReactPointerEvent,
    move: (from: CropView, dx: number, dy: number) => CropView,
  ) => {
    // A right-click or a pan with the middle button is not a drag.
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    root.current?.focus({ preventScroll: true });
    const from = view;
    const { clientX, clientY, pointerId } = event;
    const onMove = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      const x = (pointer.clientX - clientX) / scale;
      const y = (pointer.clientY - clientY) / scale;
      onChange(() =>
        move(
          from,
          x * Math.cos(angle) + y * Math.sin(angle),
          y * Math.cos(angle) - x * Math.sin(angle),
        ),
      );
    };
    const stop = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };
  // Only an upright frame has sides that can leave the canvas.
  const limits = item.rotation
    ? undefined
    : { x: 0, y: 0, width: canvas.width, height: canvas.height };
  const { frame, image } = view;
  const radius = item.playback?.cornerRadius;
  return (
    <div
      ref={root}
      data-canvas-crop
      role="group"
      tabIndex={0}
      aria-label={t("crop.label", { name: item.name })}
      aria-describedby="layout-crop-help"
      className="pointer-events-auto absolute z-10 cursor-move touch-none outline-none"
      style={{
        left: item.x,
        top: item.y,
        width: item.width,
        height: item.height,
        transform: item.rotation ? `rotate(${item.rotation}deg)` : undefined,
      }}
      onDoubleClick={onDone}
      onKeyDown={(event) => {
        const command = event.ctrlKey || event.metaKey;
        // The save shortcut also takes the crop that is being made.
        if (command && event.key.toLowerCase() === "s") {
          onDone();
          return;
        }
        // No other shortcut of the editor applies to a crop.
        event.stopPropagation();
        const step = event.shiftKey ? 10 : 1;
        const moves: Record<string, [number, number]> = {
          ArrowLeft: [-step, 0],
          ArrowRight: [step, 0],
          ArrowUp: [0, -step],
          ArrowDown: [0, step],
        };
        const move = moves[event.key];
        if (move) onChange((current) => moveImage(current, ...move));
        else if (event.key === "+" || event.key === "=") zoomBy(1.1);
        else if (event.key === "-") zoomBy(1 / 1.1);
        else if (event.key === "Enter") onDone();
        else if (event.key === "Escape") onCancel();
        else return;
        event.preventDefault();
      }}
    >
      <span id="layout-crop-help" className="sr-only">
        {t("crop.help")}
      </span>
      <img
        src={src}
        alt=""
        draggable={false}
        className="absolute max-w-none brightness-50 select-none"
        style={place(image, item)}
        onPointerDown={(event) => drag(event, moveImage)}
      />
      <div
        className="absolute overflow-hidden"
        style={{
          ...place(frame, item),
          borderRadius: radius ? canvasLength(radius) : undefined,
        }}
        onPointerDown={(event) => drag(event, moveImage)}
      >
        <img
          src={src}
          alt=""
          draggable={false}
          className="pointer-events-none absolute max-w-none select-none"
          style={place(image, frame)}
        />
        <span aria-hidden="true" className="layout-crop-thirds" />
      </div>
      <div className="layout-selection-outline" style={place(image, item)}>
        {CORNERS.map((corner) => (
          // Pointer targets only: the zoom control serves the keyboard.
          <span
            key={corner}
            aria-hidden="true"
            className="layout-resize-handle"
            data-handle={corner}
            onPointerDown={(event) =>
              drag(event, (from, dx, dy) => resizeImage(from, corner, dx, dy))
            }
          />
        ))}
      </div>
      <div className="layout-crop-frame" style={place(frame, item)}>
        {HANDLES.map((handle) => (
          <span
            key={handle}
            aria-hidden="true"
            className="layout-crop-handle"
            data-handle={handle}
            onPointerDown={(event) =>
              drag(event, (from, dx, dy) =>
                resizeFrame(from, handle, dx, dy, limits),
              )
            }
          />
        ))}
      </div>
    </div>
  );
}

/** Zoom, start over, and the two ways out of a crop. */
export function MediaCropToolbar({
  session,
  className,
  onChange,
  onDone,
  onCancel,
}: {
  session: CropSession;
  className?: string;
  onChange: Change;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const { view, item } = session;
  const box: Box = {
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
  };
  const ratio = view.image.width / view.image.height;
  return (
    <div
      data-canvas-crop
      role="toolbar"
      aria-label={t("crop.toolbar")}
      className={cn(
        "flex items-center gap-2 rounded-lg border border-border bg-background p-1.5 shadow-md",
        className,
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onCancel();
      }}
    >
      <div className="mx-2 w-28 shrink-0 sm:w-36">
        <Slider
          aria-label={t("crop.zoom")}
          min={1}
          max={MAX_CROP_ZOOM}
          step={0.01}
          value={[cropZoom(view)]}
          onValueChange={(next) => {
            const zoom = typeof next === "number" ? next : next[0];
            onChange((current) => zoomImage(current, zoom ?? 1));
          }}
        />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() =>
          onChange(() => ({ frame: box, image: imageBox(box, null, ratio) }))
        }
      >
        {t("crop.reset")}
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
        {t("common:actions.cancel")}
      </Button>
      <Button type="button" size="sm" onClick={onDone}>
        {t("crop.done")}
      </Button>
    </div>
  );
}
