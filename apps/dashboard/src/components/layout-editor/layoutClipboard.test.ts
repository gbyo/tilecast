// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import {
  copyLayers,
  pastedLayers,
  useLayoutClipboard,
  type LayoutClipboard,
} from "./layoutClipboard";

const layer = (
  id: string,
  extra: Partial<LayoutPlacement> = {},
): LayoutPlacement => ({
  id,
  type: "primitive",
  name: id,
  x: 100,
  y: 100,
  width: 400,
  height: 200,
  layer: 1,
  opacity: 1,
  visible: true,
  locked: false,
  primitive: { kind: "text", text: id, fontSize: 40 },
  ...extra,
});
const page = (
  placements: LayoutPlacement[],
  size = { width: 1920, height: 1080 },
  dataSourceId?: string,
): LayoutDocument => ({
  schemaVersion: 2,
  canvas: {
    ...size,
    orientation: "landscape",
    backgroundColor: "#000000",
    safeAreaPercent: 5,
  },
  placements,
  ...(dataSourceId ? { interaction: { record: { dataSourceId } } } : {}),
});
const owner = { userId: "ana", layoutId: "menu" };

function copied(
  document: LayoutDocument,
  ids: string[],
  userId = "ana",
): LayoutClipboard | null {
  copyLayers(document, new Set(ids), owner);
  return renderHook(() => useLayoutClipboard(userId)).result.current;
}

afterEach(() => localStorage.clear());

it("keeps the copy for the same account only", () => {
  const { result } = renderHook(() => useLayoutClipboard("ana"));
  expect(result.current).toBeNull();
  act(() => copyLayers(page([layer("a")]), new Set(["a"]), owner));
  expect(result.current?.items).toHaveLength(1);
  expect(renderHook(() => useLayoutClipboard("ben")).result.current).toBeNull();
});

it("ignores a stored value that is not a copy", () => {
  localStorage.setItem("tilecast.layout-clipboard", "{");
  expect(renderHook(() => useLayoutClipboard("ana")).result.current).toBeNull();
});

it("copies a group with its members, and keeps them together", () => {
  const source = page([
    layer("group", { primitive: { kind: "group" } }),
    layer("member", { groupId: "group", layer: 2 }),
    layer("other"),
  ]);
  const pasted = pastedLayers(copied(source, ["group"])!, source, "menu");
  expect(pasted.map(({ name }) => name)).toEqual(["group", "member"]);
  expect(pasted[1]!.groupId).toBe(pasted[0]!.id);
  expect(source.placements.map(({ id }) => id)).not.toContain(pasted[0]!.id);
  // In the same Layout, the copy does not cover the original.
  expect(pasted[0]).toMatchObject({ x: 120, y: 120, layer: 3 });
});

it("drops the group of a member that is copied alone", () => {
  const source = page([
    layer("group", { primitive: { kind: "group" } }),
    layer("member", { groupId: "group" }),
  ]);
  const [member] = pastedLayers(copied(source, ["member"])!, source, "menu");
  expect(member).not.toHaveProperty("groupId");
});

it("fits the layers to a canvas of another size and shape", () => {
  const source = page([
    layer("a", { shadow: { color: "#000000", x: 0, y: 8, blur: 20 } }),
  ]);
  const clipboard = copied(source, ["a"])!;
  const [uhd] = pastedLayers(
    clipboard,
    page([], { width: 3840, height: 2160 }),
    "events",
  );
  expect(uhd).toMatchObject({
    x: 200,
    y: 200,
    width: 800,
    height: 400,
    primitive: { fontSize: 80 },
    shadow: { y: 16, blur: 40 },
  });
  const [portrait] = pastedLayers(
    clipboard,
    page([], { width: 1080, height: 1920 }),
    "events",
  );
  expect(portrait!.width).toBeCloseTo(225);
  expect(portrait!.height).toBeCloseTo(112.5);
  expect(portrait!.y).toBeGreaterThan(600);
});

it("shows the selected item only on a page for the same source", () => {
  const source = page(
    [
      layer("title", {
        primitive: {
          kind: "text",
          binding: {
            dataSourceId: "events",
            field: "title",
            record: "selected",
          },
        },
      }),
    ],
    undefined,
    "events",
  );
  const clipboard = copied(source, ["title"])!;
  const binding = (target: LayoutDocument) =>
    pastedLayers(clipboard, target, "other")[0]!.primitive!.binding;
  expect(binding(page([], undefined, "events"))?.record).toBe("selected");
  expect(binding(page([]))).toEqual({ dataSourceId: "events", field: "title" });
});
