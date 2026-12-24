import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import {
  anchorBox,
  boundsOf,
  coveredBox,
  keepOnCanvas,
  resizeBox,
  resizeTurnedBox,
  snapMove,
  type Box,
  type ResizeHandle,
  type SnapTargets,
} from "./placementGeometry";

export interface DragOptions {
  /** Keeps the proportions of a box that a corner resizes. */
  keepRatio: boolean;
  snap?: { targets: SnapTargets; reach: number };
}
/** Applies a drag to a copy of the starting document. Returns the dragged box. */
export type DragStep = (
  next: LayoutDocument,
  delta: { dx: number; dy: number },
  options: DragOptions,
) => Box;

const boxOf = ({ x, y, width, height }: Box): Box => ({ x, y, width, height });

/** Resizes one placement. The members of a group keep their place in it. */
export function resizeBy(
  before: LayoutDocument,
  item: LayoutPlacement,
  handle: ResizeHandle,
  moving: ReadonlySet<string>,
): DragStep {
  const from = boxOf(item);
  const initial = new Map(before.placements.map((p) => [p.id, p]));
  const { rotation } = item;
  if (rotation)
    return (next, delta, options) => {
      const target = next.placements.find((p) => p.id === item.id)!;
      Object.assign(
        target,
        resizeTurnedBox(from, rotation, handle, delta, options.keepRatio),
      );
      keepOnCanvas(target, next.canvas);
      return coveredBox(target);
    };
  return (next, delta, options) => {
    const box = resizeBox(from, handle, delta, next.canvas, options);
    const scaleX = box.width / from.width;
    const scaleY = box.height / from.height;
    for (const placement of next.placements) {
      const start = initial.get(placement.id);
      if (!start || !moving.has(placement.id)) continue;
      if (placement.id === item.id) Object.assign(placement, box);
      else {
        placement.x = box.x + (start.x - from.x) * scaleX;
        placement.y = box.y + (start.y - from.y) * scaleY;
        placement.width = start.width * scaleX;
        placement.height = start.height * scaleY;
      }
    }
    return box;
  };
}

/** Moves the selected placements and the members of the selected groups. */
export function moveBy(
  before: LayoutDocument,
  item: LayoutPlacement,
  selection: ReadonlySet<string>,
): DragStep {
  const initial = new Map(before.placements.map((p) => [p.id, p]));
  // Each moving placement follows its highest selected ancestor, even when it
  // is also selected itself.
  const rootOf = new Map<string, LayoutPlacement>();
  const members = new Map<string, LayoutPlacement[]>();
  for (const placement of before.placements) {
    let root = selection.has(placement.id) ? placement : undefined;
    let parentId = placement.groupId;
    const visited = new Set([placement.id]);
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = initial.get(parentId);
      if (!parent) break;
      if (selection.has(parent.id)) root = parent;
      parentId = parent.groupId;
    }
    if (!root) continue;
    rootOf.set(placement.id, root);
    members.set(root.id, [...(members.get(root.id) ?? []), placement]);
  }
  const roots = [...new Set(rootOf.values())];
  const limits = new Map(
    [...members].map(
      ([id, items]) => [id, boundsOf(items.map(anchorBox))] as const,
    ),
  );
  const selected = boundsOf(roots.map(coveredBox));
  const anchor = rootOf.get(item.id) ?? item;
  return (next, delta, options) => {
    // One adjustment for the whole selection keeps its items in formation.
    const { dx, dy } = options.snap
      ? snapMove(
          selected,
          delta,
          anchor,
          options.snap.targets,
          options.snap.reach,
        )
      : delta;
    // Clamp after the snap, so that a snap cannot leave the canvas.
    const along = (
      start: number,
      size: number,
      move: number,
      from: number,
      extent: number,
      canvas: number,
    ) =>
      // After a canvas shrinks, a group can span more than the axis. No shared
      // move can repair that, so each placement is clamped by itself.
      extent > canvas
        ? Math.max(0, Math.min(canvas - size, start + move))
        : start + Math.max(-from, Math.min(canvas - from - extent, move));
    for (const placement of next.placements) {
      const start = initial.get(placement.id);
      const root = rootOf.get(placement.id);
      if (!start || !root) continue;
      const limit = limits.get(root.id)!;
      const anchored = anchorBox(start);
      placement.x =
        start.x -
        anchored.x +
        along(
          anchored.x,
          anchored.width,
          dx,
          limit.x,
          limit.width,
          next.canvas.width,
        );
      placement.y =
        start.y -
        anchored.y +
        along(
          anchored.y,
          anchored.height,
          dy,
          limit.y,
          limit.height,
          next.canvas.height,
        );
    }
    const rootIds = new Set(roots.map((root) => root.id));
    return boundsOf(
      next.placements.filter((p) => rootIds.has(p.id)).map(coveredBox),
    );
  };
}
