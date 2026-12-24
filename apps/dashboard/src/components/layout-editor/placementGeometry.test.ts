import { describe, expect, it } from "vitest";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import {
  coveredBox,
  guidesFor,
  keepOnCanvas,
  moveLayers,
  placementsInArea,
  resizeBox,
  resizeTurnedBox,
  rotationAt,
  snapMove,
  snapTargets,
  type Box,
} from "./placementGeometry";

const canvas = { width: 1920, height: 1080 };
const item = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<LayoutPlacement> = {},
): LayoutPlacement => ({
  id,
  type: "primitive",
  name: id,
  x,
  y,
  width,
  height,
  layer: 0,
  opacity: 1,
  visible: true,
  locked: false,
  primitive: { kind: "rectangle" },
  ...extra,
});
const layout = (placements: LayoutPlacement[]): LayoutDocument => ({
  schemaVersion: 2,
  canvas: {
    ...canvas,
    orientation: "landscape",
    backgroundColor: "#000000",
    safeAreaPercent: 5,
  },
  placements,
});
const move = (
  placements: LayoutPlacement[],
  dx: number,
  dy: number,
  safeArea = false,
) => {
  const box = placements.at(-1)!;
  const targets = snapTargets(layout(placements), new Set([box.id]), safeArea);
  const delta = snapMove(box, { dx, dy }, box, targets, 6);
  const moved: Box = { ...box, x: box.x + delta.dx, y: box.y + delta.dy };
  return { moved, guides: guidesFor(moved, targets) };
};

describe("snapping a move", () => {
  it("prefers a nearby edge over the grid", () => {
    const { moved, guides } = move(
      [item("a", 103, 100, 200, 100), item("b", 600, 500, 150, 100)],
      -494,
      0,
    );
    expect(moved.x).toBe(103);
    expect(guides.lines).toContainEqual({
      axis: "x",
      at: 103,
      from: 100,
      to: 600,
    });
  });

  it("snaps to the center of the canvas and to a visible safe area", () => {
    const only = [item("a", 0, 0, 200, 100)];
    expect(move(only, 857, 487).moved).toMatchObject({ x: 860, y: 490 });
    expect(move(only, 93, 51, true).moved).toMatchObject({ x: 96, y: 54 });
    expect(move(only, 93, 51).moved).toMatchObject({ x: 90, y: 50 });
  });

  it("matches the space between two neighbors, and between a box and both", () => {
    const row = [item("a", 100, 100, 200, 100), item("b", 333, 100, 200, 100)];
    const after = move([...row, item("c", 700, 107, 150, 90)], -131, 0);
    expect(after.moved.x).toBe(566);
    expect(after.guides.gaps.map((gap) => gap.to - gap.from)).toEqual([33, 33]);
    const between = move(
      [
        item("a", 100, 100, 200, 100),
        item("b", 713, 100, 200, 100),
        item("c", 1200, 107, 150, 90),
      ],
      -770,
      0,
    );
    expect(between.moved.x).toBe(431.5);
  });
});

describe("resizing", () => {
  const box = { x: 400, y: 300, width: 400, height: 200 };
  it("keeps the opposite side in place", () => {
    expect(resizeBox(box, "nw", { dx: -50, dy: 20 }, canvas)).toEqual({
      x: 350,
      y: 320,
      width: 450,
      height: 180,
    });
    expect(resizeBox(box, "e", { dx: 50, dy: 90 }, canvas)).toEqual({
      ...box,
      width: 450,
    });
  });

  it("stops at the canvas and at the smallest size", () => {
    expect(resizeBox(box, "se", { dx: 5000, dy: 5000 }, canvas)).toEqual({
      x: 400,
      y: 300,
      width: 1520,
      height: 780,
    });
    expect(resizeBox(box, "w", { dx: 5000, dy: 0 }, canvas)).toMatchObject({
      x: 780,
      width: 20,
    });
    // A thin line does not grow to the smallest size of a box.
    expect(
      resizeBox({ ...box, height: 6 }, "e", { dx: 10, dy: 0 }, canvas).height,
    ).toBe(6);
  });

  it("keeps the proportions inside the canvas", () => {
    const wide = resizeBox(box, "se", { dx: 5000, dy: 0 }, canvas, {
      keepRatio: true,
    });
    expect(wide.width / wide.height).toBeCloseTo(2);
    expect(wide.x + wide.width).toBeLessThanOrEqual(canvas.width);
    expect(wide.y + wide.height).toBeLessThanOrEqual(canvas.height);
    expect(
      resizeBox(box, "nw", { dx: 100, dy: 0 }, canvas, { keepRatio: true }),
    ).toEqual({ x: 500, y: 350, width: 300, height: 150 });
  });
});

it("selects a group for its members, and leaves out a background", () => {
  const placements = [
    item("background", 0, 0, 1920, 1080),
    item("group", 100, 100, 400, 300),
    item("member", 150, 150, 100, 100, { groupId: "group" }),
    item("locked", 200, 200, 100, 100, { locked: true }),
    item("hidden", 200, 200, 100, 100, { visible: false }),
    item("away", 1500, 900, 100, 100),
  ];
  const select = (x: number, y: number, width: number, height: number) =>
    placementsInArea(placements, { x, y, width, height }, canvas);
  expect(select(50, 50, 300, 300)).toEqual(["group"]);
  // A drag that starts beside the canvas still leaves the background out.
  expect(select(-40, -40, 400, 400)).toEqual(["group"]);
  expect(select(-40, -40, 2000, 1200)).toEqual(["background", "group", "away"]);
});

it("moves layers above or below another one and renumbers them", () => {
  const placements = ["a", "b", "c", "d"].map((id, layer) =>
    item(id, 0, 0, 10, 10, { layer }),
  );
  const order = () =>
    [...placements].sort((x, y) => x.layer - y.layer).map((p) => p.id);
  moveLayers(placements, new Set(["a", "b"]), "c", "above");
  expect(order()).toEqual(["c", "a", "b", "d"]);
  moveLayers(placements, new Set(["d"]), "c", "below");
  expect(order()).toEqual(["d", "c", "a", "b"]);
  moveLayers(placements, new Set(["d"]), "d", "above");
  expect(order()).toEqual(["d", "c", "a", "b"]);
});

describe("turned placements", () => {
  it("covers the area of the turned box", () => {
    const box = coveredBox(item("a", 100, 100, 400, 100, { rotation: 90 }));
    expect(box.x).toBeCloseTo(250);
    expect(box.y).toBeCloseTo(-50);
    expect(box.width).toBeCloseTo(100);
    expect(box.height).toBeCloseTo(400);
  });

  it("lets text run up the edge of the canvas, with its center inside", () => {
    const side = item("side", -350, 400, 800, 100, { rotation: 90 });
    keepOnCanvas(side, canvas);
    expect(side.x).toBe(-350);
    side.x = -600;
    keepOnCanvas(side, canvas);
    expect(side.x).toBe(-400);
    delete side.rotation;
    keepOnCanvas(side, canvas);
    expect(side.x).toBe(0);
  });

  it("keeps the opposite side in place when it resizes", () => {
    const box = { x: 100, y: 100, width: 400, height: 100 };
    // The right side of a box that turned by 90 degrees points down.
    const next = resizeTurnedBox(box, 90, "e", { dx: 0, dy: 60 }, false);
    expect(next.width).toBeCloseTo(460);
    expect(next.height).toBeCloseTo(100);
    const before = coveredBox(item("a", 100, 100, 400, 100, { rotation: 90 }));
    const after = coveredBox(
      item("a", next.x, next.y, next.width, next.height, { rotation: 90 }),
    );
    expect(after.y).toBeCloseTo(before.y);
    expect(after.x).toBeCloseTo(before.x);
  });

  it("takes an upright angle nearby, or steps of 15 degrees", () => {
    const center = { x: 0, y: 0 };
    const at = (degrees: number, options = { snap: true, steps: false }) =>
      rotationAt(
        center,
        {
          x: Math.sin((degrees * Math.PI) / 180) * 100,
          y: -Math.cos((degrees * Math.PI) / 180) * 100,
        },
        options,
      );
    expect(at(0)).toBe(0);
    expect(at(-3)).toBe(0);
    expect(at(87)).toBe(90);
    expect(at(-179)).toBe(180);
    expect(at(30)).toBe(30);
    expect(at(87, { snap: false, steps: false })).toBe(87);
    expect(at(37, { snap: true, steps: true })).toBe(30);
  });
});
