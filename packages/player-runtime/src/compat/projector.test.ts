/*
 * Widget and layout references projected inside the runtime: the reference
 * projection code runs at the host-corrected clock, media is addressed only
 * through the host's alias table, and a presentation the runtime cannot
 * project is rejected instead of shown partially. (Ported from the WPE
 * bridge's projection test when projection moved into the runtime.)
 */
import { describe, expect, it } from "vitest";
import { ManualClock } from "../clock/scheduler";
import type {
  PresentationResultV1,
  ProjectionContextV1,
  RuntimeItem,
  RuntimePresentation,
} from "../host/contract";
import { PlaybackController } from "../engine/controller";
import { createProjector } from "./projector";

const ASSET = "844f4a48-a47c-4fbd-8a84-f8d61cc64b6a";
const VARIANT = "46784d73-3daf-45cf-8ff0-7cb4a3d12852";
const WIDGET = "0c3e1d2f-7a55-4b1e-9c33-6f0d2e8a4b91";
const LAYOUT = "5e2b86f4-4d49-4a8e-b0a4-2b5c1c9f7d10";
const CAP = "tcmedia://cap/" + "a".repeat(64);

const widget = {
  assetId: WIDGET,
  name: "Greeting",
  provider: "text",
  presentation: {
    schemaVersion: 1,
    kind: "native",
    requiredCapabilities: { "content.text": 1 },
    native: {
      root: {
        type: "text",
        binding: { source: "literal", value: "Welcome to Edge" },
      },
    },
  },
};

const manifest = {
  assets: [
    {
      assetId: ASSET,
      variantId: VARIANT,
      mimeType: "image/png",
      sha256: "0".repeat(64),
      fileSize: 68,
      downloadPath: `/api/v1/player/assets/${ASSET}/variants/${VARIANT}`,
    },
  ],
  playlists: [],
  widgets: [widget],
  dataSources: [],
  layouts: [
    {
      id: LAYOUT,
      document: {
        schemaVersion: 2,
        canvas: { width: 1920, height: 1080, backgroundColor: "#101010" },
        placements: [
          {
            id: "zone-text",
            type: "widget",
            widgetId: WIDGET,
            x: 0,
            y: 0,
            width: 960,
            height: 1080,
            layer: 0,
            opacity: 1,
            visible: true,
          },
          {
            id: "zone-image",
            type: "asset",
            assetId: ASSET,
            variantId: VARIANT,
            x: 960,
            y: 0,
            width: 960,
            height: 1080,
            layer: 1,
            opacity: 1,
            visible: true,
            playback: { fit: "cover" },
          },
        ],
      },
    },
  ],
};

const projection: ProjectionContextV1 = {
  schema: 1,
  clockOffsetMs: 0,
  manifest,
  media: [{ assetId: ASSET, variantId: VARIANT, uri: CAP }],
};

function item(
  id: string,
  kind: RuntimeItem["kind"],
  extra: Partial<RuntimeItem>,
): RuntimeItem {
  return {
    id,
    kind,
    src: "",
    durationMs: 5000,
    fitMode: "contain",
    transition: "none",
    audioEnabled: false,
    volume: 0,
    videoStartOffsetMs: null,
    videoEndOffsetMs: null,
    ...extra,
  };
}

const playing = (items: RuntimeItem[]): RuntimePresentation => ({
  state: "playing",
  items,
  takeover: false,
  generation: 3,
  synchronized: false,
});

describe("projection of widget and layout references", () => {
  it("uses explicit browser media bindings through the same layout projector", () => {
    const uri = "/player/media/3/opaque-capability";
    const projector = createProjector({
      ...projection,
      media: [{ assetId: ASSET, variantId: VARIANT, uri }],
    })!;
    const projected = projector.project(
      playing([item("layout-1", "layout", { layout: { layoutId: LAYOUT } })]),
      Date.UTC(2026, 8, 1),
    );
    expect(JSON.stringify(projected)).toContain(uri);
    expect(JSON.stringify(projected)).not.toContain("tcmedia:");
  });

  it("rejects missing media grants instead of inventing a native scheme URL", () => {
    const projector = createProjector({ ...projection, media: [] })!;
    expect(() =>
      projector.project(
        playing([item("layout-1", "layout", { layout: { layoutId: LAYOUT } })]),
        Date.UTC(2026, 8, 1),
      ),
    ).toThrow("not authorized");
  });

  it("projects with the reference code and capability media", () => {
    const projector = createProjector(projection)!;
    const projected = projector.project(
      playing([
        item("layout-1", "layout", { layout: { layoutId: LAYOUT } }),
        item("w1", "widget", { widget: { widgetAssetId: WIDGET } }),
      ]),
      Date.UTC(2026, 8, 1),
    ) as Extract<RuntimePresentation, { state: "playing" }>;
    const [layoutItem, widgetItem] = projected.items;
    const zones = (
      layoutItem!.layout as unknown as { zones: Record<string, unknown>[] }
    ).zones;
    expect(zones).toHaveLength(2);
    expect(zones[0]!["render"]).toMatchObject({
      t: "text",
      value: "Welcome to Edge",
    });
    expect((zones[1]!["image"] as { src: string }).src).toBe(CAP);
    expect(widgetItem!.widget).toMatchObject({ root: { t: "text" } });
    expect(JSON.stringify(projected)).not.toContain("tcmedia://variant/");
  });

  it("clips a Layout to this screen's Span panel, as Electron does", () => {
    const panel = {
      x: 960,
      y: 0,
      width: 960,
      height: 1080,
      rotation: 0,
      order: 2,
    };
    const projector = createProjector({
      ...projection,
      manifest: {
        ...manifest,
        canvas: { width: 1920, height: 1080 },
        viewport: panel,
      },
    })!;
    const projected = projector.project(
      playing([item("layout-1", "layout", { layout: { layoutId: LAYOUT } })]),
      Date.UTC(2026, 8, 1),
    ) as Extract<RuntimePresentation, { state: "playing" }>;
    const payload = projected.items[0]!.layout as unknown as {
      canvasWidth: number;
      zones: { id: string; x: number; width: number }[];
    };
    // The left half is another panel's; the image zone moves to x = 0.
    expect(payload.zones.map((zone) => [zone.id, zone.x, zone.width])).toEqual([
      ["zone-image", 0, 960],
    ]);
  });

  it("skips an item that cannot render; none left is unavailable", () => {
    const projector = createProjector(projection)!;
    const projected = projector.project(
      playing([
        item("missing", "widget", {
          widget: { widgetAssetId: "11111111-2222-4333-8444-555555555555" },
        }),
      ]),
      Date.UTC(2026, 8, 1),
    );
    expect(projected.state).toBe("unavailable");
  });

  function controller() {
    const clock = new ManualClock({ wallMs: Date.UTC(2026, 8, 1, 12) });
    const results: PresentationResultV1[] = [];
    const started: string[] = [];
    const playback = new PlaybackController({
      clock,
      synchronizedPlayback: false,
      reports: {
        evidence: (_activation, kind, itemId) => {
          if (kind === "item-started") started.push(itemId ?? "-");
        },
        playbackError: () => {},
        presentationResult: (result) => results.push(result),
        websiteRecovered: () => {},
      },
    });
    return { clock, results, started, playback };
  }

  it("rejects references without a projection context, never shows them", () => {
    const h = controller();
    h.playback.present({
      type: "presentation",
      presentation: playing([
        item("w1", "widget", { widget: { widgetAssetId: WIDGET } }),
      ]),
      activation: { activationId: "a", generation: 7 },
    });
    expect(h.results.at(-1)?.outcome).toBe("rejected");
    expect(h.started).toEqual([]);
    expect(h.playback.state.mode).toBe("waiting");
  });

  it("re-projects on the cadence and restarts only when the tree changed", () => {
    const h = controller();
    h.playback.present({
      type: "presentation",
      presentation: playing([
        item("w1", "widget", {
          durationMs: null,
          widget: { widgetAssetId: WIDGET },
        }),
      ]),
      activation: { activationId: "a", generation: 7 },
      projection,
    });
    expect(h.results.at(-1)?.outcome).toBe("accepted");
    expect(h.started).toEqual(["w1"]);
    h.clock.advance(30_000);
    expect(h.started).toEqual(["w1"]);
  });
});

describe("projection under the host's player configuration", () => {
  const CLOCK = "7a0e6a1c-3f25-4b8e-9d11-2c4e5f6a7b8c";
  const clockManifest = {
    ...manifest,
    widgets: [
      {
        assetId: CLOCK,
        name: "Lobby clock",
        provider: "clock",
        config: {},
      },
    ],
  };
  const clockItem = item("clock", "widget", {
    widget: { widgetAssetId: CLOCK },
  });

  function projectedClock(context: ProjectionContextV1) {
    const projected = createProjector(context)!.project(
      playing([clockItem]),
      Date.UTC(2026, 8, 24, 13),
    ) as Extract<RuntimePresentation, { state: "playing" }>;
    return JSON.stringify(projected.items[0]!.widget);
  }

  it("uses the configured regional format, as the Electron main process does", () => {
    const configured = projectedClock({
      ...projection,
      manifest: clockManifest,
      playback: {
        regionalFormat: {
          locale: "es-US",
          timezone: "America/Chicago",
          dateFormat: "locale",
          timeFormat: "12-hour",
          firstDayOfWeek: "sunday",
        },
      },
    });
    expect(configured).toContain('"timezone":"America/Chicago"');
    expect(configured).toContain('"locale":"es-US"');
    expect(configured).toContain('"hour12":true');
  });

  it("keeps the projection defaults when the host sends no configuration", () => {
    const defaults = projectedClock({ ...projection, manifest: clockManifest });
    expect(defaults).not.toContain("America/Chicago");
    expect(defaults).not.toContain("es-US");
  });
});

describe("time-bound widgets keep time without restarting playback", () => {
  // The shapes the server compiles for these providers
  // (apps/server/internal/playlists/presentation.go): text bound to the
  // environment's currentTime, which requires environment.time.
  const surface = (children: unknown[]) => ({
    type: "surface",
    props: { backgroundColor: "#101820", padding: 4, textScale: 100 },
    children,
  });
  const clockText = (timezone: string) => ({
    type: "text",
    props: { color: "#ffffff", role: "metric" },
    binding: {
      source: "environment",
      path: "currentTime",
      format: `time:24:false:${timezone}`,
    },
  });
  const declarative = (assetId: string, provider: string, root: unknown) => ({
    assetId,
    name: provider,
    provider,
    presentation: {
      schemaVersion: 1,
      kind: "native",
      requiredCapabilities: { "content.text": 1, "environment.time": 1 },
      native: { root },
    },
  });
  const CLOCK = "1b7c2e3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
  const COUNTDOWN = "2c8d3f4e-5a6b-4c7d-9e8f-0a1b2c3d4e5f";
  const WORLD = "3d9e4a5f-6b7c-4d8e-8f9a-1b2c3d4e5f6a";
  const timeManifest = {
    ...manifest,
    widgets: [
      declarative(CLOCK, "clock", surface([clockText("America/Chicago")])),
      declarative(
        COUNTDOWN,
        "countdown",
        surface([
          {
            type: "text",
            props: { color: "#ffffff", role: "metric" },
            binding: {
              source: "environment",
              path: "currentTime",
              format:
                "countdown:v2:2026-12-31T23%3A59%3A00Z:UTC:countdown:none:completed_text:1111:Complete",
            },
          },
        ]),
      ),
      declarative(
        WORLD,
        "world_clock",
        surface([
          {
            type: "grid",
            props: { columns: 2 },
            children: ["Europe/London", "Asia/Tokyo"].map((timezone) => ({
              type: "column",
              props: { card: true },
              children: [clockText(timezone)],
            })),
          },
        ]),
      ),
    ],
  };
  const context: ProjectionContextV1 = {
    ...projection,
    manifest: timeManifest,
  };

  it("projects ticking nodes, not a time frozen at projection", () => {
    const projected = createProjector(context)!.project(
      playing(
        [CLOCK, COUNTDOWN, WORLD].map((id) =>
          item(id, "widget", { widget: { widgetAssetId: id } }),
        ),
      ),
      Date.UTC(2026, 8, 24, 13, 5),
    ) as Extract<RuntimePresentation, { state: "playing" }>;
    const [clock, countdown, world] = projected.items.map((entry) =>
      JSON.stringify(entry.widget),
    );
    expect(clock).toContain('"t":"clock"');
    expect(clock).toContain('"timezone":"America/Chicago"');
    expect(countdown).toContain('"t":"countdown"');
    expect(world!.match(/"t":"clock"/g)).toHaveLength(2);
    // No rendered text holds a time of day: the nodes format it when shown.
    for (const tree of [clock, countdown, world]) {
      expect(tree).not.toMatch(/"value":"[^"]*\d{1,2}:\d{2}/);
    }
  });

  it("re-projection over ten minutes never restarts a clock item", () => {
    const clock = new ManualClock({ wallMs: Date.UTC(2026, 8, 24, 13, 5) });
    const started: string[] = [];
    const results: PresentationResultV1[] = [];
    const playback = new PlaybackController({
      clock,
      synchronizedPlayback: false,
      reports: {
        evidence: (_activation, kind, itemId) => {
          if (kind === "item-started") started.push(itemId ?? "-");
        },
        playbackError: () => {},
        presentationResult: (result) => results.push(result),
        websiteRecovered: () => {},
      },
    });
    playback.present({
      type: "presentation",
      presentation: playing([
        item("clock", "widget", {
          durationMs: null,
          widget: { widgetAssetId: WORLD },
        }),
      ]),
      activation: { activationId: "a", generation: 1 },
      projection: context,
    });
    expect(results.at(-1)?.outcome).toBe("accepted");
    for (let step = 0; step < 20; step += 1) clock.advance(30_000);
    expect(started).toEqual(["clock"]);
  });
});

describe("external frame authorization", () => {
  const SCORES = "9c3e1d2f-7a55-4b1e-9c33-6f0d2e8a4b92";
  const FRAME = "c".repeat(64);
  const PACKAGE = "a".repeat(64);
  const externalManifest = {
    ...manifest,
    widgets: [
      {
        assetId: SCORES,
        name: "Scores",
        provider: "acme.athletics.scoreboard",
        presentation: {
          schemaVersion: 3,
          kind: "component",
          requiredCapabilities: { "widget.external-runtime": 2 },
          component: {
            type: "acme.athletics.scoreboard",
            version: 2,
            config: { title: "Friday" },
            dataSources: [],
            media: [],
            empty: "render",
            package: {
              packageId: "acme.athletics",
              digest: `sha256:${PACKAGE}`,
              frame: {
                sha256: FRAME,
                fileSize: 4242,
                downloadPath:
                  "/api/v1/player/packages/acme.athletics/widgets/scoreboard/frame",
              },
            },
          },
        },
      },
    ],
  };
  const scoresItem = item("scores", "widget", {
    widget: { widgetAssetId: SCORES },
  });
  const project = (context: ProjectionContextV1) =>
    createProjector(context)!.project(
      playing([scoresItem]),
      Date.UTC(2026, 8, 24, 13),
    );

  it("translates a frame claim through the host frame table", () => {
    const projected = project({
      ...projection,
      manifest: externalManifest,
      widgetFrames: [
        {
          packageId: "acme.athletics",
          packageDigest: `sha256:${PACKAGE}`,
          frameDigest: FRAME,
          uri: "tcwidget:authorized-frame",
        },
      ],
    }) as Extract<RuntimePresentation, { state: "playing" }>;
    expect(projected.items[0]!.widget).toMatchObject({
      execution: { kind: "sandboxed", frameUrl: "tcwidget:authorized-frame" },
    });
  });

  it("uses loopback media only for sandboxed Widgets, never trusted hosts", () => {
    const withMedia = {
      ...externalManifest,
      widgets: externalManifest.widgets.map((widget) => ({
        ...widget,
        presentation: {
          ...widget.presentation,
          component: {
            ...widget.presentation.component,
            media: [{ assetId: ASSET, variantId: VARIANT }],
          },
        },
      })),
    };
    const frame = {
      packageId: "acme.athletics",
      packageDigest: `sha256:${PACKAGE}`,
      frameDigest: FRAME,
      uri: "tcwidget:authorized-frame",
    };
    const loopback = "http://127.0.0.1:8471/media/" + "a".repeat(64);
    const hostContext = {
      ...projection,
      manifest: withMedia,
      widgetFrames: [frame],
    };
    const ordinary = project(hostContext) as Extract<
      RuntimePresentation,
      { state: "playing" }
    >;
    expect(ordinary.items[0]!.widget).toMatchObject({
      media: { [`${ASSET}/${VARIANT}`]: CAP },
    });
    const isolated = project({
      ...hostContext,
      widgetMedia: [{ assetId: ASSET, variantId: VARIANT, uri: loopback }],
    }) as Extract<RuntimePresentation, { state: "playing" }>;
    expect(isolated.items[0]!.widget).toMatchObject({
      execution: { kind: "sandboxed", frameUrl: frame.uri },
      media: { [`${ASSET}/${VARIANT}`]: loopback },
    });
    expect(() => project({ ...hostContext, widgetMedia: [] })).toThrow(
      "Projected media is not authorized",
    );
  });

  it("rejects a frame claim the host did not authorize", () => {
    expect(() =>
      project({ ...projection, manifest: externalManifest }),
    ).toThrow("Projected frame is not authorized");
    expect(() =>
      project({
        ...projection,
        manifest: externalManifest,
        widgetFrames: [
          {
            packageId: "acme.athletics",
            packageDigest: `sha256:${PACKAGE}`,
            frameDigest: "d".repeat(64),
            uri: "tcwidget:other-frame",
          },
        ],
      }),
    ).toThrow("Projected frame is not authorized");
  });

  it("rejects a malformed frame table", () => {
    expect(() =>
      createProjector({
        ...projection,
        manifest: externalManifest,
        widgetFrames: [
          {
            packageId: "acme.athletics",
            packageDigest: `sha256:${PACKAGE}`,
            frameDigest: FRAME,
            uri: "",
          },
        ],
      }),
    ).toThrow("malformed frame entry");
  });
});

describe("pages for a visitor", () => {
  const SOURCE = "7d0b1c5e-2f1a-4a53-8f0e-3b7a5c1d9e01";
  const START = "1f3a86f4-4d49-4a8e-b0a4-2b5c1c9f7d11";
  const DETAILS = "2f3a86f4-4d49-4a8e-b0a4-2b5c1c9f7d12";
  const MISSING = "3f3a86f4-4d49-4a8e-b0a4-2b5c1c9f7d13";
  const LIST = "4f3a86f4-4d49-4a8e-b0a4-2b5c1c9f7d14";
  const NOW = Date.UTC(2026, 8, 1);
  const zone = (id: string, extra: object) => ({
    id,
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    layer: 0,
    opacity: 1,
    visible: true,
    ...extra,
  });
  const layout = (id: string, placement: object, interaction?: object) => ({
    id,
    document: {
      schemaVersion: 2,
      canvas: { width: 1920, height: 1080, backgroundColor: "#000000" },
      placements: [placement],
      ...(interaction ? { interaction } : {}),
    },
  });
  const list = (extra: object = {}) => ({
    assetId: LIST,
    name: "Staff",
    provider: "tilecast.list",
    presentation: {
      schemaVersion: 3,
      kind: "component",
      component: {
        type: "tilecast.list",
        version: 1,
        config: { dataSourceId: SOURCE },
        dataSources: [SOURCE],
        media: [],
        empty: "render",
        interaction: { input: ["select", "scroll"], events: ["select"] },
        ...extra,
      },
    },
  });
  const open = { action: "open_record", layoutId: DETAILS };
  const build = (
    on: object = { select: open },
    component: object = {},
    playlist?: object,
    grants: object = {},
  ) =>
    createProjector({
      ...projection,
      ...grants,
      manifest: {
        ...manifest,
        widgets: [list(component)],
        playlists: playlist ? [playlist] : [],
        dataSources: [
          {
            id: SOURCE,
            provider: "csv",
            configuration: {},
            dataDocument: {
              schemaVersion: 1,
              datasets: [
                {
                  id: "main",
                  kind: "records",
                  fields: [{ key: "name", label: "Name", type: "text" }],
                  records: [
                    {
                      id: "r1",
                      values: { name: { kind: "text", text: "Ada" } },
                    },
                    {
                      id: "r2",
                      values: { name: { kind: "text", text: "Grace" } },
                    },
                  ],
                },
              ],
            },
          },
        ],
        layouts: [
          layout(
            START,
            zone("list", {
              type: "widget",
              widgetId: LIST,
              widgetInput: { label: "Staff", on },
            }),
          ),
          layout(
            DETAILS,
            zone("name", {
              type: "primitive",
              primitive: {
                kind: "text",
                binding: {
                  dataSourceId: SOURCE,
                  field: "name",
                  record: "selected",
                },
              },
            }),
            { record: { dataSourceId: SOURCE } },
          ),
        ],
      },
    })!;
  const root = (extra: object = {}): RuntimePresentation => ({
    ...playing([item("start", "layout", { layout: { layoutId: START } })]),
    ...extra,
  });
  const shown = (
    projector: ReturnType<typeof build>,
    presentation: RuntimePresentation = root(),
  ) => {
    const projected = projector.project(presentation, NOW);
    if (projected.state !== "playing") throw new Error("not playing");
    return (
      projected.items[0]!.layout as unknown as {
        zones: { widgetInput?: unknown; component?: unknown }[];
      }
    ).zones[0]!;
  };

  it("gives a Widget the input that the author turned on", () => {
    expect(shown(build()).widgetInput).toEqual({
      label: "Staff",
      input: ["select", "scroll"],
      on: { select: open },
    });
  });

  it("gives a downloaded Widget the same input as a bundled one", () => {
    const digest = `sha256:${"a".repeat(64)}`;
    const sha256 = "c".repeat(64);
    const zone = shown(
      build(
        undefined,
        {
          type: "acme.staff",
          package: {
            packageId: "acme.staff",
            digest,
            frame: {
              sha256,
              fileSize: 1,
              downloadPath:
                "/api/v1/player/packages/acme.staff/widgets/staff/frame",
            },
          },
        },
        undefined,
        {
          widgetFrames: [
            {
              packageId: "acme.staff",
              packageDigest: digest,
              frameDigest: sha256,
              uri: "frame",
            },
          ],
        },
      ),
    );
    expect(zone.component).toMatchObject({ execution: { kind: "sandboxed" } });
    expect(zone.widgetInput).toEqual({
      label: "Staff",
      input: ["select", "scroll"],
      on: { select: open },
    });
  });

  it("leaves out an event that this Player cannot carry out", () => {
    const on = {
      select: { ...open, layoutId: MISSING },
      // An ordinary link does not open a details page.
      other: { action: "open_layout", layoutId: DETAILS },
      undeclared: { action: "home" },
    };
    const component = {
      interaction: { input: ["select"], events: ["select", "other"] },
    };
    expect(shown(build(on)).widgetInput).toMatchObject({ on: {} });
    const zone = shown(build(on, component));
    expect(zone.component).toBeDefined();
    expect(zone).not.toHaveProperty("widgetInput");
  });

  it("shows the Widget without input where nobody can use it", () => {
    for (const zone of [
      shown(build(), root({ synchronized: true })),
      shown(build(), root({ interaction: { startLayoutId: START } })),
      shown(build(undefined, { interaction: null })),
    ]) {
      expect(zone.component).toBeDefined();
      expect(zone).not.toHaveProperty("widgetInput");
    }
  });

  it("shows the selected record, and only one that the data has", () => {
    const projector = build();
    const text = (recordId?: string) =>
      JSON.stringify(
        projector.page(
          {
            kind: "layout",
            layoutId: DETAILS,
            ...(recordId ? { recordId } : {}),
          },
          NOW,
        ),
      );
    expect(text("r2")).toContain("Grace");
    expect(text("r2")).not.toContain("Ada");
    expect(text("r3")).toBe("null");
    expect(projector.hasRecord(DETAILS, "r1", NOW)).toBe(true);
    expect(projector.hasRecord(START, "r1", NOW)).toBe(false);
    expect(projector.targets).toMatchObject({
      layoutIds: [START],
      recordLayoutIds: [DETAILS],
    });
  });
});
