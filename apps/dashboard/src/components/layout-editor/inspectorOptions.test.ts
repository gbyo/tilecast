import { expect, it } from "vitest";
import type { LayoutPlacement } from "../../api/types";
import { secondColor } from "./inspectorOptions";
import { staggerEntrances } from "./layoutEntrances";

it("starts a gradient with a color that differs from the first one", () => {
  expect(secondColor("#FFFFFF")).toBe("#8C8C8C");
  expect(secondColor("#101820")).toBe("#64696E");
  expect(secondColor("#00000000")).toBe("#000000CC");
});

it("makes layers enter in reading order", () => {
  const layer = (x: number, y: number, enters = true) =>
    ({
      x,
      y,
      ...(enters ? { entrance: { effect: "fade", durationMs: 800 } } : {}),
    }) as LayoutPlacement;
  const [last, first, second, still] = [
    layer(0, 500),
    layer(0, 0),
    layer(400, 0),
    layer(0, 0, false),
  ];
  staggerEntrances([last, first, second, still]);
  expect([first, second, last].map((item) => item.entrance!.delayMs)).toEqual([
    0, 150, 300,
  ]);
  expect(still.entrance).toBeUndefined();
});
