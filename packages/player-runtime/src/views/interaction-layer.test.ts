// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InteractionInput, InteractionView } from "../engine/interaction";
import { InteractionLayer, nextFocus } from "./interaction-layer";
import { interactionText } from "./interaction-text";

const box = (x: number, y: number, width: number, height: number) =>
  ({
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    width,
    height,
    x,
    y,
  }) as DOMRect;

const zone = (id: string, x: number, interactive = true, layer = 1) => ({
  id,
  x,
  y: 100,
  width: 200,
  height: 100,
  layer,
  visible: true,
  interactive,
});

const control = (id: string, x: number) => ({
  id,
  label: `Open ${id}`,
  x,
  y: 100,
  width: 200,
  height: 100,
});

const VIEW: InteractionView = {
  page: 1,
  canvas: { width: 1000, height: 500 },
  // Text on top of the first button does not take its input.
  placements: [zone("a", 100), zone("b", 600), zone("text", 100, false, 2)],
  controls: [control("a", 100), control("b", 600)],
  attract: false,
  wayBack: null,
  remoteWeb: false,
  passThrough: false,
  problem: false,
  warningSeconds: null,
};

describe("the visitor input layer", () => {
  let layer: InteractionLayer;
  let sent: InteractionInput[];
  const originalRect = HTMLElement.prototype.getBoundingClientRect;

  const show = async (view: Partial<InteractionView> | null) => {
    layer.view = view && { ...VIEW, ...view };
    await layer.updateComplete;
  };
  const hits = () => layer.querySelector<HTMLElement>(".interaction-hits")!;
  const pointer = (
    type: string,
    clientX: number,
    clientY: number,
    init: Record<string, unknown> = {},
    target: HTMLElement = hits(),
  ) => {
    const event = new MouseEvent(type, { clientX, clientY, bubbles: true });
    Object.assign(event, { pointerId: 1, pointerType: "touch", ...init });
    target.dispatchEvent(event);
  };
  const key = (name: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: name,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    document.dispatchEvent(event);
    return event;
  };
  const focused = () =>
    (document.activeElement as HTMLElement | null)?.dataset["control"] ?? null;

  beforeEach(async () => {
    // The stage is drawn at twice the size of the canvas.
    HTMLElement.prototype.getBoundingClientRect = function () {
      const id = this.dataset["control"];
      const found = VIEW.controls.find((entry) => entry.id === id);
      return found
        ? box(found.x * 2, found.y * 2, found.width * 2, found.height * 2)
        : box(0, 0, 2000, 1000);
    };
    sent = [];
    layer = new InteractionLayer();
    layer.send = (input) => sent.push(input);
    document.body.appendChild(layer);
    await show({});
  });

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    layer.remove();
  });

  it("activates the control below display-only content", () => {
    pointer("pointerdown", 300, 300);
    pointer("pointerup", 304, 303);
    expect(sent).toEqual([{ type: "activate", controlId: "a" }]);
  });

  it("does not activate for a drag, a second finger, or empty space", () => {
    pointer("pointerdown", 300, 300);
    pointer("pointerup", 320, 300);
    pointer("pointerdown", 300, 300);
    pointer("pointerdown", 1300, 300, { pointerId: 2 });
    pointer("pointerup", 300, 300);
    pointer("pointerdown", 900, 900);
    pointer("pointerup", 900, 900);
    expect(sent).toEqual([
      { type: "touch" },
      { type: "touch" },
      { type: "touch" },
    ]);
  });

  it("drops a press when the page changes under the finger", async () => {
    pointer("pointerdown", 300, 300);
    await show({ page: 2 });
    pointer("pointerup", 300, 300);
    expect(sent).toEqual([{ type: "touch" }]);
  });

  it("gives each control a name and moves focus with arrow keys", () => {
    expect(
      [...layer.querySelectorAll("button")].map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual(["Open a", "Open b"]);
    key("ArrowRight");
    expect(focused()).toBe("a");
    key("ArrowRight");
    expect(focused()).toBe("b");
    key("ArrowRight");
    expect(focused()).toBe("b");
    key("Enter");
    key("Enter", { repeat: true });
    expect(sent.filter((input) => input.type === "activate")).toEqual([
      { type: "activate", controlId: "b" },
    ]);
  });

  it("goes back with a back key and leaves other keys alone", () => {
    expect(key("Escape").defaultPrevented).toBe(true);
    expect(key("AudioVolumeUp").defaultPrevented).toBe(false);
    expect(sent).toEqual([{ type: "back" }]);
  });

  it("keeps focus on the new page only for a visitor who uses keys", async () => {
    key("ArrowRight");
    await show({ page: 2 });
    expect(focused()).toBe("a");
    pointer("pointerdown", 300, 300);
    pointer("pointerup", 300, 300);
    await show({ page: 3 });
    expect(focused()).toBeNull();
  });

  it("draws the way back, and the message of a page that cannot show", async () => {
    await show({
      page: 2,
      controls: [],
      wayBack: { back: true, corner: "bottom_left" },
    });
    const labels = () =>
      [...layer.querySelectorAll(".interaction-button")].map((button) =>
        button.textContent!.trim(),
      );
    expect(labels()).toEqual(["Back", "Home"]);
    layer.querySelector<HTMLElement>(".interaction-button")!.click();
    expect(sent).toEqual([{ type: "back" }]);
    layer.locale = "es-MX";
    await show({
      controls: [],
      wayBack: { back: false, corner: "bottom_left" },
      problem: true,
    });
    expect(labels()).toEqual(["Inicio"]);
    expect(layer.querySelector("[role=alert]")!.textContent).toContain(
      "Esta página",
    );
  });

  it("covers the page with the warning, and any input answers it", async () => {
    await show({ warningSeconds: 7 });
    const warning = layer.querySelector<HTMLElement>("[role=alertdialog]")!;
    expect(warning.textContent).toContain("starts over in 7 s");
    pointer("pointerdown", 300, 300, {}, warning);
    expect(key("Enter").defaultPrevented).toBe(true);
    expect(sent).toEqual([{ type: "touch" }, { type: "touch" }]);
  });

  it("opens an attract loop from a touch or a key anywhere", async () => {
    await show({ attract: true, controls: [], placements: [] });
    const start = layer.querySelector<HTMLElement>(".interaction-start")!;
    expect(start.getAttribute("aria-label")).toBe("Start");
    pointer("pointerdown", 700, 20);
    pointer("pointerup", 700, 20);
    key("Enter");
    key("Enter");
    expect(sent.length).toBeGreaterThan(1);
    expect(new Set(sent.map((input) => input.type))).toEqual(
      new Set(["touch"]),
    );
  });

  it("draws the way back in the corner that the page chose", async () => {
    await show({ wayBack: { back: true, corner: "top_right" } });
    expect(
      layer.querySelector<HTMLElement>(".interaction-way-back")!.dataset.corner,
    ).toBe("top_right");
  });

  it("leaves web content uncovered, and is absent without a view", async () => {
    await show({
      passThrough: true,
      wayBack: { back: false, corner: "bottom_left" },
    });
    expect(hits()).toBeNull();
    expect(layer.querySelector(".interaction-way-back")).not.toBeNull();
    await show(null);
    expect(layer.querySelector("#interaction")).toBeNull();
    key("ArrowRight");
    expect(sent).toEqual([]);
  });
});

it("moves along a row before it leaves the row", () => {
  const from = box(0, 0, 10, 10);
  const element = (name: string) => {
    const created = document.createElement("i");
    created.title = name;
    return created;
  };
  const near = { element: element("diagonal"), rect: box(20, 20, 10, 10) };
  const row = { element: element("row"), rect: box(50, 0, 10, 10) };
  expect(nextFocus(from, [near, row], "ArrowRight")?.title).toBe("row");
  expect(nextFocus(from, [near, row], "ArrowDown")?.title).toBe("diagonal");
  expect(nextFocus(from, [near, row], "ArrowLeft")).toBeNull();
});

it("has text for each language that Studio supports", () => {
  const studio = Object.keys(
    import.meta.glob("../../../../apps/dashboard/src/locales/*/system.json"),
  ).map((path) => path.split("/").at(-2)!);
  expect(studio.length).toBeGreaterThan(5);
  const english = interactionText("en");
  for (const language of studio) {
    const text = interactionText(`${language}-XX`);
    expect(text.countdown).toContain("{seconds}");
    if (language !== "en") expect(text, language).not.toBe(english);
  }
  expect(interactionText("ja-JP")).toBe(english);
});
