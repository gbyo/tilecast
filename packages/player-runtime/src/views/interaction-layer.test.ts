// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WidgetInput } from "@tilecast/widget-sdk";
import type { InteractionInput, InteractionView } from "../engine/interaction";
import { nearestInDirection } from "@tilecast/widget-kit";
import { InteractionLayer } from "./interaction-layer";
import { interactionText } from "./interaction-text";
import { keyboardLayout } from "./keyboard-layout";
import type { RuntimeKeyboard } from "./keyboard";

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
  keyboard: null,
  warningSeconds: null,
};

describe("the visitor input layer", () => {
  let layer: InteractionLayer;
  let sent: InteractionInput[];
  let delivered: [string, WidgetInput][];
  let accepts: boolean;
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
    delivered = [];
    accepts = true;
    layer.send = (input) => {
      sent.push(input);
      return accepts && input.type === "widget";
    };
    layer.deliver = (id, input) => delivered.push([id, input]);
    document.body.appendChild(layer);
    await show({});
  });

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    layer.remove();
  });

  describe("over a Widget", () => {
    const widgets: Partial<InteractionView> = {
      controls: [
        { ...control("a", 100), widget: { scroll: true } },
        control("b", 600),
      ],
    };
    const types = () => delivered.map(([, input]) => input.type);
    let frames: FrameRequestCallback[];
    const originalFrame = globalThis.requestAnimationFrame;
    const originalCancel = globalThis.cancelAnimationFrame;
    const frame = (at: number) => frames.splice(0).forEach((run) => run(at));

    beforeEach(async () => {
      frames = [];
      globalThis.requestAnimationFrame = (run) => frames.push(run);
      globalThis.cancelAnimationFrame = () => frames.splice(0);
      await show(widgets);
    });
    afterEach(() => {
      globalThis.requestAnimationFrame = originalFrame;
      globalThis.cancelAnimationFrame = originalCancel;
    });

    it("hands a tap to the Widget with its point", () => {
      pointer("pointerdown", 300, 300);
      pointer("pointerup", 302, 301);
      expect(delivered).toEqual([
        ["a", { type: "press", x: 300, y: 300 }],
        ["a", { type: "release" }],
        ["a", { type: "tap", x: 302, y: 301 }],
      ]);
      expect(sent).toEqual([{ type: "widget", controlId: "a", selects: true }]);
    });

    it("keeps a tap that the session does not accept", () => {
      accepts = false;
      pointer("pointerdown", 300, 300);
      pointer("pointerup", 300, 300);
      expect(types()).not.toContain("tap");
    });

    it("scrolls with the finger and slows down after it", () => {
      const at = (timeStamp: number) => ({ timeStamp });
      const move = (type: string, y: number, time: number) => {
        const event = new MouseEvent(type, {
          clientX: 300,
          clientY: y,
          bubbles: true,
        });
        Object.assign(event, { pointerId: 1, pointerType: "touch" });
        Object.defineProperty(
          event,
          "timeStamp",
          at(time).timeStamp ? { value: time } : {},
        );
        hits().dispatchEvent(event);
      };
      move("pointerdown", 300, 1);
      move("pointermove", 280, 20);
      move("pointermove", 260, 40);
      frame(41);
      expect(types()).toEqual(["press", "release", "scroll"]);
      expect(delivered.at(-1)![1]).toMatchObject({ dx: 0, dy: 40 });
      move("pointerup", 260, 45);
      // Nothing is selected, and the idle time ran on for the visitor.
      expect(types()).not.toContain("tap");
      expect(sent.every((input) => input.type === "widget")).toBe(true);
      const inputs = sent.length;
      for (let time = 60; time < 4_000; time += 16) frame(time);
      const glided = delivered
        .slice(3)
        .reduce(
          (total, [, input]) =>
            total + (input.type === "scroll" ? input.dy : 0),
          0,
        );
      expect(glided).toBeGreaterThan(100);
      expect(glided).toBeLessThan(500);
      // The glide stops, and it is not visitor input.
      expect(frames).toHaveLength(0);
      expect(sent).toHaveLength(inputs);
    });

    it("moves the arrow keys into the Widget and out of it", async () => {
      key("ArrowRight");
      expect(focused()).toBe("a");
      key("Enter");
      key("ArrowDown");
      key("Enter");
      expect(delivered.map(([, input]) => input)).toEqual([
        { type: "focus", move: "enter" },
        { type: "focus", move: "down" },
        { type: "activate" },
      ]);
      key("Escape");
      expect(delivered.at(-1)![1]).toEqual({ type: "focus", move: "exit" });
      // The first press leaves the Widget. The next one is for the page.
      expect(sent.at(-1)).toEqual({ type: "touch" });
      key("Escape");
      expect(sent.at(-1)).toEqual({ type: "back" });
      key("ArrowRight");
      expect(focused()).toBe("b");
    });

    it("scrolls with a wheel", () => {
      hits().dispatchEvent(
        new WheelEvent("wheel", {
          clientX: 300,
          clientY: 300,
          deltaY: 3,
          deltaMode: 1,
          cancelable: true,
        }),
      );
      expect(delivered).toEqual([
        ["a", { type: "scroll", x: 300, y: 300, dx: 0, dy: 96 }],
      ]);
    });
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

  describe("the keyboard", () => {
    const keyboard = {
      id: 1,
      controlId: "a",
      label: "Search",
      value: "",
      dock: "bottom" as const,
    };
    const open = async (extra = {}, locale = "en") => {
      layer.locale = locale;
      await show({ keyboard: { ...keyboard, ...extra } });
      await drawn();
    };
    const drawn = () =>
      layer.querySelector<RuntimeKeyboard>("tc-keyboard")!.updateComplete;
    const keys = () => [
      ...layer.querySelectorAll<HTMLButtonElement>(".keyboard-key"),
    ];
    const press = async (name: string) => {
      const found = keys().find((key) => key.textContent!.trim() === name)!;
      pointer("pointerdown", 0, 0, {}, found);
      await drawn();
    };
    const typed = () => delivered.map(([, input]) => input);

    it("gives the Widget the text, and the session only that there was input", async () => {
      await open();
      for (const name of ["a", "Space", "Space", "b", "Delete", "1"])
        await press(name);
      expect(typed()).toEqual(
        ["a", "a ", "a b", "a ", "a 1"].map((value) => ({
          type: "text",
          value,
          done: false,
        })),
      );
      expect(sent).toHaveLength(5);
      expect(sent[0]).toEqual({
        type: "widget",
        controlId: "a",
        selects: false,
      });
      await press("Done");
      expect(sent.at(-1)).toEqual({ type: "close_keyboard", empty: false });
      expect(typed().at(-1)).toEqual({
        type: "text",
        value: "a 1",
        done: true,
      });
    });

    it("closes with a touch beside the field, which does nothing else", async () => {
      await open();
      pointer("pointerdown", 1300, 250);
      pointer("pointerup", 1300, 250);
      expect(sent).toEqual([
        { type: "close_keyboard", empty: true },
        { type: "touch" },
      ]);
      expect(typed()).toEqual([{ type: "text", value: "", done: true }]);
    });

    it("has the letters of the language", async () => {
      const letters = () =>
        keys()
          .filter((key) => key.matches(".keyboard-letter"))
          .map((key) => key.textContent!.trim())
          .join("");
      await open({}, "fr-CA");
      expect(letters()).toContain("azerty");
      await open({ id: 2 }, "ru");
      expect(letters()).toContain("йцукен");
      await press("ABC");
      expect(letters()).toContain("qwerty");
      expect(["bn", "hi-IN", "zh", "ar", "uk"].map(keyboardLayout)).toEqual([
        null,
        null,
        null,
        null,
        null,
      ]);
    });

    it("works with a remote control and with a keyboard", async () => {
      key("Tab");
      await open();
      await drawn();
      expect(document.activeElement!.textContent!.trim()).toBe("q");
      key("Enter");
      for (const name of ["B", " ", "x", "Backspace"]) key(name);
      expect(typed().at(-1)).toEqual({
        type: "text",
        value: "qb ",
        done: false,
      });
      const back = key("Escape");
      expect(back.defaultPrevented).toBe(true);
      expect(sent.at(-1)).toEqual({ type: "close_keyboard", empty: false });
      // Volume keys stay with the host.
      expect(key("AudioVolumeUp").defaultPrevented).toBe(false);
    });
  });
});

it("moves along a row before it leaves the row", () => {
  const from = box(0, 0, 10, 10);
  const element = (name: string) => {
    const created = document.createElement("i");
    created.title = name;
    return created;
  };
  const near = { value: element("diagonal"), rect: box(20, 20, 10, 10) };
  const row = { value: element("row"), rect: box(50, 0, 10, 10) };
  expect(nearestInDirection(from, [near, row], "right")?.title).toBe("row");
  expect(nearestInDirection(from, [near, row], "down")?.title).toBe("diagonal");
  expect(nearestInDirection(from, [near, row], "left")).toBeNull();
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
