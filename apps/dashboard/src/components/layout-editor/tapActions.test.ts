import { describe, expect, it } from "vitest";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";
import {
  defaultTapLabel,
  hasTapActions,
  tapKindOf,
  tapActionOwner,
  tapAreaIsSmall,
} from "./tapActions";

function placement(
  id: string,
  rest: Partial<LayoutPlacement> = {},
): LayoutPlacement {
  return {
    id,
    type: "primitive",
    name: id,
    x: 0,
    y: 0,
    width: 400,
    height: 200,
    layer: 0,
    opacity: 1,
    visible: true,
    locked: false,
    primitive: { kind: "rectangle" },
    ...rest,
  };
}

const page = (...placements: LayoutPlacement[]): LayoutDocument => ({
  schemaVersion: 2,
  canvas: {
    width: 3840,
    height: 2160,
    orientation: "landscape",
    backgroundColor: "#000000",
    safeAreaPercent: 5,
  },
  placements,
});
const back = { label: "Back", on: { activate: { action: "back" as const } } };
const group = placement("group", { primitive: { kind: "group" } });

describe("the item that stores a tap action", () => {
  it("is the selected item", () => {
    const item = placement("a");
    expect(tapActionOwner(page(item), item)).toBe(item);
  });

  it("is a member for a group, because Players do not show the group", () => {
    const low = placement("low", { groupId: "group" });
    const top = placement("top", { groupId: "group", layer: 2 });
    const hidden = placement("hidden", {
      groupId: "group",
      layer: 3,
      visible: false,
    });
    expect(tapActionOwner(page(group, low, top, hidden), group)).toBe(top);
    low.interaction = back;
    expect(tapActionOwner(page(group, low, top, hidden), group)).toBe(low);
    top.interaction = back;
    expect(tapActionOwner(page(group, low, top, hidden), group)).toBe(
      "separate",
    );
  });

  it("does not exist for an empty group", () => {
    expect(tapActionOwner(page(group), group)).toBeUndefined();
  });
});

it("names a control after its text, or after the item", () => {
  const text = (value: string) =>
    placement("a", { primitive: { kind: "text", text: value } });
  expect(defaultTapLabel(text(" Room \n 12 "), "Text 1")).toBe("Room 12");
  expect(defaultTapLabel(text("  "), "Text 1")).toBe("Text 1");
  expect(defaultTapLabel(text("x".repeat(500)), "Text 1")).toHaveLength(120);
});

it("measures the tap area at Full HD size, and across a group", () => {
  // 80 units on this 4K canvas are 40 pixels at Full HD.
  const icon = placement("icon", { width: 80, height: 80, interaction: back });
  expect(tapAreaIsSmall(page(icon), "icon")).toBe(true);
  icon.groupId = "group";
  expect(
    tapAreaIsSmall(
      page(group, icon, placement("card", { groupId: "group" })),
      "icon",
    ),
  ).toBe(false);
});

it("counts a Widget that visitors use as a control", () => {
  const item = placement("a", { widgetInput: { label: "Staff" } });
  expect(hasTapActions(page(item))).toBe(true);
  expect(tapKindOf(item)).toBe("widget");
  item.visible = false;
  expect(hasTapActions(page(item))).toBe(false);
});
