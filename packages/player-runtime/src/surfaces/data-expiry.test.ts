// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ManualClock } from "../clock/scheduler";
import type {
  ProjectionContextV1,
  RuntimeCapabilitiesV1,
  RuntimeItem,
  RuntimePresentation,
} from "../host/contract";
import { PlaybackController } from "../engine/controller";
import { Stage } from "./stage";
import { settle } from "./test-support/fake-media";

const T0 = Date.UTC(2026, 8, 1, 12);
const iso = (ms: number) => new Date(ms).toISOString();

const text = (id: string, dataset: string | null) => ({
  assetId: id,
  name: id,
  provider: "text",
  presentation: {
    schemaVersion: 1,
    kind: "native",
    requiredCapabilities: {},
    native: {
      root: {
        type: "text",
        binding: dataset
          ? { source: "dataset", dataset, path: "name", fallback: "No data" }
          : { source: "literal", value: "Fixed" },
      },
    },
  },
});

function context(
  expiresAt: number | null,
  clockOffsetMs = 0,
): ProjectionContextV1 {
  return {
    schema: 1,
    clockOffsetMs,
    media: [],
    manifest: {
      assets: [],
      playlists: [],
      widgets: [text("feed-widget", "feed"), text("fixed-widget", null)],
      layouts: [
        {
          id: "layout",
          document: {
            schemaVersion: 2,
            canvas: { width: 100, height: 100, backgroundColor: "#000000" },
            placements: [
              {
                id: "zone",
                type: "widget",
                widgetId: "feed-widget",
                x: 0,
                y: 0,
                width: 100,
                height: 100,
                layer: 0,
                opacity: 1,
                visible: true,
              },
            ],
          },
        },
      ],
      dataSources: [
        {
          id: "feed",
          name: "Feed",
          provider: "example.plugin.status",
          configVersion: 1,
          dataDocument: {
            schemaVersion: 1,
            datasets: [
              {
                id: "status",
                kind: "records",
                fields: [{ key: "name", label: "Name", type: "text" }],
                records: [
                  {
                    id: "a",
                    values: { name: { kind: "text", text: "Secret" } },
                  },
                ],
                cache: {
                  cachedAt: iso(T0 - 1_000),
                  staleAt: iso(T0 - 500),
                  ...(expiresAt === null
                    ? {}
                    : { upstreamExpiry: iso(expiresAt) }),
                },
              },
            ],
          },
        },
      ],
    },
  };
}

const item = (
  id: string,
  kind: RuntimeItem["kind"],
  extra: Partial<RuntimeItem>,
): RuntimeItem => ({
  id,
  kind,
  src: "",
  durationMs: null,
  fitMode: "contain",
  transition: "none",
  audioEnabled: false,
  volume: 0,
  videoStartOffsetMs: null,
  videoEndOffsetMs: null,
  ...extra,
});
const feed = item("feed", "widget", {
  widget: { widgetAssetId: "feed-widget" } as never,
});
const fixed = item("fixed", "widget", {
  widget: { widgetAssetId: "fixed-widget" } as never,
});
const layout = item("layout", "layout", {
  layout: { layoutId: "layout" } as never,
});

const running: { stop(): void }[] = [];
afterEach(() => {
  for (const h of running.splice(0)) h.stop();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function player() {
  const clock = new ManualClock({ wallMs: T0 });
  const controller = new PlaybackController({
    clock,
    synchronizedPlayback: false,
    reports: {
      evidence: () => {},
      playbackError: () => {},
      presentationResult: () => {},
      websiteRecovered: () => {},
    },
  });
  const a = document.createElement("div");
  const b = document.createElement("div");
  document.body.replaceChildren(a, b);
  const stage = new Stage(a, b, {
    clock,
    capabilities: {} as RuntimeCapabilitiesV1,
    send: (event) => controller.surface(event),
    animationScale: 0,
  });
  controller.subscribe((view) => {
    if (view.mode === "playing") stage.update(view.stage);
    else if (view.mode !== "waiting") stage.clear();
  });
  controller.onExpired((current) => stage.expire(current));
  running.push({
    stop: () => {
      stage.clear();
      controller.stop();
    },
  });
  const present = (items: RuntimeItem[], projection: ProjectionContextV1) =>
    controller.present({
      type: "presentation",
      presentation: {
        state: "playing",
        items,
        generation: 1,
      } as RuntimePresentation,
      projection,
    });
  return { clock, controller, present, shown: () => document.body.textContent };
}

it.each([
  ["a Widget", feed],
  ["a Layout zone", layout],
])("removes expired values from %s at the exact boundary", async (_, root) => {
  const h = player();
  // Between two projection ticks, so only the expiry itself can act.
  h.present([root], context(T0 + 40_000));
  await settle();
  expect(h.shown()).toContain("Secret");
  h.clock.advance(39_999);
  await settle();
  expect(h.shown()).toContain("Secret");
  h.clock.advance(1);
  // At once: the outgoing surface is not kept while the next one prepares.
  expect(h.shown()).not.toContain("Secret");
  await settle();
  expect(h.shown()).not.toContain("Secret");
  h.clock.advance(120_000);
  await settle();
  expect(h.shown()).not.toContain("Secret");
});

it("does not show expired values after a restart or a later activation", async () => {
  for (let run = 0; run < 2; run += 1) {
    const h = player();
    h.clock.stepWall(60_000);
    h.present([feed], context(T0 + 40_000));
    await settle();
    expect(h.shown()).not.toContain("Secret");
    h.present([layout], context(T0 + 40_000));
    await settle();
    expect(h.shown()).not.toContain("Secret");
  }
});

it("judges the expiry on the corrected clock", async () => {
  const h = player();
  h.present([feed], context(T0 + 40_000, 30_000));
  await settle();
  h.clock.advance(9_999);
  await settle();
  expect(h.shown()).toContain("Secret");
  h.clock.advance(1);
  await settle();
  expect(h.shown()).not.toContain("Secret");
});

it("keeps expired values hidden when the clock is corrected backward", async () => {
  const h = player();
  h.present([feed], context(T0 + 40_000));
  await settle();
  h.clock.advance(40_000);
  await settle();
  expect(h.shown()).not.toContain("Secret");
  // Well before the expiry, across several projection ticks.
  h.clock.stepWall(-120_000);
  h.clock.advance(60_000);
  await settle();
  expect(h.shown()).not.toContain("Secret");
  // Presenting the same publication again keeps it expired too.
  h.present([feed], context(T0 + 40_000, -150_000));
  await settle();
  expect(h.shown()).not.toContain("Secret");
});

it("leaves content without an expiry alone, also when it is stale", async () => {
  const h = player();
  h.present([feed], context(null));
  await settle();
  h.clock.advance(7 * 86_400_000);
  await settle();
  expect(h.shown()).toContain("Secret");
});

it("does not interrupt an item on screen that carries no expired data", async () => {
  const h = player();
  h.present([{ ...fixed, durationMs: 600_000 }, feed], context(T0 + 40_000));
  await settle();
  h.clock.advance(40_000);
  expect(h.shown()).toContain("Fixed");
});

it("releases an outgoing surface whose data expires while its replacement loads", async () => {
  const h = player();
  h.present([feed], context(T0 + 40_000));
  await settle();
  // jsdom never loads the image, so the previous surface stays on screen.
  h.present([item("image", "image", { src: "tcmedia://cap/x" })], {
    schema: 1,
    clockOffsetMs: 0,
    media: [],
    manifest: { assets: [], playlists: [] },
  });
  await settle();
  expect(h.shown()).toContain("Secret");
  h.clock.advance(40_000);
  await settle();
  expect(h.shown()).not.toContain("Secret");
});

it("finds an expiry that a corrected wall clock already passed", async () => {
  const h = player();
  h.present([feed], context(T0 + 86_400_000));
  await settle();
  h.clock.stepWall(2 * 86_400_000);
  h.clock.advance(30_000);
  await settle();
  expect(h.shown()).not.toContain("Secret");
});
