// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fitLayoutText, layoutTextCss } from "../views/layout-primitive";
import { buildLayoutPrimitive } from "./layout-primitive-view";

describe("the text and shapes of a Layout", () => {
  it("fills the zone and places the text at the chosen height", () => {
    const view = buildLayoutPrimitive({
      t: "text",
      placement: true,
      value: "Hello",
      style: { verticalAlign: "bottom", fontSize: 40, borderWidth: 4 },
    });
    expect(view!.element.style.justifyContent).toBe("flex-end");
    expect(view!.element.style.height).toBe("100%");
    const text = view!.element.firstElementChild as HTMLElement;
    expect(text.textContent).toBe("Hello");
    expect(text.style.fontSize).toContain("--tc-layout-scale");
  });

  it("centers text that has no usable vertical alignment", () => {
    const box = (verticalAlign?: string) =>
      layoutTextCss({ verticalAlign } as never, (units) => `${units}px`).box;
    expect(box()["justifyContent"]).toBe("center");
    expect(box("middle")["justifyContent"]).toBe("center");
  });

  it("leaves the nodes of a Widget to the compatibility renderer", () => {
    expect(
      buildLayoutPrimitive({ t: "text", value: "Widget", style: {} }),
    ).toBeNull();
  });

  it("shrinks auto-fit text to its box, but not below its smallest size", () => {
    const box = document.createElement("div");
    const text = document.createElement("div");
    box.append(text);
    document.body.append(box);
    const size = () => parseFloat(text.style.fontSize);
    vi.spyOn(box, "clientHeight", "get").mockReturnValue(100);
    const height = vi
      .spyOn(text, "clientHeight", "get")
      .mockImplementation(() => size() * 2);
    const drawn = vi
      .spyOn(text, "scrollHeight", "get")
      // Tall letters reach a little past their lines.
      .mockImplementation(() => text.clientHeight + size() * 0.1);
    text.style.lineHeight = "50px";
    const px = (units: number) => `${units}px`;
    fitLayoutText(text, { base: 80, minimum: 10 }, px);
    expect(size()).toBeLessThanOrEqual(50.5);
    expect(size()).toBeGreaterThan(45);
    height.mockReturnValue(5000);
    fitLayoutText(text, { base: 80, minimum: 30 }, px);
    expect(size()).toBe(30);
    // Text that got shorter starts over from the authored size.
    height.mockReturnValue(10);
    fitLayoutText(text, { base: 80, minimum: 30 }, px);
    expect(size()).toBe(80);
    // A line that the line limit cut does not fit, although the rest does.
    drawn.mockReturnValue(60);
    fitLayoutText(text, { base: 80, minimum: 30 }, px);
    expect(size()).toBe(30);
  });
});
