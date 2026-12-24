import { html } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defineWidget,
  ready,
  type WidgetInteraction,
} from "@tilecast/widget-sdk";
import { createTestContext, mountForTest } from "@tilecast/widget-sdk/testing";
import { TilecastWidgetElement } from "../src/base.ts";

const ROW = 60;

class Rows extends TilecastWidgetElement<{ count: number }, null> {
  clicked = 0;
  texts: [string, boolean][] = [];
  search(value: string) {
    this.requestText(this.renderRoot.querySelector("button")!, value, "Search");
  }
  protected override receiveText(value: string, done: boolean) {
    this.texts.push([value, done]);
  }
  protected override renderContent() {
    return html`
      <button data-tc-control @click=${() => (this.clicked += 1)}>All</button>
      <div data-tc-scroller>
        <div data-tc-cover>Name</div>
        ${Array.from(
          { length: this.config.count },
          (_, index) => html`<div data-tc-item=${`r${index}`}>${index}</div>`,
        )}
      </div>
    `;
  }
}

const widget = defineWidget<{ count: number }, null>({
  type: "test.rows",
  version: 1,
  tagName: "test-rows",
  parseConfig: (value) => ({ ok: true, config: value as { count: number } }),
  resolveData: () => ready(null),
  element: Rows,
});

class Cover extends Rows {
  protected override renderContent() {
    return html`
      <div data-tc-control>
        <div data-tc-scroller>About</div>
      </div>
    `;
  }
}

const cover = defineWidget<{ count: number }, null>({
  type: "test.cover",
  version: 1,
  tagName: "test-cover",
  parseConfig: (value) => ({ ok: true, config: value as { count: number } }),
  resolveData: () => ready(null),
  element: Cover,
});

/** jsdom has no layout: a 300 px wide list, 180 px high, below a button. */
function layOut(root: ShadowRoot) {
  const scroller = root.querySelector<HTMLElement>("[data-tc-scroller]")!;
  const box = (x: number, y: number, width: number, height: number) =>
    ({
      left: x,
      top: y,
      right: x + width,
      bottom: y + height,
      width,
      height,
    }) as DOMRect;
  const place = (element: Element, rect: () => DOMRect) => {
    element.getBoundingClientRect = rect;
    element.getClientRects = () => [rect()] as unknown as DOMRectList;
  };
  const items = [...root.querySelectorAll("[data-tc-item]")];
  place(root.querySelector("[data-tc-control]")!, () => box(0, 0, 100, 40));
  place(scroller, () => box(0, 50, 300, 180));
  // Without a size, the header covers nothing.
  place(root.querySelector("[data-tc-cover]")!, () => box(0, 50, 0, 0));
  items.forEach((item, index) =>
    place(item, () => box(0, 50 + index * ROW - scroller.scrollTop, 300, ROW)),
  );
  let top = 0;
  const height = items.length * ROW;
  Object.defineProperties(scroller, {
    clientHeight: { value: 180 },
    clientWidth: { value: 300 },
    scrollWidth: { value: 300 },
    scrollHeight: { value: height },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(height - 180, value));
      },
    },
  });
  return scroller;
}

async function open(interaction?: WidgetInteraction) {
  const test = mountForTest(widget, {
    config: { count: 10 },
    context: createTestContext({ interaction }),
  });
  const element = test.element as Rows;
  await element.updateComplete;
  const root = element.shadowRoot!;
  const scroller = layOut(root);
  const marked = (name: string) =>
    root.querySelector(`[data-tc-${name}]`)?.getAttribute("data-tc-item") ??
    null;
  return { test, element, root, scroller, marked };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("a Widget that a visitor can use", () => {
  it("selects the item below the finger", async () => {
    const { test, element, marked } = await open({ events: ["select"] });
    expect(element.hasAttribute("data-interactive")).toBe(true);
    test.mount.input({ type: "press", x: 10, y: 120 });
    expect(marked("pressed")).toBe("r1");
    test.mount.input({ type: "release" });
    expect(marked("pressed")).toBeNull();
    test.mount.input({ type: "tap", x: 10, y: 120 });
    expect(test.actions).toEqual([{ event: "select", recordId: "r1" }]);
  });

  it("selects what is visible after a scroll, and nothing outside", async () => {
    const { test, element, scroller } = await open({ events: ["select"] });
    test.mount.input({ type: "scroll", x: 0, y: 0, dx: 0, dy: 90 });
    expect(scroller.getAttribute("data-tc-more")).toBe("both");
    test.mount.input({ type: "tap", x: 10, y: 60 });
    expect(test.actions).toEqual([{ event: "select", recordId: "r1" }]);
    // The first row is above the list now, below the button.
    test.mount.input({ type: "tap", x: 10, y: 20 });
    expect(element.clicked).toBe(1);
    expect(test.actions).toHaveLength(1);
    test.mount.input({ type: "scroll", x: 0, y: 0, dx: 0, dy: 9_000 });
    expect(scroller.getAttribute("data-tc-more")).toBe("before");
    expect(test.view).toEqual({
      position: { scroll: [0, 420], focus: "r1" },
    });
  });

  it("does not select a row behind a sticky header", async () => {
    const { test, root } = await open({ events: ["select"] });
    root.querySelector("[data-tc-cover]")!.getBoundingClientRect = () =>
      ({ left: 0, top: 50, right: 300, bottom: 90 }) as DOMRect;
    test.mount.input({ type: "scroll", x: 0, y: 0, dx: 0, dy: 90 });
    test.mount.input({ type: "tap", x: 10, y: 60 });
    expect(test.actions).toEqual([]);
    test.mount.input({ type: "tap", x: 10, y: 95 });
    expect(test.actions).toEqual([{ event: "select", recordId: "r2" }]);
  });

  it("moves with the arrow keys and keeps the focus in view", async () => {
    const { test, scroller, marked } = await open({ events: ["select"] });
    test.mount.input({ type: "focus", move: "enter" });
    for (let press = 0; press < 5; press += 1)
      test.mount.input({ type: "focus", move: "down" });
    expect(marked("focused")).toBe("r4");
    // The next row stays in view.
    expect(scroller.scrollTop).toBe(165);
    test.mount.input({ type: "activate" });
    expect(test.actions).toEqual([{ event: "select", recordId: "r4" }]);
    test.mount.input({ type: "focus", move: "exit" });
    expect(marked("focused")).toBeNull();
    test.mount.input({ type: "focus", move: "enter" });
    expect(marked("focused")).toBe("r4");
  });

  it("only scrolls when the placement has no use for a selection", async () => {
    const { test, marked } = await open({ events: [] });
    test.mount.input({ type: "press", x: 10, y: 120 });
    expect(marked("pressed")).toBeNull();
    test.mount.input({ type: "tap", x: 10, y: 120 });
    expect(test.actions).toEqual([]);
  });

  it("continues where the visitor was", async () => {
    const { test, element, scroller, marked } = await open({
      events: ["select"],
      view: { position: { scroll: [0, 240], focus: "r5" } },
    });
    // The first render had no layout, so give the position again.
    test.mount.update({
      context: createTestContext({
        interaction: {
          events: ["select"],
          view: { position: { scroll: [0, 240], focus: "r5" } },
        },
      }),
    });
    await element.updateComplete;
    expect(scroller.scrollTop).toBe(240);
    test.mount.input({ type: "focus", move: "enter" });
    expect(marked("focused")).toBe("r5");
  });

  it("takes no input as a display-only Widget", async () => {
    const { test, element } = await open();
    expect(element.hasAttribute("data-interactive")).toBe(false);
    test.mount.input({ type: "tap", x: 10, y: 120 });
    element.dispatchEvent(
      new CustomEvent("tilecast-widget-action", {
        detail: { event: "select", recordId: "r1" },
      }),
    );
    expect(test.actions).toEqual([]);
  });

  it("asks for the keyboard and gets the text", async () => {
    const { test, element } = await open({ events: [], textInput: true });
    const widget = element as Rows;
    test.mount.input({ type: "tap", x: 10, y: 10 });
    expect(widget.clicked).toBe(1);
    widget.search("Ada");
    expect(test.textRequests).toEqual([
      { value: "Ada", label: "Search", y: 20 },
    ]);
    test.mount.input({ type: "text", value: "Adam", done: false });
    test.mount.input({ type: "text", value: "Adam", done: true });
    expect(widget.texts).toEqual([
      ["Adam", false],
      ["Adam", true],
    ]);
    test.dispose();
    const silent = await open({ events: [] });
    (silent.element as Rows).search("Ada");
    expect(silent.test.textRequests).toEqual([]);
  });

  it("moves the text of a focused cover with the keys", async () => {
    const test = mountForTest(cover, {
      config: { count: 0 },
      context: createTestContext({ interaction: { events: [] } }),
    });
    const element = test.element as Cover;
    await element.updateComplete;
    const root = element.shadowRoot!;
    const panel = root.querySelector<HTMLElement>("[data-tc-control]")!;
    const text = root.querySelector<HTMLElement>("[data-tc-scroller]")!;
    panel.getClientRects = () => [{}] as unknown as DOMRectList;
    let top = 0;
    Object.defineProperties(text, {
      clientHeight: { value: 100 },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = value;
        },
      },
    });
    test.mount.input({ type: "focus", move: "enter" });
    expect(panel.hasAttribute("data-tc-focused")).toBe(true);
    test.mount.input({ type: "focus", move: "down" });
    expect(top).toBe(60);
    test.mount.input({ type: "focus", move: "up" });
    expect(top).toBe(0);
  });

  it("observes its size only while a visitor can use it", async () => {
    const observed = new Set<object>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {
          observed.add(this);
        }
        disconnect() {
          observed.delete(this);
        }
      },
    );
    await open();
    expect(observed.size).toBe(0);
    const { element } = await open({ events: ["select"] });
    expect(observed.size).toBe(1);
    element.remove();
    expect(observed.size).toBe(0);
  });
});
