import { rotatedBounds } from "@tilecast/player-runtime/layout-effects";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type Axis = "x" | "y";
export type ResizeHandle = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

/** A line to snap to. `from` and `to` bound the box that it belongs to. */
interface SnapLine {
  axis: Axis;
  at: number;
  from: number;
  to: number;
}
/** The space between two boxes, drawn at `at` on the other axis. */
export interface GapGuide {
  axis: Axis;
  from: number;
  to: number;
  at: number;
}
export interface SnapGuides {
  lines: SnapLine[];
  gaps: GapGuide[];
}
export interface SnapTargets {
  lines: SnapLine[];
  /** The boxes that equal spacing compares. */
  boxes: Box[];
}

export const NO_GUIDES: SnapGuides = { lines: [], gaps: [] };
const GRID = 10;
/** Snapped values are exact apart from floating point and rounding. */
const MATCH = 0.05;

const start = (box: Box, axis: Axis) => box[axis];
const size = (box: Box, axis: Axis) => (axis === "x" ? box.width : box.height);
const end = (box: Box, axis: Axis) => start(box, axis) + size(box, axis);
const middle = (box: Box, axis: Axis) => start(box, axis) + size(box, axis) / 2;
const other = (axis: Axis): Axis => (axis === "x" ? "y" : "x");
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function boundsOf(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

/** The area that a placement covers. A turned box covers more than its own. */
export const coveredBox = (item: LayoutPlacement): Box =>
  rotatedBounds(item, item.rotation);

/**
 * The part of a placement that has to stay on the canvas. That is the center of
 * a turned one: its stored box can lie outside when the turned box does not.
 */
export const anchorBox = (item: LayoutPlacement): Box =>
  item.rotation
    ? {
        x: item.x + item.width / 2,
        y: item.y + item.height / 2,
        width: 0,
        height: 0,
      }
    : { x: item.x, y: item.y, width: item.width, height: item.height };

/** Brings a placement back to where the Server accepts it. */
export function keepOnCanvas(
  item: LayoutPlacement,
  canvas: { width: number; height: number },
): void {
  const longest = Math.max(canvas.width, canvas.height);
  item.width = Math.min(item.width, item.rotation ? longest : canvas.width);
  item.height = Math.min(item.height, item.rotation ? longest : canvas.height);
  const box = anchorBox(item);
  item.x += clamp(box.x, 0, canvas.width - box.width) - box.x;
  item.y += clamp(box.y, 0, canvas.height - box.height) - box.y;
}

/** A group turns with its members, and a host can draw web content upright. */
export const canRotate = (item: LayoutPlacement) =>
  item.type === "asset" ||
  (item.type === "primitive" && item.primitive?.kind !== "group");

function linesOf(box: Box): SnapLine[] {
  return (["x", "y"] as const).flatMap((axis) =>
    [start(box, axis), middle(box, axis), end(box, axis)].map((at) => ({
      axis,
      at,
      from: start(box, other(axis)),
      to: end(box, other(axis)),
    })),
  );
}

/** What the `moving` placements can snap to: the canvas and everything else. */
export function snapTargets(
  document: LayoutDocument,
  moving: ReadonlySet<string>,
  safeArea: boolean,
): SnapTargets {
  const { canvas, placements } = document;
  const page: Box = { x: 0, y: 0, width: canvas.width, height: canvas.height };
  const inset = canvas.safeAreaPercent / 100;
  const lines = linesOf(page);
  if (safeArea && inset > 0)
    lines.push(
      ...linesOf({
        x: canvas.width * inset,
        y: canvas.height * inset,
        width: canvas.width * (1 - 2 * inset),
        height: canvas.height * (1 - 2 * inset),
      }),
    );
  const rest = placements.filter(
    (item) => item.visible && !moving.has(item.id),
  );
  // Spacing compares siblings, so a group and its members do not mix.
  const parents = new Set(
    placements
      .filter(
        (item) =>
          moving.has(item.id) && !(item.groupId && moving.has(item.groupId)),
      )
      .map((item) => item.groupId),
  );
  const parent = parents.size === 1 ? [...parents][0] : undefined;
  return {
    lines: [...lines, ...rest.flatMap((item) => linesOf(coveredBox(item)))],
    boxes: rest.filter((item) => item.groupId === parent).map(coveredBox),
  };
}

interface GapMatch {
  at: number;
  gaps: GapGuide[];
}

/** The places where `box` gets the same space on both sides, or as its neighbors. */
function evenSpacing(box: Box, boxes: Box[], axis: Axis): GapMatch[] {
  const cross = other(axis);
  const row = boxes
    .filter(
      (item) =>
        start(item, cross) < end(box, cross) &&
        end(item, cross) > start(box, cross),
    )
    .sort((a, b) => start(a, axis) - start(b, axis));
  const matches: GapMatch[] = [];
  const at = middle(box, cross);
  const gap = (from: number, to: number): GapGuide => ({ axis, from, to, at });
  row.forEach((before, index) => {
    const after = row[index + 1];
    if (!after) return;
    const from = end(before, axis);
    const to = start(after, axis);
    const space = to - from;
    if (space <= 0) return;
    const length = size(box, axis);
    if (space > length) {
      const each = (space - length) / 2;
      matches.push({
        at: from + each,
        gaps: [gap(from, from + each), gap(to - each, to)],
      });
    }
    matches.push(
      {
        at: end(after, axis) + space,
        gaps: [gap(from, to), gap(end(after, axis), end(after, axis) + space)],
      },
      {
        at: start(before, axis) - space - length,
        gaps: [
          gap(start(before, axis) - space, start(before, axis)),
          gap(from, to),
        ],
      },
    );
  });
  return matches;
}

/** The smallest move, within `reach`, that brings a position to a target. */
function nearest(
  positions: number[],
  targets: number[],
  reach: number,
): number | undefined {
  let best: number | undefined;
  for (const position of positions)
    for (const target of targets) {
      const delta = target - position;
      if (
        Math.abs(delta) <= reach &&
        (best === undefined || Math.abs(delta) < Math.abs(best))
      )
        best = delta;
    }
  return best;
}

/**
 * Adjusts a move. An edge or center near a target goes to it, and so does a box
 * near equal spacing. Otherwise `anchor` goes to the grid.
 */
export function snapMove(
  box: Box,
  delta: { dx: number; dy: number },
  anchor: { x: number; y: number },
  targets: SnapTargets,
  reach: number,
): { dx: number; dy: number } {
  const moved = { ...box, x: box.x + delta.dx, y: box.y + delta.dy };
  const along = (axis: Axis, raw: number) => {
    const line = nearest(
      [start(moved, axis), middle(moved, axis), end(moved, axis)],
      targets.lines.filter((item) => item.axis === axis).map((item) => item.at),
      reach,
    );
    const spacing = nearest(
      [start(moved, axis)],
      evenSpacing(moved, targets.boxes, axis).map((match) => match.at),
      reach,
    );
    const best =
      line === undefined ||
      (spacing !== undefined && Math.abs(spacing) < Math.abs(line))
        ? spacing
        : line;
    if (best !== undefined) return raw + best;
    return Math.round((anchor[axis] + raw) / GRID) * GRID - anchor[axis];
  };
  return { dx: along("x", delta.dx), dy: along("y", delta.dy) };
}

/**
 * The box after its handle moves by `dx` and `dy`. The opposite side stays in
 * place, and the box stays in the canvas. `keepRatio` applies to a corner.
 */
export function resizeBox(
  box: Box,
  handle: ResizeHandle,
  delta: { dx: number; dy: number },
  canvas: { width: number; height: number },
  options: {
    keepRatio?: boolean;
    snap?: { targets: SnapTargets; reach: number };
  } = {},
): Box {
  // A box that is already smaller, such as a thin line, keeps its size.
  const minWidth = Math.min(20, box.width);
  const minHeight = Math.min(20, box.height);
  const west = handle.includes("w");
  const east = handle.includes("e");
  const north = handle.includes("n");
  const south = handle.includes("s");
  const snapEdge = (axis: Axis, value: number) => {
    if (!options.snap) return value;
    const { targets, reach } = options.snap;
    const line = nearest(
      [value],
      targets.lines.filter((item) => item.axis === axis).map((item) => item.at),
      reach,
    );
    return line === undefined ? Math.round(value / GRID) * GRID : value + line;
  };
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  let width = box.width;
  let height = box.height;
  if (east)
    width =
      clamp(
        snapEdge("x", right + delta.dx),
        box.x + minWidth,
        Math.max(right, canvas.width),
      ) - box.x;
  if (west)
    width =
      right -
      clamp(snapEdge("x", box.x + delta.dx), 0, Math.max(0, right - minWidth));
  if (south)
    height =
      clamp(
        snapEdge("y", bottom + delta.dy),
        box.y + minHeight,
        Math.max(bottom, canvas.height),
      ) - box.y;
  if (north)
    height =
      bottom -
      clamp(
        snapEdge("y", box.y + delta.dy),
        0,
        Math.max(0, bottom - minHeight),
      );
  if (options.keepRatio && handle.length === 2) {
    const scaleX = width / box.width;
    const scaleY = height / box.height;
    // The side that moved the most leads.
    const wanted =
      Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY;
    const scale = Math.min(
      Math.max(wanted, minWidth / box.width, minHeight / box.height),
      (west ? right : canvas.width - box.x) / box.width,
      (north ? bottom : canvas.height - box.y) / box.height,
    );
    width = box.width * scale;
    height = box.height * scale;
  }
  return {
    x: west ? right - width : box.x,
    y: north ? bottom - height : box.y,
    width,
    height,
  };
}

/**
 * Resizes a turned box from one of its own handles. The opposite side stays
 * where it is on the canvas. The sides are not upright, so nothing snaps.
 */
export function resizeTurnedBox(
  box: Box,
  degrees: number,
  handle: ResizeHandle,
  delta: { dx: number; dy: number },
  keepRatio: boolean,
): Box {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // The canvas does not limit the box before it turns.
  const far = 1e6;
  const before = { ...box, x: far, y: far };
  const after = resizeBox(
    before,
    handle,
    {
      dx: delta.dx * cos + delta.dy * sin,
      dy: delta.dy * cos - delta.dx * sin,
    },
    { width: 3 * far, height: 3 * far },
    { keepRatio },
  );
  const moveX = middle(after, "x") - middle(before, "x");
  const moveY = middle(after, "y") - middle(before, "y");
  return {
    x: middle(box, "x") + moveX * cos - moveY * sin - after.width / 2,
    y: middle(box, "y") + moveX * sin + moveY * cos - after.height / 2,
    width: after.width,
    height: after.height,
  };
}

const UPRIGHT = 45;
/** How close, in degrees, a free turn comes to an upright angle to take it. */
const UPRIGHT_REACH = 4;

/** The angle for a pointer around `center`. `steps` turns by 15 degrees. */
export function rotationAt(
  center: { x: number; y: number },
  point: { x: number; y: number },
  options: { snap: boolean; steps: boolean },
): number {
  // The handle is above the box, so upward is no rotation.
  const raw =
    (Math.atan2(point.x - center.x, center.y - point.y) * 180) / Math.PI;
  const upright = Math.round(raw / UPRIGHT) * UPRIGHT;
  const angle = options.steps
    ? Math.round(raw / 15) * 15
    : options.snap && Math.abs(raw - upright) <= UPRIGHT_REACH
      ? upright
      : Math.round(raw);
  // Never negative zero, and one name for upside down.
  return angle === -180 ? 180 : angle + 0;
}

/** The guides that explain where `box` is. A resize shows its moved edges. */
export function guidesFor(
  box: Box,
  targets: SnapTargets,
  handle?: ResizeHandle,
): SnapGuides {
  const edges = (axis: Axis): number[] => {
    if (!handle) return [start(box, axis), middle(box, axis), end(box, axis)];
    const [first, last] = axis === "x" ? ["w", "e"] : ["n", "s"];
    return [
      ...(handle.includes(first) ? [start(box, axis)] : []),
      ...(handle.includes(last) ? [end(box, axis)] : []),
    ];
  };
  const lines = new Map<string, SnapLine>();
  for (const line of targets.lines) {
    if (!edges(line.axis).some((at) => Math.abs(at - line.at) <= MATCH))
      continue;
    const cross = other(line.axis);
    const key = `${line.axis}:${Math.round(line.at)}`;
    const found = lines.get(key);
    lines.set(key, {
      axis: line.axis,
      at: line.at,
      from: Math.min(found?.from ?? line.from, line.from, start(box, cross)),
      to: Math.max(found?.to ?? line.to, line.to, end(box, cross)),
    });
  }
  const gaps = handle
    ? []
    : (["x", "y"] as const).flatMap(
        (axis) =>
          evenSpacing(box, targets.boxes, axis).find(
            (match) => Math.abs(match.at - start(box, axis)) <= MATCH,
          )?.gaps ?? [],
      );
  return { lines: [...lines.values()], gaps };
}

/** The placement and every placement inside its group, at any depth. */
export function withDescendants(
  placements: LayoutPlacement[],
  ids: Iterable<string>,
): Set<string> {
  const found = new Set(ids);
  let before: number;
  do {
    before = found.size;
    for (const item of placements)
      if (item.groupId && found.has(item.groupId)) found.add(item.id);
  } while (found.size > before);
  return found;
}

/**
 * The placements that a selection area touches. A placement that lies behind the
 * whole area, such as a background, counts only when the area surrounds it. A
 * group stands for its members.
 */
export function placementsInArea(
  placements: LayoutPlacement[],
  area: Box,
  canvas: { width: number; height: number },
): string[] {
  const covers = (outer: Box, inner: Box) =>
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height;
  // A drag can start beside the canvas, where no placement can lie behind it.
  const x = Math.max(0, area.x);
  const y = Math.max(0, area.y);
  const onCanvas: Box = {
    x,
    y,
    width: Math.min(canvas.width, area.x + area.width) - x,
    height: Math.min(canvas.height, area.y + area.height) - y,
  };
  const hits = placements.filter((item) => {
    if (!item.visible || item.locked) return false;
    const box = coveredBox(item);
    return (
      box.x < area.x + area.width &&
      box.x + box.width > area.x &&
      box.y < area.y + area.height &&
      box.y + box.height > area.y &&
      (covers(area, box) || !covers(box, onCanvas))
    );
  });
  const ids = new Set(hits.map((item) => item.id));
  return hits
    .filter((item) => !(item.groupId && ids.has(item.groupId)))
    .map((item) => item.id);
}

/**
 * Puts placements just above or below another one. The layers become a dense
 * sequence, as they do for the Arrange commands.
 */
export function moveLayers(
  placements: LayoutPlacement[],
  moving: ReadonlySet<string>,
  targetId: string,
  side: "above" | "below",
): void {
  if (moving.has(targetId)) return;
  const ordered = [...placements].sort((a, b) => a.layer - b.layer);
  const rest = ordered.filter((item) => !moving.has(item.id));
  const target = rest.findIndex((item) => item.id === targetId);
  if (target < 0) return;
  rest.splice(
    side === "above" ? target + 1 : target,
    0,
    ...ordered.filter((item) => moving.has(item.id)),
  );
  rest.forEach((item, index) => {
    item.layer = index;
  });
}
