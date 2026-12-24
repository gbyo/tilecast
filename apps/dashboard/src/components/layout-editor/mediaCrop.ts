import type { LayoutPlacement } from "../../api/types";
import { keepOnCanvas, type Box, type ResizeHandle } from "./placementGeometry";

type Crop = NonNullable<NonNullable<LayoutPlacement["playback"]>["crop"]>;

/**
 * A picture while it is cropped. Both boxes are in canvas units, as if the
 * placement was not turned. The frame is always inside the image.
 */
export interface CropView {
  frame: Box;
  image: Box;
}

export const MAX_CROP_ZOOM = 10;
/** The smallest side of a frame, in canvas units. */
const MIN_FRAME = 20;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
const round = (value: number, places: number) =>
  Math.round(value * 10 ** places) / 10 ** places;

/** The width of a picture that just covers `box`. `ratio` is width : height. */
const coverWidth = (box: Box, ratio: number) =>
  Math.max(box.width, box.height * ratio);

/** Where the whole picture lies when `crop` shows a part of it in `box`. */
export function imageBox(
  box: Box,
  crop: Crop | null | undefined,
  ratio: number,
): Box {
  const { x, y, zoom } = crop ?? { x: 0.5, y: 0.5, zoom: 1 };
  const width = coverWidth(box, ratio) * zoom;
  const height = width / ratio;
  return {
    x: box.x - x * (width - box.width),
    y: box.y - y * (height - box.height),
    width,
    height,
  };
}

/** The crop that shows `image` through `frame`. */
export function cropOf({ frame, image }: CropView): Crop {
  // A picture that just fits leaves nothing to move, so it stays centered.
  const point = (from: number, room: number) =>
    room < 0.01 ? 0.5 : round(clamp(from / room, 0, 1), 4);
  return {
    x: point(frame.x - image.x, image.width - frame.width),
    y: point(frame.y - image.y, image.height - frame.height),
    zoom: round(cropZoom({ frame, image }), 4),
  };
}

export const cropZoom = ({ frame, image }: CropView) =>
  clamp(
    image.width / coverWidth(frame, image.width / image.height),
    1,
    MAX_CROP_ZOOM,
  );

/** What the canvas shows now, as the start of a crop. */
export function startCrop(item: LayoutPlacement, ratio: number): CropView {
  const box = { x: item.x, y: item.y, width: item.width, height: item.height };
  const { fit = "contain", crop } = item.playback ?? {};
  if (fit !== "contain")
    return {
      frame: box,
      image: imageBox(box, fit === "cover" ? crop : null, ratio),
    };
  // A picture that fits leaves space beside it, which is not part of a crop.
  const width = Math.min(box.width, box.height * ratio);
  const height = width / ratio;
  const image = {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
  return { frame: image, image };
}

/** Moves the picture behind the frame, which it always fills. */
export function moveImage(
  { frame, image }: CropView,
  dx: number,
  dy: number,
): CropView {
  return {
    frame,
    image: {
      ...image,
      x: clamp(image.x + dx, frame.x + frame.width - image.width, frame.x),
      y: clamp(image.y + dy, frame.y + frame.height - image.height, frame.y),
    },
  };
}

/** Zooms the picture around the point of it in the center of the frame. */
export function zoomImage(view: CropView, zoom: number): CropView {
  const { frame, image } = view;
  const ratio = image.width / image.height;
  const width = coverWidth(frame, ratio) * clamp(zoom, 1, MAX_CROP_ZOOM);
  const scale = width / image.width;
  const x = frame.x + frame.width / 2;
  const y = frame.y + frame.height / 2;
  return moveImage(
    {
      frame,
      image: {
        x: x - (x - image.x) * scale,
        y: y - (y - image.y) * scale,
        width,
        height: width / ratio,
      },
    },
    0,
    0,
  );
}

/**
 * Moves a side or a corner of the frame. The picture stays in place, and the
 * frame stays in the picture and in `limits`.
 */
export function resizeFrame(
  view: CropView,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  limits?: Box,
): CropView {
  const { frame, image } = view;
  const side = (
    start: number,
    size: number,
    imageStart: number,
    imageSize: number,
    limitStart: number,
    limitEnd: number,
    delta: number,
    moves: "start" | "end" | undefined,
  ): [number, number] => {
    const end = start + size;
    const smallest = Math.min(MIN_FRAME, size);
    if (moves === "start") {
      const next = clamp(
        start + delta,
        Math.min(start, Math.max(imageStart, limitStart)),
        end - smallest,
      );
      return [next, end - next];
    }
    if (moves === "end") {
      const next = clamp(
        end + delta,
        start + smallest,
        Math.max(end, Math.min(imageStart + imageSize, limitEnd)),
      );
      return [start, next - start];
    }
    return [start, size];
  };
  const [x, width] = side(
    frame.x,
    frame.width,
    image.x,
    image.width,
    limits ? limits.x : -Infinity,
    limits ? limits.x + limits.width : Infinity,
    dx,
    handle.includes("w") ? "start" : handle.includes("e") ? "end" : undefined,
  );
  const [y, height] = side(
    frame.y,
    frame.height,
    image.y,
    image.height,
    limits ? limits.y : -Infinity,
    limits ? limits.y + limits.height : Infinity,
    dy,
    handle.includes("n") ? "start" : handle.includes("s") ? "end" : undefined,
  );
  const next = { x, y, width, height };
  // A smaller frame would zoom in further than a Layout can store.
  if (
    image.width / coverWidth(next, image.width / image.height) >
    MAX_CROP_ZOOM
  )
    return view;
  return { frame: next, image };
}

/** Scales the picture from one of its corners. The opposite corner stays. */
export function resizeImage(
  { frame, image }: CropView,
  corner: "nw" | "ne" | "sw" | "se",
  dx: number,
  dy: number,
): CropView {
  const ratio = image.width / image.height;
  const west = corner.includes("w");
  const north = corner.includes("n");
  const right = image.x + image.width;
  const bottom = image.y + image.height;
  const wanted = Math.max(
    image.width + (west ? -dx : dx),
    (image.height + (north ? -dy : dy)) * ratio,
  );
  const needed = Math.max(
    west ? right - frame.x : frame.x + frame.width - image.x,
    (north ? bottom - frame.y : frame.y + frame.height - image.y) * ratio,
  );
  const width = clamp(
    wanted,
    needed,
    Math.max(needed, coverWidth(frame, ratio) * MAX_CROP_ZOOM),
  );
  const height = width / ratio;
  return {
    frame,
    image: {
      x: west ? right - width : image.x,
      y: north ? bottom - height : image.y,
      width,
      height,
    },
  };
}

/** Stores a crop. The frame becomes the box of the placement. */
export function applyCrop(
  item: LayoutPlacement,
  view: CropView,
  canvas: { width: number; height: number },
): void {
  const { frame } = view;
  // The view turns around the center that the placement had. The placement
  // turns around its own, so the new center turns with the old one.
  const angle = ((item.rotation ?? 0) * Math.PI) / 180;
  const before = { x: item.x + item.width / 2, y: item.y + item.height / 2 };
  const dx = frame.x + frame.width / 2 - before.x;
  const dy = frame.y + frame.height / 2 - before.y;
  item.width = round(frame.width, 2);
  item.height = round(frame.height, 2);
  item.x = round(
    before.x + dx * Math.cos(angle) - dy * Math.sin(angle) - frame.width / 2,
    2,
  );
  item.y = round(
    before.y + dx * Math.sin(angle) + dy * Math.cos(angle) - frame.height / 2,
    2,
  );
  keepOnCanvas(item, canvas);
  const crop = cropOf(view);
  item.playback = { ...item.playback, fit: "cover" };
  if (crop.x === 0.5 && crop.y === 0.5 && crop.zoom === 1)
    delete item.playback.crop;
  else item.playback.crop = crop;
}

export const sameCrop = (a: CropView, b: CropView) =>
  (["frame", "image"] as const).every((part) =>
    (["x", "y", "width", "height"] as const).every(
      (key) => Math.abs(a[part][key] - b[part][key]) < 0.01,
    ),
  );
