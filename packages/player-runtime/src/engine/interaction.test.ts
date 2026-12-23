import { beforeEach, describe, expect, it } from "vitest";
import { INTERACTION_HISTORY_LIMIT } from "@tilecast/presentation-model";
import { ManualClock } from "../clock/scheduler";
import type {
  InteractionSessionReportV1,
  PresentationMessage,
  ProjectionContextV1,
  RuntimeItem,
} from "../host/contract";
import { PlaybackController } from "./controller";
import { PAGE_PREPARE_LIMIT_MS, type InteractionView } from "./interaction";

const T0 = Date.UTC(2026, 8, 1, 12);
const iso = (ms: number) => new Date(ms).toISOString();

const button = (id: string, x: number, action?: object, extra = {}) => ({
  id,
  type: "primitive",
  name: id,
  x,
  y: 0,
  width: 10,
  height: 10,
  layer: 1,
  opacity: 1,
  visible: true,
  locked: false,
  primitive: { kind: "rectangle", fill: "#123456" },
  ...(action ? { interaction: { label: id, on: { activate: action } } } : {}),
  ...extra,
});

const layout = (id: string, placements: object[], interaction?: object) => ({
  id,
  document: {
    schemaVersion: 2,
    canvas: { width: 100, height: 100, backgroundColor: "#000000" },
    placements,
    ...(interaction ? { interaction } : {}),
  },
});

const image = (id: string, extra = {}) => ({
  id: `item-${id}`,
  assetId: id,
  variantId: "v",
  assetType: "image",
  fitMode: "contain",
  transition: "none",
  audioEnabled: false,
  volume: 0,
  deliveryPolicy: "download",
  durationMs: 5_000,
  ...extra,
});

const WIDGETS = [
  {
    assetId: "web",
    name: "Web",
    provider: "website",
    configVersion: 1,
    configuration: {},
    presentation: {
      schemaVersion: 1,
      kind: "web",
      web: { mode: "remote", url: "https://example.com/" },
    },
  },
  {
    assetId: "notice",
    name: "Notice",
    provider: "text",
    configVersion: 1,
    configuration: {},
    presentation: {
      schemaVersion: 1,
      kind: "native",
      native: {
        root: { type: "text", binding: { source: "literal", value: "Open" } },
      },
    },
  },
];

function projection(tour: object[] = []): ProjectionContextV1 {
  const assets = ["poster", "clip-a", "clip-b"].map((assetId) => ({
    assetId,
    variantId: "v",
    mimeType: "image/png",
    sha256: "0".repeat(64),
    fileSize: 1,
    downloadPath: "/",
    ...(assetId === "poster" ? { expiresAt: iso(T0 + 120_000) } : {}),
  }));
  return {
    schema: 1,
    clockOffsetMs: 0,
    media: assets.map(({ assetId, variantId }) => ({
      assetId,
      variantId,
      uri: `tcmedia://cap/${assetId}`,
    })),
    manifest: {
      assets,
      playlists: [
        {
          id: "tour",
          revision: 1,
          name: "Tour",
          items: tour.length ? tour : [image("clip-a"), image("clip-b")],
        },
      ],
      widgets: WIDGETS,
      layouts: [
        layout("start", [
          button("to-floor", 0, { action: "open_layout", layoutId: "floor" }),
          button("to-tour", 20, {
            action: "open_playlist",
            playlistId: "tour",
          }),
          button("to-gone", 40, { action: "open_layout", layoutId: "gone" }),
          button("to-broken", 60, {
            action: "open_layout",
            layoutId: "broken",
          }),
          button("text", 0),
        ]),
        layout("floor", [
          button("deeper", 0, { action: "open_layout", layoutId: "room" }),
          button("start-link", 20, {
            action: "open_layout",
            layoutId: "start",
          }),
        ]),
        layout("room", [
          button("own-back", 0, { action: "back" }),
          button("poster", 20, undefined, {
            type: "asset",
            primitive: null,
            assetId: "poster",
            variantId: "v",
          }),
        ]),
        { id: "broken", document: { schemaVersion: 9 } },
        layout("web-page", [
          button("frame", 0, undefined, {
            type: "widget",
            primitive: null,
            widgetId: "web",
          }),
        ]),
      ],
    },
  };
}

const item = (id: string, extra: Partial<RuntimeItem> = {}): RuntimeItem => ({
  id,
  kind: "image",
  src: `tcmedia://cap/${id}`,
  durationMs: 5_000,
  fitMode: "contain",
  audioEnabled: false,
  volume: 0,
  videoStartOffsetMs: null,
  videoEndOffsetMs: null,
  ...extra,
});

const START = item("root", {
  kind: "layout",
  src: "",
  durationMs: 20_000,
  layout: { layoutId: "start" },
});

function harness(options: { interaction?: boolean } = {}) {
  const clock = new ManualClock({ wallMs: T0 });
  const evidence: string[] = [];
  const errors: string[] = [];
  const sessions: InteractionSessionReportV1[] = [];
  let count = 0;
  const controller = new PlaybackController({
    clock,
    synchronizedPlayback: true,
    ...(options.interaction === false
      ? {}
      : { interaction: { sessionId: () => `s${++count}` } }),
    reports: {
      evidence: (_activation, kind, itemId, zoneId) =>
        evidence.push([kind, itemId, zoneId].filter(Boolean).join(":")),
      playbackError: (_activation, itemId, message) =>
        errors.push(`${itemId}:${message}`),
      presentationResult: () => undefined,
      websiteRecovered: () => undefined,
      interactionSession: (report) => sessions.push(report),
    },
  });
  let view: InteractionView | null = null;
  controller.onInteraction((next) => (view = next));
  const stage = () =>
    controller.state.mode === "playing" ? controller.state.stage : null;
  /** What the stage does: prepare, show, finish the transition. */
  const show = (wait = 300) => {
    const { mount } = stage()!;
    controller.surface({ type: "SURFACE_READY", mount });
    controller.settled(mount);
    clock.advance(wait);
  };
  const present = (
    items: RuntimeItem[] = [START],
    extra: Partial<PresentationMessage> = {},
  ) =>
    controller.present({
      type: "presentation",
      presentation: { state: "playing", items, generation: 1 },
      projection: projection(),
      ...extra,
    });
  const tap = (controlId: string) =>
    controller.interact({ type: "activate", controlId });
  return {
    clock,
    controller,
    evidence,
    errors,
    sessions,
    stage,
    show,
    present,
    tap,
    view: () => view,
    shown: () => stage()?.item.id,
  };
}

describe("visitor sessions", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
    h.present();
    h.show();
  });

  it("offers only the actions that can open a page", () => {
    expect(h.view()!.controls.map((control) => control.id)).toEqual([
      "to-floor",
      "to-tour",
      "to-broken",
    ]);
    expect(h.view()!.wayBack).toBeNull();
    expect(h.sessions).toEqual([]);
  });

  it("opens a page, goes back, and goes home", () => {
    h.tap("to-floor");
    const active = {
      activation: null,
      sessionId: "s1",
      state: "active",
      privateInput: false,
      maxSessionSeconds: 600,
    };
    const toFloor = { layoutId: "start", placementId: "to-floor", count: 1 };
    expect(h.sessions).toEqual([
      { ...active, away: false, pages: 1, actions: [] },
      { ...active, away: true, pages: 1, actions: [toFloor] },
    ]);
    expect(h.shown()).toBe("page:floor");
    h.show();
    // The page counts from the time that it shows.
    expect(h.sessions.at(-1)).toMatchObject({ away: true, pages: 2 });
    // The page has no control of its own that leaves it.
    expect(h.view()!.wayBack).toMatchObject({ back: false });
    h.tap("deeper");
    h.show();
    expect(h.shown()).toBe("page:room");
    expect(h.view()!.wayBack).toBeNull();
    h.tap("own-back");
    h.show();
    expect(h.shown()).toBe("page:floor");
    const evidence = h.evidence.length;
    h.controller.interact({ type: "home" });
    expect(h.sessions.at(-1)).toEqual({
      ...active,
      away: false,
      pages: 4,
      // The way back that the Player draws belongs to no Layout.
      actions: [
        toFloor,
        { layoutId: "floor", placementId: "deeper", count: 1 },
        { layoutId: "room", placementId: "own-back", count: 1 },
      ],
    });
    h.show();
    expect(h.shown()).toBe("root");
    // The host knows only now that the content of the activation shows again.
    expect(h.evidence.slice(evidence)).toContain("item-started:root");
  });

  it("counts an action that opened a page, not a touch or a second tap", () => {
    for (let visit = 0; visit < 2; visit++) {
      h.tap("to-floor");
      h.tap("to-floor");
      h.controller.interact({ type: "touch" });
      h.show();
      h.controller.interact({ type: "home" });
      h.show();
    }
    h.clock.advance(60_000);
    expect(h.sessions.at(-1)).toEqual({
      activation: null,
      sessionId: "s1",
      state: "ended",
      reason: "idle_timeout",
      away: false,
      pages: 5,
      actions: [{ layoutId: "start", placementId: "to-floor", count: 2 }],
    });
  });

  it("treats a link to the start page as Home", () => {
    h.tap("to-floor");
    h.show();
    h.tap("start-link");
    h.show();
    expect(h.shown()).toBe("root");
    expect(h.view()!.wayBack).toBeNull();
  });

  it("ignores input while a page changes and for a moment after", () => {
    h.tap("to-floor");
    h.controller.interact({ type: "home" });
    expect(h.shown()).toBe("page:floor");
    h.show(299);
    h.tap("deeper");
    expect(h.shown()).toBe("page:floor");
    h.clock.advance(1);
    h.tap("deeper");
    expect(h.shown()).toBe("page:room");
  });

  it("does not start a session before the start page is ready", () => {
    h.present();
    h.tap("to-floor");
    expect(h.sessions).toEqual([]);
    h.show(299);
    h.tap("to-floor");
    expect(h.sessions).toEqual([]);
  });

  it("warns, then ends an unused session and shows the start page again", () => {
    h.tap("to-floor");
    h.show(0);
    h.clock.advance(49_999);
    expect(h.view()!.warningSeconds).toBeNull();
    h.clock.advance(1);
    expect(h.view()!.warningSeconds).toBe(10);
    h.clock.advance(3_000);
    expect(h.view()!.warningSeconds).toBe(7);
    h.clock.advance(7_000);
    expect(h.sessions.at(-1)).toMatchObject({
      sessionId: "s1",
      state: "ended",
      reason: "idle_timeout",
    });
    expect(h.shown()).toBe("root");
    expect(h.stage()!.phase).toBe("preparing");
    h.show();
    h.tap("to-floor");
    expect(h.sessions.at(-1)).toMatchObject({
      sessionId: "s2",
      state: "active",
    });
  });

  it("uses a touch during the warning only to stay", () => {
    h.tap("to-floor");
    h.show(0);
    h.clock.advance(52_000);
    h.tap("deeper");
    expect(h.view()!.warningSeconds).toBeNull();
    expect(h.shown()).toBe("page:floor");
    h.tap("deeper");
    expect(h.shown()).toBe("page:room");
  });

  it("ends at the maximum length with continuous input", () => {
    h.controller.interact({ type: "touch" });
    for (let second = 0; second < 599; second++) {
      h.clock.advance(1_000);
      h.controller.interact({ type: "touch" });
    }
    expect(h.sessions).toHaveLength(1);
    h.clock.advance(1_000);
    expect(h.sessions.at(-1)).toMatchObject({ reason: "session_limit" });
  });

  it("plays an opened Playlist one time, without the idle limit", () => {
    h.tap("to-tour");
    expect(h.shown()).toBe("item-clip-a");
    h.show(0);
    expect(h.view()!.wayBack).toMatchObject({ back: false });
    h.clock.advance(5_000);
    expect(h.shown()).toBe("item-clip-b");
    h.show(0);
    expect(h.sessions.at(-1)).toMatchObject({ away: true, pages: 2 });
    h.clock.advance(5_000);
    h.clock.advance(1);
    expect(h.shown()).toBe("root");
    h.show();
    expect(h.sessions.at(-1)).toMatchObject({
      state: "active",
      away: false,
      pages: 2,
    });
    expect(h.controller.describe()).toMatchObject({
      interaction: { active: true, depth: 1 },
    });
  });

  it("shows the message for a later Playlist item that does not prepare", () => {
    h.tap("to-tour");
    h.show(0);
    h.clock.advance(5_000);
    expect(h.shown()).toBe("item-clip-b");
    h.clock.advance(PAGE_PREPARE_LIMIT_MS - 1);
    expect(h.view()!.problem).toBe(false);
    h.clock.advance(1);
    expect(h.view()).toMatchObject({ problem: true, wayBack: { back: false } });
    // It still replaces the message when it is ready.
    h.show();
    expect(h.view()!.problem).toBe(false);
  });

  it("gives a Playlist item that failed late the full idle time", () => {
    h.present([START], {
      projection: projection([
        image("clip-a", { durationMs: 90_000 }),
        image("clip-b"),
      ]),
    });
    h.show();
    h.tap("to-tour");
    h.show(0);
    h.clock.advance(90_000);
    h.clock.advance(PAGE_PREPARE_LIMIT_MS);
    expect(h.view()).toMatchObject({ problem: true, warningSeconds: null });
    h.clock.advance(60_000);
    expect(h.sessions.at(-1)).toMatchObject({ reason: "idle_timeout" });
  });

  it("keeps space for Home beside web content in an opened Playlist", () => {
    h.present([START], {
      projection: projection([
        { ...image("web-page"), assetType: "layout", layoutId: "web-page" },
      ]),
    });
    h.show();
    h.tap("to-tour");
    h.show();
    expect(h.view()).toMatchObject({
      remoteWeb: true,
      controls: [],
      wayBack: { back: false },
    });
  });

  it("ends when an item without media is no longer available", () => {
    const notice = (id: string, extra = {}) => ({
      ...image("notice", { durationMs: 120_000, ...extra }),
      id,
      assetType: "widget",
    });
    h.present([START], {
      projection: projection([
        notice("first", { expiresAt: iso(T0 + 45_000) }),
        notice("second"),
      ]),
    });
    h.show();
    h.tap("to-tour");
    h.show();
    expect(h.shown()).toBe("first");
    h.clock.advance(60_000);
    expect(h.sessions.at(-1)).toMatchObject({ reason: "content_ended" });
    expect(h.shown()).toBe("root");
  });

  it("shows the message for a Playlist that cannot play, and does not wait", () => {
    h.tap("to-tour");
    for (let index = 0; index < 2; index++) {
      const { mount } = h.stage()!;
      h.controller.surface({ type: "SURFACE_FAILED", mount, message: "x" });
      h.clock.advance(1_001);
    }
    expect(h.view()).toMatchObject({
      problem: true,
      wayBack: { back: false },
    });
    expect(h.errors).toEqual([]);
    h.clock.advance(60_000);
    // The start page is the only one that the visitor saw.
    expect(h.sessions.at(-1)).toMatchObject({
      reason: "idle_timeout",
      pages: 1,
    });
    expect(h.shown()).toBe("root");
  });

  it("shows a message with Home for a page that cannot show", () => {
    h.tap("to-broken");
    expect(h.view()).toMatchObject({
      problem: true,
      controls: [],
      wayBack: { back: false },
    });
    // The host is not told that its own presentation failed.
    expect(h.errors).toEqual([]);
    expect(h.sessions.at(-1)).toMatchObject({ away: true, pages: 1 });
    h.clock.advance(300);
    h.controller.interact({ type: "home" });
    expect(h.view()!.problem).toBe(false);
    h.show();
    expect(h.shown()).toBe("root");
  });

  it("gives a way back from a page that stays in preparation", () => {
    h.tap("to-floor");
    h.clock.advance(PAGE_PREPARE_LIMIT_MS);
    expect(h.view()).toMatchObject({ problem: true, wayBack: { back: false } });
    expect(h.sessions.at(-1)).toMatchObject({ pages: 1 });
    h.show();
    expect(h.view()!.problem).toBe(false);
    expect(h.sessions.at(-1)).toMatchObject({ pages: 2 });
  });

  it("reports the root item as playing while a linked page plays", () => {
    h.evidence.length = 0;
    h.tap("to-floor");
    expect(h.evidence).toEqual([]);
    h.show();
    const zones = ["to-floor", "to-tour", "to-gone", "to-broken", "text"];
    const report = [
      "layout-alive:root",
      ...zones.map((zone) => `layout-zone-rendered:root:${zone}`),
    ].sort();
    expect([...h.evidence].sort()).toEqual(report);
    h.evidence.length = 0;
    h.clock.advance(30_000);
    expect([...h.evidence].sort()).toEqual(report);
  });

  it("ends when the content that shows is no longer valid", () => {
    h.tap("to-floor");
    h.show();
    h.tap("deeper");
    h.show();
    // Input keeps the session, but the poster on this page expires.
    for (let elapsed = 0; elapsed < 150_000; elapsed += 10_000) {
      h.clock.advance(10_000);
      h.controller.interact({ type: "touch" });
      if (h.sessions.at(-1)!.state === "ended") break;
    }
    expect(h.sessions.at(-1)).toMatchObject({ reason: "content_ended" });
    expect(h.shown()).toBe("root");
  });

  it("gives way to a new host presentation at once", () => {
    h.tap("to-floor");
    h.show();
    h.present([item("alert")]);
    expect(h.sessions.at(-1)).toMatchObject({ reason: "replaced" });
    expect(h.shown()).toBe("alert");
    expect(h.view()).toBeNull();
    const reports = h.sessions.length;
    h.controller.interact({ type: "home" });
    expect(h.sessions).toHaveLength(reports);
  });

  it("ends for a retry or a skip command", () => {
    h.tap("to-floor");
    h.show();
    h.controller.retry();
    expect(h.sessions.at(-1)).toMatchObject({ reason: "command" });
    expect(h.shown()).toBe("root");
  });
});

it("starts and ends each session of an eight-hour day", () => {
  const h = harness();
  h.present();
  h.show();
  const end = h.clock.monotonicNow() + 8 * 3_600_000;
  let visitors = 0;
  while (h.clock.monotonicNow() < end) {
    visitors += 1;
    for (const control of ["to-floor", "deeper", "own-back", "start-link"]) {
      h.tap(control);
      h.show();
      h.clock.advance(4_000);
    }
    expect(h.shown()).toBe("root");
    h.clock.advance(60_000);
    h.show();
  }
  expect(visitors).toBeGreaterThan(300);
  const ended = h.sessions.filter((report) => report.state === "ended");
  expect(ended).toHaveLength(visitors);
  expect(new Set(h.sessions.map((report) => report.sessionId)).size).toBe(
    visitors,
  );
  // Nothing of one visitor is in the report of the next.
  for (const report of ended)
    expect(report).toEqual({ ...ended[0], sessionId: report.sessionId });
  expect(h.errors).toEqual([]);
});

describe("an interactive Layout in a Playlist", () => {
  const items = [item("before"), START, item("after")];

  it("holds its item during a session, then continues the Playlist", () => {
    const h = harness();
    h.present(items);
    h.show(0);
    expect(h.view()).toBeNull();
    h.clock.advance(5_000);
    expect(h.shown()).toBe("root");
    h.show();
    h.controller.interact({ type: "touch" });
    h.clock.advance(40_000);
    expect(h.shown()).toBe("root");
    h.tap("to-floor");
    h.show(0);
    h.clock.advance(60_000);
    expect(h.sessions.at(-1)).toMatchObject({ reason: "idle_timeout" });
    expect(h.shown()).toBe("root");
    h.show(0);
    h.clock.advance(20_001);
    expect(h.shown()).toBe("after");
    h.show(0);
    h.clock.advance(5_001);
    expect(h.shown()).toBe("before");
  });

  it("moves on without a session", () => {
    const h = harness();
    h.present(items);
    h.show(0);
    h.clock.advance(5_000);
    h.show(0);
    h.clock.advance(20_001);
    expect(h.shown()).toBe("after");
    expect(h.view()).toBeNull();
  });
});

describe("an attract loop", () => {
  const poster = { ...START, id: "poster-page" };
  const loop = (startLayoutId: string, items = [item("one"), poster]) => {
    const h = harness();
    h.present(items, {
      presentation: {
        state: "playing",
        items,
        generation: 1,
        interaction: { startLayoutId },
      },
    });
    return h;
  };

  it("opens the start page from any input, and starts nothing on it", () => {
    const h = loop("floor");
    h.controller.interact({ type: "touch" });
    expect(h.sessions).toEqual([]);
    h.show();
    expect(h.view()).toMatchObject({
      attract: true,
      controls: [],
      wayBack: null,
    });
    h.controller.interact({ type: "touch" });
    // The item that the visitor left is not on screen from the first report.
    expect(h.sessions).toMatchObject([
      { state: "active", away: true, pages: 0, actions: [] },
    ]);
    expect(h.shown()).toBe("page:floor");
    h.tap("deeper");
    expect(h.shown()).toBe("page:floor");
    h.show();
    expect(h.view()).toMatchObject({ attract: false, wayBack: null });
    expect(h.view()!.controls.map((control) => control.id)).toEqual([
      "deeper",
      "start-link",
    ]);
  });

  it("goes Home to the start page, and ends on the loop", () => {
    const h = loop("floor");
    h.show(0);
    h.clock.advance(5_000);
    h.show();
    // The item is a Layout with controls of its own. The loop overrides them.
    expect(h.view()).toMatchObject({ attract: true, controls: [] });
    h.tap("to-tour");
    h.show();
    expect(h.shown()).toBe("page:floor");
    h.tap("deeper");
    h.show();
    h.controller.interact({ type: "home" });
    h.show(0);
    expect(h.shown()).toBe("page:floor");
    h.evidence.length = 0;
    h.clock.advance(60_000);
    expect(h.sessions.at(-1)).toMatchObject({ reason: "idle_timeout" });
    // Playback continues from the item that the visitor interrupted.
    expect(h.shown()).toBe("poster-page");
    h.show(0);
    h.clock.advance(20_001);
    expect(h.shown()).toBe("one");
  });

  it("reports the interrupted item as playing", () => {
    const h = loop("floor");
    h.show();
    h.evidence.length = 0;
    h.controller.interact({ type: "touch" });
    h.show();
    expect(h.evidence).toEqual(["image-shown:one"]);
  });

  it("stays a plain Playlist when the start page cannot show", () => {
    for (const start of ["gone", "broken"]) {
      // The second item is a Layout with actions of its own.
      for (const first of [item("one"), poster]) {
        const h = loop(start, [first]);
        h.show();
        expect(h.view()).toBeNull();
        h.controller.interact({ type: "touch" });
        h.tap("to-floor");
        expect(h.sessions).toEqual([]);
        expect(h.shown()).toBe(first.id);
      }
    }
  });

  it("returns to the loop when the start page does not appear", () => {
    const h = loop("floor");
    h.show();
    h.controller.interact({ type: "touch" });
    h.clock.advance(PAGE_PREPARE_LIMIT_MS);
    expect(h.sessions.at(-1)).toMatchObject({
      reason: "content_ended",
      pages: 0,
    });
    expect(h.shown()).toBe("one");
  });
});

it("draws the way back in the corner of the page, or of the start page", () => {
  const h = harness();
  const context = projection();
  const layouts = context.manifest["layouts"] as ReturnType<typeof layout>[];
  layouts[0]!.document.interaction = { wayBack: "top_right" };
  h.present([START], { projection: context });
  h.show();
  h.tap("to-floor");
  h.show();
  expect(h.view()!.wayBack).toEqual({ back: false, corner: "top_right" });
  layouts[1]!.document.interaction = { wayBack: "bottom_right" };
  h.present([START], { projection: context });
  h.show();
  h.tap("to-floor");
  h.show();
  expect(h.view()!.wayBack).toEqual({ back: false, corner: "bottom_right" });
});

describe("display-only screens", () => {
  it("ignores input when the host does not support it", () => {
    const h = harness({ interaction: false });
    h.present();
    h.show();
    expect(h.view()).toBeNull();
    h.tap("to-floor");
    expect(h.shown()).toBe("root");
    expect(h.sessions).toEqual([]);
  });

  it("ignores input on a synchronized screen", () => {
    const h = harness();
    h.controller.present({
      type: "presentation",
      presentation: {
        state: "playing",
        items: [START],
        generation: 1,
        synchronized: true,
      },
      timing: {
        groupId: "g",
        anchorMs: T0,
        durationsMs: [20_000],
        clockOffsetMs: 0,
      },
      projection: projection(),
    });
    h.show();
    expect(h.view()).toBeNull();
  });
});

describe("Widgets that a visitor can use", () => {
  const PEOPLE = "people";
  const widget = (id: string, interaction?: object) => ({
    assetId: id,
    name: id,
    provider: "list",
    revisionId: "r",
    configuration: {},
    presentation: {
      schemaVersion: 3,
      kind: "component",
      component: {
        type: "tilecast.list",
        version: 1,
        config: { dataSourceId: PEOPLE },
        dataSources: [PEOPLE],
        media: [],
        empty: "render",
        ...(interaction ? { interaction } : {}),
      },
    },
  });
  const text = (id: string, extra = {}) => ({
    ...button(id, 40),
    primitive: {
      kind: "text",
      binding: { dataSourceId: PEOPLE, field: "name", ...extra },
    },
  });
  const list = (id: string, extra = {}) => ({
    ...button(id, 0),
    type: "widget",
    primitive: null,
    widgetId: "list",
    ...extra,
  });
  const select = { action: "open_record", layoutId: "person" };

  function context({
    expiresAt,
    input = ["select", "scroll"],
  }: {
    expiresAt?: string;
    input?: string[];
  } = {}): ProjectionContextV1 {
    const base = projection();
    return {
      ...base,
      manifest: {
        ...base.manifest,
        widgets: [widget("list", { input, events: ["select"] })],
        dataSources: [
          {
            id: PEOPLE,
            provider: "csv",
            configuration: {},
            dataDocument: {
              schemaVersion: 1,
              datasets: [
                {
                  id: "records",
                  kind: "records",
                  cache: {
                    usingCachedData: false,
                    unavailable: false,
                    ...(expiresAt ? { upstreamExpiry: expiresAt } : {}),
                  },
                  fields: [{ key: "name", label: "Name", type: "text" }],
                  records: ["Ada", "Grace"].map((name, index) => ({
                    id: `p${index + 1}`,
                    values: { name: { kind: "text", text: name } },
                  })),
                },
              ],
            },
          },
        ],
        layouts: [
          layout("start", [
            list("people", {
              widgetInput: {
                label: "Staff",
                on: {
                  select,
                  // The Widget does not declare this one.
                  swipe: { action: "home" },
                },
              },
            }),
            list("plain"),
          ]),
          layout(
            "person",
            [
              text("name", { record: "selected" }),
              text("first"),
              list("one", { record: "selected" }),
              list("others", {
                widgetInput: { label: "Others", on: { select } },
              }),
              button("own-home", 80, { action: "home" }),
              button("own-start", 120, {
                action: "open_layout",
                layoutId: "start",
              }),
            ],
            { record: { dataSourceId: PEOPLE } },
          ),
        ],
      },
    };
  }

  const open = (options: Parameters<typeof context>[0] = {}) => {
    const h = harness();
    h.present([START], { projection: context(options) });
    h.show();
    return h;
  };
  const touch = (h: ReturnType<typeof harness>, controlId = "people") =>
    h.controller.interact({ type: "widget", controlId, selects: true });
  const answer = (
    h: ReturnType<typeof harness>,
    recordId: string | undefined,
    { controlId = "people", event = "select" } = {},
  ) =>
    h.controller.widgetMessage(h.stage()!.mount, controlId, {
      type: "action",
      event,
      ...(recordId === undefined ? {} : { recordId }),
    });
  const zones = (h: ReturnType<typeof harness>) =>
    (
      h.stage()!.item.layout as unknown as {
        zones: { id: string; [key: string]: unknown }[];
      }
    ).zones;
  const zone = (h: ReturnType<typeof harness>, id: string) =>
    zones(h).find((entry) => entry.id === id)!;

  it("offers only the declared input that the author turned on", () => {
    const h = open();
    expect(h.view()!.controls).toMatchObject([
      { id: "people", label: "Staff", widget: { scroll: true } },
    ]);
    expect(zone(h, "people")["widgetInput"]).toEqual({
      label: "Staff",
      input: ["select", "scroll"],
      on: { select },
    });
    expect(zone(h, "plain")).not.toHaveProperty("widgetInput");
  });

  it("opens the details page of the selected record", () => {
    const h = open();
    expect(touch(h)).toBe(true);
    answer(h, "p2");
    h.show();
    const text = (id: string) => JSON.stringify(zone(h, id)["render"]);
    expect(text("name")).toContain("Grace");
    // Only the placements that ask for the selected record change.
    expect(text("first")).toContain("Ada");
    const records = (id: string) =>
      (
        zone(h, id)["component"] as {
          documents: Record<
            string,
            { datasets: { records: { id: string }[] }[] }
          >;
        }
      ).documents[PEOPLE]!.datasets[0]!.records.map((record) => record.id);
    expect(records("one")).toEqual(["p2"]);
    expect(records("others")).toEqual(["p1", "p2"]);
    // The next record is another page, and Back returns to this one.
    touch(h, "others");
    answer(h, "p1", { controlId: "others" });
    h.show();
    expect(text("name")).toContain("Ada");
    h.controller.interact({ type: "back" });
    h.show();
    expect(text("name")).toContain("Grace");
    expect(h.sessions.at(-1)).toMatchObject({
      actions: [
        { layoutId: "start", placementId: "people", count: 1 },
        { layoutId: "person", placementId: "others", count: 1 },
      ],
    });
    expect(JSON.stringify(h.sessions)).not.toMatch(/p1|p2|Ada|Grace/);
  });

  it("does nothing for a hostile Widget", () => {
    const h = open();
    const { mount } = h.stage()!;
    // No visitor: an answer cannot start a session.
    answer(h, "p1");
    expect(h.sessions).toEqual([]);

    touch(h);
    for (const attempt of [
      () => answer(h, "nobody"),
      () => answer(h, undefined),
      () => answer(h, "p1", { event: "swipe" }),
      () => answer(h, "p1", { event: "constructor" }),
      () => answer(h, "p1", { controlId: "plain" }),
      () =>
        h.controller.widgetMessage(mount - 1, "people", {
          type: "action",
          event: "select",
          recordId: "p1",
        }),
    ]) {
      touch(h);
      attempt();
      expect(h.stage()!.mount).toBe(mount);
    }
    // Too late, and then a second answer to the same tap.
    touch(h);
    h.clock.advance(1_001);
    answer(h, "p1");
    expect(h.stage()!.mount).toBe(mount);

    // Its messages do not keep the session alive.
    for (let second = 0; second < 70; second += 1) {
      h.controller.widgetMessage(mount, "people", {
        type: "view",
        view: { second },
      });
      answer(h, "p1");
      h.clock.advance(1_000);
    }
    expect(h.sessions.at(-1)).toMatchObject({
      state: "ended",
      reason: "idle_timeout",
    });
  });

  it("gives a Widget its view again on the way back, and only then", () => {
    const h = open();
    const keep = (view: unknown) =>
      h.controller.widgetMessage(h.stage()!.mount, "people", {
        type: "view",
        view,
      });
    expect(h.controller.widgetView("people")).toBeUndefined();
    touch(h);
    keep({ top: 400 });
    answer(h, "p1");
    // The page that leaves cannot write to the next one.
    keep({ top: 0 });
    h.show();
    expect(h.controller.widgetView("people")).toBeUndefined();
    // Home would lose the place, so there is a way back that keeps it.
    expect(h.view()!.wayBack).toMatchObject({ back: true });
    h.controller.interact({ type: "back" });
    expect(h.controller.widgetView("people")).toEqual({ top: 400 });
    h.show();
    touch(h);
    answer(h, "p1");
    h.show();
    h.controller.interact({ type: "home" });
    expect(h.controller.widgetView("people")).toBeUndefined();
    h.show();
    touch(h);
    keep({ top: 9 });
    h.clock.advance(60_000);
    expect(h.sessions.at(-1)).toMatchObject({ state: "ended" });
    expect(h.controller.widgetView("people")).toBeUndefined();
  });

  it("forgets the view when an authored button goes to the start page", () => {
    for (const control of ["own-home", "own-start"]) {
      const h = open();
      touch(h);
      h.controller.widgetMessage(h.stage()!.mount, "people", {
        type: "view",
        view: { top: 400 },
      });
      answer(h, "p1");
      h.show();
      h.tap(control);
      h.show();
      expect(h.shown()).toBe("root");
      expect(h.controller.widgetView("people")).toBeUndefined();
    }
  });

  it("keeps each view with its page when the history is full", () => {
    const h = open();
    touch(h);
    answer(h, "p1");
    h.show();
    for (let page = 0; page < INTERACTION_HISTORY_LIMIT + 4; page += 1) {
      expect(h.controller.widgetView("others")).toBeUndefined();
      touch(h, "others");
      h.controller.widgetMessage(h.stage()!.mount, "others", {
        type: "view",
        view: { page },
      });
      answer(h, page % 2 ? "p1" : "p2", { controlId: "others" });
      h.show();
    }
    for (let page = INTERACTION_HISTORY_LIMIT + 3; page > 6; page -= 1) {
      h.controller.interact({ type: "back" });
      h.show();
      expect(h.controller.widgetView("others")).toEqual({ page });
    }
  });

  it("closes the details page when its data expires", () => {
    const h = open({ expiresAt: iso(T0 + 30_000) });
    touch(h);
    answer(h, "p1");
    h.show();
    h.clock.advance(40_000);
    expect(h.sessions.at(-1)).toMatchObject({
      state: "ended",
      reason: "content_ended",
    });
  });

  it.each([
    ["a Display Group", { synchronized: true }],
    ["an attract loop", { interaction: { startLayoutId: "start" } }],
  ])("is display-only in %s", (_name, extra) => {
    const h = harness();
    h.controller.present({
      type: "presentation",
      presentation: {
        state: "playing",
        items: [START],
        generation: 1,
        ...extra,
      },
      projection: context(),
    });
    expect(zone(h, "people")).not.toHaveProperty("widgetInput");
  });

  describe("the keyboard", () => {
    const typing = () => {
      const h = open({ input: ["select", "text"] });
      const ask = (y = 5, controlId = "people") =>
        h.controller.widgetMessage(h.stage()!.mount, controlId, {
          type: "text",
          value: "gr",
          label: "Staff",
          y,
        });
      return { ...h, h, ask };
    };

    it("opens after a tap, on the other half of the screen", () => {
      const { h, ask } = typing();
      ask();
      expect(h.view()!.keyboard).toBeNull();
      touch(h);
      ask();
      expect(h.view()!.keyboard).toMatchObject({
        controlId: "people",
        label: "Staff",
        value: "gr",
        dock: "bottom",
      });
      const { id } = h.view()!.keyboard!;
      // One tap opens it once.
      ask(80);
      expect(h.view()!.keyboard!.id).toBe(id);
      touch(h);
      ask(80);
      expect(h.view()!.keyboard).toMatchObject({ dock: "top" });
      expect(h.view()!.keyboard!.id).not.toBe(id);
    });

    it("tells the host about the text before and after it shows", () => {
      const { h, ask } = typing();
      const privateInput = () => {
        const last = h.sessions.at(-1)!;
        return last.state === "active" && last.privateInput;
      };
      touch(h);
      expect(privateInput()).toBe(false);
      ask();
      expect(privateInput()).toBe(true);
      expect(JSON.stringify(h.sessions)).not.toContain('"gr"');
      expect(JSON.stringify(h.controller.describe())).not.toContain('"gr"');
      h.controller.interact({ type: "close_keyboard", empty: true });
      expect(h.view()!.keyboard).toBeNull();
      expect(privateInput()).toBe(false);
      // It also closes with the page.
      touch(h);
      ask();
      touch(h);
      answer(h, "p1");
      expect(h.view()!.keyboard).toBeNull();
      expect(privateInput()).toBe(false);
    });

    it("protects the page while a closed field keeps its text", () => {
      const { h, ask } = typing();
      const privateInput = () => {
        const last = h.sessions.at(-1)!;
        return last.state === "active" && last.privateInput;
      };
      touch(h);
      ask();
      h.controller.interact({ type: "close_keyboard", empty: false });
      expect(h.view()!.keyboard).toBeNull();
      expect(privateInput()).toBe(true);
      touch(h);
      answer(h, "p1");
      h.show();
      expect(privateInput()).toBe(false);
      // Back restores the search.
      h.controller.interact({ type: "back" });
      expect(privateInput()).toBe(true);
      h.show();
      touch(h);
      ask();
      h.controller.interact({ type: "close_keyboard", empty: true });
      expect(privateInput()).toBe(false);
    });

    it("closes with the session", () => {
      const { h, ask } = typing();
      touch(h);
      ask();
      h.clock.advance(61_000);
      expect(h.sessions.at(-1)).toMatchObject({ state: "ended" });
      h.show();
      expect(h.view()!.keyboard).toBeNull();
    });

    it("does not open for a Widget without a text field", () => {
      const h = open();
      touch(h);
      h.controller.widgetMessage(h.stage()!.mount, "people", {
        type: "text",
        value: "",
        label: "Staff",
        y: 0,
      });
      expect(h.view()!.keyboard).toBeNull();
    });
  });
});
