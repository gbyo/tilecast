// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { LayoutPlacement } from "../../api/types";
import { LayoutSelectionLayer } from "./LayoutSelectionLayer";

afterEach(cleanup);

const item = {
  id: "selected",
  visible: true,
  locked: false,
  opacity: 0,
  layer: 1,
  x: 80,
  y: 80,
  width: 20,
  height: 20,
} as LayoutPlacement;

it("keeps selection chrome independent of content opacity and layer", () => {
  const onResize = vi.fn();
  const { container } = render(
    <LayoutSelectionLayer
      items={[
        item,
        { ...item, id: "locked", locked: true, layer: 999 },
        { ...item, id: "hidden", visible: false },
      ]}
      onResize={onResize}
    />,
  );
  const outlines = container.querySelectorAll(".layout-selection-outline");
  expect(outlines).toHaveLength(2);
  expect(outlines[0]).toHaveStyle({
    left: "80px",
    top: "80px",
    width: "20px",
    height: "20px",
  });
  expect((outlines[0] as HTMLElement).style.opacity).toBe("");
  expect((outlines[0] as HTMLElement).style.zIndex).toBe("");
  expect(outlines[1]).toHaveAttribute("data-locked");
  const handle = screen.getByRole("button", { name: /resize/i });
  fireEvent.pointerDown(handle);
  expect(onResize).toHaveBeenLastCalledWith(expect.anything(), item, "se");
  // The other sides and corners are pointer targets without a name of their own.
  const others = outlines[0]!.querySelectorAll('[aria-hidden="true"]');
  expect(others).toHaveLength(7);
  for (const other of others) {
    fireEvent.pointerDown(other);
    expect(onResize).toHaveBeenLastCalledWith(
      expect.anything(),
      item,
      other.getAttribute("data-handle"),
    );
  }
  expect(outlines[1]!.querySelector("[data-handle]")).toBeNull();
});
