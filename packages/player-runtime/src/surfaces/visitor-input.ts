import type { WidgetInput } from "@tilecast/widget-sdk";

/** Input at a point in the window, as input at a point in a Widget's box. */
export function inputInBox(box: HTMLElement, input: WidgetInput): WidgetInput {
  if (!("x" in input)) return input;
  const rect = box.getBoundingClientRect();
  // The document can be drawn scaled, for example in a preview.
  const scale = box.offsetWidth / rect.width || 1;
  return {
    ...input,
    x: (input.x - rect.left) * scale,
    y: (input.y - rect.top) * scale,
    ...(input.type === "scroll"
      ? { dx: input.dx * scale, dy: input.dy * scale }
      : {}),
  };
}
