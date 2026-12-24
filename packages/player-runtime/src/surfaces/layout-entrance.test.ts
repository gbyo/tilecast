// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManualClock } from "../clock/scheduler";
import type { RuntimeItem, RuntimeLayoutZone } from "../host/contract";
import { ENTRANCE_WAIT_MS, LayoutSurface } from "./layout-surface";
import { Stage } from "./stage";

interface Played {
  element: Element;
  keyframes: Keyframe[];
  timing: KeyframeAnimationOptions;
  state: "paused" | "running" | "idle";
  finish(): void;
}

let played: Played[] = [];

beforeEach(() => {
  played = [];
  // jsdom has no Web Animations.
  HTMLElement.prototype.animate = function (
    this: HTMLElement,
    keyframes: unknown,
    timing: unknown,
  ) {
    let finish!: () => void;
    let refuse!: (reason: Error) => void;
    const finished = new Promise<void>((resolve, reject) => {
      finish = resolve;
      refuse = reject;
    });
    finished.catch(() => undefined);
    const record: Played = {
      element: this,
      keyframes: keyframes as Keyframe[],
      timing: timing as KeyframeAnimationOptions,
      state: "running",
      finish,
    };
    played.push(record);
    return {
      finished,
      pause: () => (record.state = "paused"),
      play: () => (record.state = "running"),
      cancel: () => {
        record.state = "idle";
        refuse(new Error("cancelled"));
      },
    } as unknown as Animation;
  } as typeof HTMLElement.prototype.animate;
});
afterEach(() => {
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  document.body.replaceChildren();
});

const zone = (extra: Partial<RuntimeLayoutZone>): RuntimeLayoutZone => ({
  id: "zone",
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  layer: 0,
  opacity: 0.5,
  entrance: { effect: "fade", durationMs: 600, delayMs: 100 },
  ...extra,
});
const words = (value: string) => ({
  t: "text" as const,
  placement: true as const,
  value,
  style: {},
});
const layoutItem = (id: string, zones: RuntimeLayoutZone[]): RuntimeItem => ({
  id,
  kind: "layout",
  src: "",
  durationMs: null,
  fitMode: "contain",
  audioEnabled: false,
  volume: 0,
  videoStartOffsetMs: null,
  videoEndOffsetMs: null,
  layout: { canvasWidth: 1920, canvasHeight: 1080, background: "#000", zones },
});

function show(zones: RuntimeLayoutZone[], entrance = true) {
  const clock = new ManualClock({ wallMs: 0 });
  const surface = new LayoutSurface(layoutItem("layout", zones), {
    clock,
    sink: {
      ended: vi.fn(),
      failed: vi.fn(),
      resumed: vi.fn(),
      evidence: vi.fn(),
      websiteFailed: vi.fn(),
      websiteRecovered: vi.fn(),
      fallbackShown: vi.fn(),
      zoneFailed: vi.fn(),
      widgetEmpty: vi.fn(),
    },
    animationScale: 1,
    ...(entrance ? { entrance: { delayMs: 300 } } : {}),
  });
  document.body.append(surface.element);
  void surface.activate();
  return { surface, clock };
}

it("covers a picture until it has loaded, then plays its entrance", () => {
  const { surface } = show([
    zone({ image: { src: "tcmedia://still", fit: "contain" } }),
  ]);
  expect(played).toHaveLength(1);
  expect(played[0]).toMatchObject({
    state: "paused",
    keyframes: [{ opacity: 0 }, { opacity: 0.5 }],
    timing: { duration: 600, delay: 400, fill: "backwards" },
  });
  surface.element.querySelector("img")!.dispatchEvent(new Event("load"));
  expect(played[0]!.state).toBe("running");
  surface.dispose();
  expect(played[0]!.state).toBe("idle");
});

it("does not hold the entrances back for a picture that never loads", () => {
  const { surface, clock } = show([
    zone({ image: { src: "tcmedia://still", fit: "contain" } }),
  ]);
  clock.advance(ENTRANCE_WAIT_MS - 1);
  expect(played[0]!.state).toBe("paused");
  clock.advance(1);
  expect(played[0]!.state).toBe("running");
  surface.dispose();
});

it("starts when the last picture fails to load", () => {
  const { surface } = show([
    zone({ image: { src: "tcmedia://still", fit: "contain" } }),
  ]);
  surface.element.querySelector("img")!.dispatchEvent(new Event("error"));
  expect(played[0]!.state).toBe("running");
  surface.dispose();
});

it("keeps the rotation while a placement moves", () => {
  const { surface } = show([
    zone({
      rotation: 30,
      entrance: { effect: "slide-up", durationMs: 600 },
      render: words("Hello there"),
    }),
  ]);
  const element = surface.element.firstElementChild as HTMLElement;
  expect(element.style.transform).toBe("rotate(30deg)");
  for (const frame of played[0]!.keyframes)
    expect(frame["transform"]).toMatch(/rotate\(30deg\)$/);
  surface.dispose();
});

it("enters word by word and leaves plain text behind", async () => {
  const { surface } = show([
    zone({
      entrance: { effect: "words", durationMs: 1000 },
      render: words("One two\nthree"),
    }),
  ]);
  const [source, copy] = [
    ...surface.element.querySelector("span")!.parentElement!.children,
  ] as HTMLElement[];
  expect(source!.style.display).toBe("none");
  expect([...copy!.children].map((word) => word.textContent)).toEqual([
    "One",
    "two",
    "three",
  ]);
  expect(copy!.textContent).toBe("One two\nthree");
  expect(
    played.slice(0, 3).map(({ timing }) => [timing.delay, timing.duration]),
  ).toEqual([
    [300, 600],
    [500, 600],
    [700, 600],
  ]);
  for (const animation of played) animation.finish();
  await vi.waitFor(() => expect(copy!.isConnected).toBe(false));
  expect(source!.style.display).toBe("");
  expect(source!.textContent).toBe("One two\nthree");
  surface.dispose();
});

it("keeps right-to-left words in the flow of the line", () => {
  const { surface } = show([
    zone({
      entrance: { effect: "words", durationMs: 1000 },
      render: words("\u0645\u0631\u062d\u0628\u0627 \u0628\u0643\u0645"),
    }),
  ]);
  expect(surface.element.querySelector("span span")!).toHaveProperty(
    "style.display",
    "inline",
  );
  surface.dispose();
});

it("shows web content and a Layout without entrances at once", () => {
  show(
    [zone({ render: words("Hello") })],
    /* The Layout on screen got new data. */ false,
  ).surface.dispose();
  expect(played).toHaveLength(0);
});

it("plays when a Layout comes on screen, not when it gets new data", async () => {
  const layers = [document.createElement("div"), document.createElement("div")];
  document.body.append(...layers);
  const stage = new Stage(layers[0] as never, layers[1] as never, {
    clock: new ManualClock({ wallMs: 0 }),
    capabilities: {} as never,
    send: vi.fn(),
    animationScale: 1,
  });
  let mount = 0;
  const present = (id: string) => {
    mount += 1;
    played = [];
    const entry = {
      mount,
      item: layoutItem(id, [zone({ render: words("Hello") })]),
      restarts: 0,
      transition: "none",
    };
    stage.update({ ...entry, phase: "preparing" } as never);
    stage.update({ ...entry, phase: "shown" } as never);
    return played.length;
  };
  expect(present("menu")).toBe(1);
  expect(present("menu")).toBe(0);
  expect(present("events")).toBe(1);
  expect(present("menu")).toBe(1);
  stage.clear();
  expect(present("menu")).toBe(1);
  stage.clear();
});
