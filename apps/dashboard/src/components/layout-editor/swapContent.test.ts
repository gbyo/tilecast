import { expect, it } from "vitest";
import type { LayoutPlacement } from "../../api/types";
import { swapContent, swapPicker } from "./swapContent";

const layer = (extra: Partial<LayoutPlacement>): LayoutPlacement => ({
  id: "layer",
  type: "asset",
  name: "Photo",
  x: 10,
  y: 20,
  width: 300,
  height: 200,
  layer: 4,
  opacity: 0.5,
  visible: true,
  locked: false,
  ...extra,
});

it("keeps the place, size, settings and tap action of a picture", () => {
  const item = layer({
    assetId: "old",
    variantId: "old-variant",
    rotation: 15,
    playback: { fit: "cover", cornerRadius: 12 },
    interaction: { label: "Photo", on: { activate: { action: "back" } } },
  });
  swapContent(
    item,
    layer({
      id: "new",
      name: "Clip",
      assetId: "new",
      x: 0,
      playback: { fit: "contain", muted: true, loop: true, cornerRadius: 0 },
    }),
    "Photo",
  );
  expect(item).toEqual(
    layer({
      name: "Clip",
      assetId: "new",
      rotation: 15,
      playback: { fit: "cover", muted: true, loop: true, cornerRadius: 12 },
      interaction: { label: "Clip", on: { activate: { action: "back" } } },
    }),
  );
});

it("keeps a name that the author chose", () => {
  const item = layer({ name: "Hero", assetId: "old" });
  swapContent(item, layer({ name: "Clip", assetId: "new" }), "Photo");
  expect(item.name).toBe("Hero");
});

it("drops what only the previous Widget could do", () => {
  const widget = () =>
    layer({
      type: "widget",
      widgetId: "old",
      record: "selected",
      widgetInput: { label: "Menu" },
      interaction: { label: "Menu", on: { activate: { action: "home" } } },
    });
  const next = layer({ type: "widget", widgetId: "new" });
  const same = widget();
  swapContent(same, next, undefined, { before: "menu", after: "menu" });
  expect(same).toMatchObject({ widgetId: "new", record: "selected" });
  expect(same.widgetInput).toBeDefined();
  const site = widget();
  swapContent(site, next, undefined, { before: "menu", after: "website" });
  expect(site.record).toBeUndefined();
  expect(site.widgetInput).toBeUndefined();
  expect(site.interaction).toBeUndefined();
});

it("offers other content for the layers that show any", () => {
  expect(swapPicker(layer({}))).toBe("swapMedia");
  expect(swapPicker(layer({ type: "widget" }))).toBe("swapWidget");
  expect(swapPicker(layer({ type: "playlistZone" }))).toBe("swapPlaylist");
  expect(swapPicker(layer({ type: "primitive" }))).toBeUndefined();
});
