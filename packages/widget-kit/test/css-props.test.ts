import { afterEach, describe, expect, it, vi } from "vitest";
import { html, render } from "lit";
import { cssProps, type CssProps } from "../src/index.ts";

describe("cssProps", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  const view = (props: CssProps) =>
    html`<div class="target" style=${cssProps(props)}></div>`;

  it("sets and removes properties through the CSSOM only", () => {
    // The Player Runtime CSP is style-src 'self': a style attribute write
    // is refused, so the directive must never make one, even on first render.
    const setAttribute = vi.spyOn(Element.prototype, "setAttribute");
    render(
      view({ width: "40%", "--tc-count": "3", background: undefined }),
      document.body,
    );
    const target = document.querySelector<HTMLElement>(".target")!;
    expect(target.style.getPropertyValue("width")).toBe("40%");
    expect(target.style.getPropertyValue("--tc-count")).toBe("3");

    render(view({ width: "60%" }), document.body);
    expect(target.style.getPropertyValue("width")).toBe("60%");
    expect(target.style.getPropertyValue("--tc-count")).toBe("");

    expect(
      setAttribute.mock.calls.filter(([name]) => name === "style"),
    ).toEqual([]);
  });

  it("refuses any binding but the style attribute", () => {
    expect(() =>
      render(
        html`<div data-x=${cssProps({ width: "1px" })}></div>`,
        document.createElement("div"),
      ),
    ).toThrow(/style attribute/);
  });
});
