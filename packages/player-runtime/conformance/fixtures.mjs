/**
 * The Player Runtime conformance fixtures. Each one is a deterministic script
 * of host messages, clock steps and checkpoints; every engine runner plays
 * the same script and the results are compared checkpoint by checkpoint.
 *
 * Checkpoints marked `visual` are also compared as screenshots. Active video
 * and remote web content are never pixel-compared.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileComponentConfig } from "@tilecast/widget-sdk/manifest";
import { FIXTURE_NOW } from "@tilecast/widget-sdk/testing";
import eventScrollerFixture from "../../../widgets/event-scroller/fixtures/default.json" with { type: "json" };
import listFixture from "../../../widgets/list/fixtures/default.json" with { type: "json" };
import emptyListFixture from "../../../widgets/list/fixtures/empty.json" with { type: "json" };

const WALL = "2026-09-01T16:00:00.000Z";
const VIEWPORT = { width: 1280, height: 720 };

const item = (id, overrides = {}) => ({
  id,
  kind: "image",
  src: "",
  durationMs: 10_000,
  fitMode: "contain",
  audioEnabled: false,
  volume: 1,
  videoStartOffsetMs: null,
  videoEndOffsetMs: null,
  ...overrides,
});

/** A Website item with a complete configuration, as the server compiles it. */
const websiteItem = (id, overrides = {}) => ({
  id,
  kind: "website",
  src: "https://example.org/",
  durationMs: 10_000,
  fitMode: "contain",
  audioEnabled: false,
  volume: 1,
  videoStartOffsetMs: null,
  videoEndOffsetMs: null,
  website: {
    loadTimeoutSeconds: 10,
    refreshIntervalSeconds: null,
    zoomPercent: 100,
    javascriptEnabled: true,
    domStorageEnabled: true,
    cookiePolicy: "first_party",
    reloadPolicy: "never",
    customUserAgent: "",
    scrollX: 0,
    scrollY: 0,
    backgroundColor: "#000000",
    failureBehavior: "placeholder",
    fallbackSrc: null,
    allowedHosts: [],
  },
  ...overrides,
});

/** A YouTube item with its server-compiled remote web spec. */
const youtubeItem = (id, overrides = {}) => ({
  id,
  kind: "youtube",
  src: "",
  durationMs: 10_000,
  fitMode: "contain",
  audioEnabled: false,
  volume: 1,
  videoStartOffsetMs: null,
  videoEndOffsetMs: null,
  remoteWeb: {
    content: {
      kind: "youtube",
      videoId: "M7lc1UVf-VE",
      playlistId: null,
      startSeconds: 0,
      endSeconds: null,
      loop: false,
      muted: true,
      volume: 100,
      captions: false,
      captionLanguage: "",
      controls: false,
    },
    presentation: {
      loadTimeoutSeconds: 30,
      reloadIntervalSeconds: null,
      lifecycle: "destroy_on_hide",
      warmSeconds: 0,
      onlineOnly: false,
      failureBehavior: "placeholder",
      fallbackSrc: null,
      playUntilEnd: false,
    },
  },
  ...overrides,
});

/** Half of a 1920 × 1080 Span canvas, unrotated. */
const panel = (x) => ({
  x,
  y: 0,
  width: 960,
  height: 1080,
  rotation: 0,
  order: x === 0 ? 1 : 2,
  canvasWidth: 1920,
  canvasHeight: 1080,
});

const activation = (n) => ({
  activationId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  generation: n,
});

const playing = (items, extra = {}) => ({
  state: "playing",
  items,
  generation: 1,
  takeover: false,
  synchronized: false,
  ...extra,
});

const text = (value, style = {}) => ({
  t: "text",
  value,
  style: { fontFamily: "Tilecast UI", ...style },
});

/**
 * A projected first-class Widget (docs/widgets-v2.md): Clock V2 with the
 * configuration the Server compiles from a persisted Clock.
 */
const clockComponent = (config) => ({
  component: {
    type: "tilecast.clock",
    version: 1,
    config: {
      timeZone: "",
      format: "24",
      showSeconds: false,
      style: "standard",
      showDate: true,
      background: "",
      foreground: "",
      ...config,
    },
    dataSources: [],
    media: [],
  },
  documents: {},
  media: {},
  regional: { locale: "en-US", timeZone: "UTC", hourCycle: "locale" },
});

const componentLayout = {
  canvasWidth: 1920,
  canvasHeight: 1080,
  background: "#0B1220",
  zones: [
    {
      id: "zone-analog",
      x: 80,
      y: 60,
      width: 1100,
      height: 620,
      layer: 1,
      opacity: 1,
      component: clockComponent({ style: "analog", showSeconds: true }),
    },
    {
      id: "zone-sidebar",
      x: 1260,
      y: 60,
      width: 580,
      height: 960,
      layer: 1,
      opacity: 1,
      component: clockComponent({ timeZone: "Asia/Tokyo" }),
    },
    {
      id: "zone-strip",
      x: 80,
      y: 740,
      width: 1100,
      height: 280,
      layer: 1,
      opacity: 1,
      component: clockComponent({ format: "12" }),
    },
  ],
};

const eventScrollerComponent = (
  config = {},
  documents = eventScrollerFixture.documents,
) => ({
  component: {
    type: "tilecast.event-scroller",
    version: 1,
    config: { ...eventScrollerFixture.configuration, ...config },
    dataSources: [eventScrollerFixture.configuration.dataSourceId],
    media: [],
    empty: "skip-eligible",
  },
  documents,
  media: {},
  regional: { locale: "en-US", timeZone: "America/New_York", hourCycle: "h12" },
});

/**
 * A projected List from presentation schema 3: the declared empty policy
 * travels with the component, and the documents decide whether it is empty.
 */
const listComponent = (empty, fixture = emptyListFixture) => ({
  component: {
    type: "tilecast.list",
    version: 1,
    config: fixture.configuration,
    dataSources: [fixture.configuration.dataSourceId],
    media: [],
    empty,
  },
  documents: fixture.documents,
  media: {},
  regional: { locale: "en-US", timeZone: "UTC", hourCycle: "locale" },
});

const listItem = (id, empty, fixture) =>
  item(id, {
    kind: "widget",
    durationMs: 10_000,
    widget: listComponent(empty, fixture),
  });

/**
 * Every bundled Widget, discovered from its manifest the way widgetctl
 * discovers it, with its own `default` fixture. A new Widget joins the
 * catalog fixture, and so every engine's conformance run, without a change
 * here or in any host.
 */
function catalogWidgets() {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../..",
  );
  const directories = [
    ...fs
      .readdirSync(path.join(root, "widgets"))
      .map((name) => path.join(root, "widgets", name)),
    ...fs.readdirSync(path.join(root, "plugins")).flatMap((plugin) => {
      const widgets = path.join(root, "plugins", plugin, "widgets");
      return fs.existsSync(widgets)
        ? fs.readdirSync(widgets).map((name) => path.join(widgets, name))
        : [];
    }),
  ];
  return directories
    .filter((directory) =>
      fs.existsSync(path.join(directory, "tilecast.widget.json")),
    )
    .map((directory) => {
      const read = (file) =>
        JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
      const { component } = read("tilecast.widget.json");
      const fixture = read("fixtures/default.json");
      if (fixture.expect !== "ready") {
        throw new Error(`${directory}: the default fixture must render`);
      }
      return { component, fixture };
    })
    .sort((a, b) => (a.component.type < b.component.type ? -1 : 1));
}

/**
 * One bundled Widget as the Runtime receives a schema 3 component: the
 * fixture's authoring configuration compiled through the manifest's
 * configTemplate, as the Server and widget-sdk's renderFixture compile it,
 * in the fixture's own regional context.
 */
const catalogComponent = ({ component, fixture }) => {
  const documents = fixture.documents ?? {};
  const media = fixture.media ?? {};
  const context = fixture.context ?? {};
  return {
    component: {
      type: component.type,
      version: component.version,
      config: compileComponentConfig(
        component.configTemplate,
        fixture.configuration,
      ),
      dataSources: Object.keys(documents),
      media: Object.keys(media).map((key) => {
        const [assetId, variantId] = key.split("/");
        return { assetId, variantId };
      }),
      empty: component.empty ?? "render",
    },
    documents,
    media,
    regional: {
      locale: context.locale ?? "en-US",
      timeZone: context.timeZone ?? "America/Chicago",
      hourCycle: context.hourCycle ?? "locale",
    },
  };
};

/** The wall time a Widget fixture is written for, as renderFixture reads it. */
const fixtureNow = ({ fixture }) =>
  fixture.context?.now ? Date.parse(fixture.context.now) : FIXTURE_NOW;

const scrollerBoundaryDocuments = {
  [eventScrollerFixture.configuration.dataSourceId]: {
    schemaVersion: 1,
    datasets: [
      {
        id: "events",
        kind: "records",
        cache: { usingCachedData: true, unavailable: false },
        fields: [
          { key: "title", label: "Title", type: "text" },
          { key: "start", label: "Start", type: "datetime" },
          { key: "end", label: "End", type: "datetime" },
        ],
        records: [
          {
            id: "current",
            values: {
              title: { kind: "text", text: "Current event" },
              start: { kind: "datetime", datetime: "2026-09-01T15:00:00Z" },
              end: { kind: "datetime", datetime: "2026-09-01T16:00:05Z" },
            },
          },
          {
            id: "next",
            values: {
              title: { kind: "text", text: "Next event" },
              start: { kind: "datetime", datetime: "2026-09-01T16:01:00Z" },
              end: { kind: "datetime", datetime: "2026-09-01T16:02:00Z" },
            },
          },
        ],
      },
    ],
  },
};

/**
 * Data that expires 5 s into the run (`data.expiry@1`), bound to a Widget and
 * to a Layout zone. The host sends references, so the runtime projects it.
 */
const expiringProjection = {
  schema: 1,
  clockOffsetMs: 0,
  media: [],
  manifest: {
    assets: [],
    playlists: [],
    widgets: [
      {
        assetId: "expiring-widget",
        name: "Expiring",
        provider: "event-scroller",
        configVersion: 1,
        configuration: {},
        presentation: {
          schemaVersion: 2,
          kind: "component",
          requiredCapabilities: {},
          component: (({ empty: _empty, ...component }) => component)(
            eventScrollerComponent().component,
          ),
        },
      },
    ],
    dataSources: [
      {
        id: eventScrollerFixture.configuration.dataSourceId,
        name: "Expiring feed",
        provider: "example.feed",
        configVersion: 1,
        dataDocument: {
          schemaVersion: 1,
          datasets: [
            {
              ...scrollerBoundaryDocuments[
                eventScrollerFixture.configuration.dataSourceId
              ].datasets[0],
              cache: {
                cachedAt: "2026-09-01T15:55:00.000Z",
                upstreamExpiry: "2026-09-01T16:00:05.000Z",
                usingCachedData: false,
                unavailable: false,
              },
            },
          ],
        },
      },
    ],
    layouts: [
      {
        id: "expiring-layout",
        document: {
          schemaVersion: 2,
          canvas: { width: 1920, height: 1080, backgroundColor: "#0e141b" },
          placements: [
            {
              id: "zone-feed",
              type: "widget",
              widgetId: "expiring-widget",
              x: 60,
              y: 60,
              width: 1200,
              height: 900,
              layer: 0,
              opacity: 1,
              visible: true,
            },
          ],
        },
      },
    ],
  },
};

/** The one stable current-widget compatibility fixture. */
const compatWidget = {
  background: "#101826",
  root: {
    t: "box",
    style: {
      direction: "column",
      justify: "center",
      align: "center",
      gap: 24,
      padding: 48,
    },
    children: [
      text("Tilecast Widget", {
        fontSize: 64,
        fontWeight: 700,
        color: "#F5F7FA",
      }),
      {
        t: "box",
        style: { direction: "row", gap: 32, align: "center" },
        children: [
          {
            t: "shape",
            shape: "circle",
            style: { fill: "#4C8BF5", width: 120, height: 120 },
          },
          {
            t: "chart",
            chart: "bar",
            series: [3, 7, 4, 9, 6],
            colors: ["#4C8BF5", "#F59E0B", "#10B981"],
          },
        ],
      },
      { t: "progress", ratio: 0.62, color: "#10B981", track: "#1F2937" },
      { t: "divider", color: "#334155" },
      text("Compatibility render tree", { fontSize: 28, color: "#94A3B8" }),
    ],
  },
};

/** At `offset`, the canvas is the panel of a wall that starts there. */
const layoutEffects = (offset) => {
  const shadow = { color: "#000000B3", x: 0, y: 16, blur: 32 };
  const zone = (id, box, extra) => ({
    id,
    ...box,
    x: box.x - offset,
    layer: 1,
    opacity: 1,
    entrance: { effect: "slide-up", durationMs: 600 },
    ...extra,
  });
  return {
    canvasWidth: 1920 - offset,
    canvasHeight: 1080,
    background: "linear-gradient(135deg, #0F2A4A, #7A2E5D) border-box",
    ...(offset
      ? {
          backgroundImageViewport: {
            x: offset,
            y: 0,
            width: 1920 - offset,
            height: 1080,
            canvasWidth: 1920,
            canvasHeight: 1080,
          },
        }
      : {}),
    zones: [
      zone(
        "title",
        { x: 560, y: 120, width: 800, height: 160 },
        {
          shadow,
          rotation: -8,
          render: {
            ...text("Spring concert", {
              fontSize: 110,
              italic: true,
              color: "#FFFFFF",
              align: "center",
              background: "transparent",
            }),
            placement: true,
          },
        },
      ),
      zone(
        "panel",
        { x: 700, y: 420, width: 520, height: 300 },
        {
          shadow,
          rotation: 12,
          radius: 40,
          render: {
            t: "shape",
            placement: true,
            shape: "rectangle",
            style: {
              fill: "radial-gradient(#FFD166, #EF476F) border-box",
              stroke: "#FFFFFF80",
              strokeWidth: 12,
              radius: 40,
            },
          },
        },
      ),
      zone(
        "picture",
        { x: 780, y: 800, width: 360, height: 220 },
        { shadow, image: { src: "media:landscape", fit: "contain" } },
      ),
    ],
  };
};

/**
 * The text and shapes of a Layout, on a canvas `unit` times 1920 × 1080. Each
 * size must look the same, because lengths scale with the canvas.
 */
const layoutPrimitives = (unit) => {
  const zone = (id, x, y, width, height, render) => ({
    id,
    x: x * unit,
    y: y * unit,
    width: width * unit,
    height: height * unit,
    layer: 1,
    opacity: 1,
    render: { ...render, placement: true },
  });
  const label = (value, style) =>
    text(value, {
      color: "#FFFFFF",
      background: "#1D4ED8",
      fontWeight: 600,
      align: "center",
      ...style,
      fontSize: 64 * unit,
      padding: 20 * unit,
      radius: 32 * unit,
      borderWidth: 8 * unit,
      borderColor: "#FACC15",
    });
  return {
    canvasWidth: 1920 * unit,
    canvasHeight: 1080 * unit,
    background: "#0B1220",
    zones: [
      ...["top", "center", "bottom"].map((verticalAlign, index) =>
        zone(
          `zone-${verticalAlign}`,
          60 + index * 620,
          60,
          560,
          440,
          label(verticalAlign, { verticalAlign }),
        ),
      ),
      zone(
        "zone-auto-fit",
        60,
        560,
        560,
        300,
        label("Auto-fit text shrinks until every word fits in its box", {
          autoFit: true,
          minFontSize: 12 * unit,
        }),
      ),
      zone(
        "zone-lines",
        680,
        560,
        560,
        300,
        label("First line\nSecond line\nA third line that is cut", {
          maxLines: 2,
          align: "left",
        }),
      ),
      zone("zone-rectangle", 1300, 560, 260, 300, {
        t: "shape",
        shape: "rectangle",
        style: {
          fill: "#047857",
          stroke: "#FFFFFF",
          strokeWidth: 12 * unit,
          radius: 40 * unit,
        },
      }),
      zone("zone-circle", 1600, 580, 260, 260, {
        t: "shape",
        shape: "circle",
        style: { fill: "#B91C1C", stroke: "#FFFFFF", strokeWidth: 12 * unit },
      }),
      zone("zone-line", 60, 940, 1800, 60, {
        t: "shape",
        shape: "line",
        style: { stroke: "#FACC15", strokeWidth: 12 * unit },
      }),
    ],
  };
};

const layout = {
  canvasWidth: 1920,
  canvasHeight: 1080,
  background: "#0B1220",
  zones: [
    {
      id: "zone-title",
      x: 80,
      y: 60,
      width: 1760,
      height: 160,
      layer: 1,
      opacity: 1,
      render: {
        t: "box",
        style: {
          direction: "row",
          align: "center",
          justify: "start",
          background: "#1E293B",
          padding: 24,
          radius: 12,
        },
        children: [
          text("Layout zones", {
            fontSize: 72,
            fontWeight: 700,
            color: "#F8FAFC",
          }),
        ],
      },
    },
    {
      id: "zone-image",
      x: 80,
      y: 280,
      width: 1000,
      height: 562,
      layer: 1,
      opacity: 1,
      radius: 16,
      image: { src: "media:landscape", fit: "cover" },
    },
    {
      id: "zone-rotation",
      x: 1140,
      y: 280,
      width: 700,
      height: 700,
      layer: 1,
      opacity: 1,
      playlistItems: [
        {
          id: "z1",
          kind: "image",
          src: "media:square",
          durationMs: 5_000,
          fit: "contain",
          muted: true,
          volume: 1,
          loop: false,
        },
        {
          id: "z2",
          kind: "image",
          src: "media:portrait",
          durationMs: 5_000,
          fit: "contain",
          muted: true,
          volume: 1,
          loop: false,
        },
      ],
    },
    {
      id: "zone-empty",
      x: 80,
      y: 900,
      width: 400,
      height: 100,
      layer: 1,
      opacity: 1,
    },
  ],
};

const countdown = {
  id: "cd-1",
  type: "countdown_bar",
  version: 1,
  config: {
    message: "Lunch starts in",
    scheduleType: "one_time",
    oneTimeAt: "2026-09-01T16:10:00.000Z",
    timezone: "UTC",
    leadTimeSeconds: 3_600,
    completionText: "Lunch time",
    showConfetti: true,
    displayMode: "overlay",
    heightPx: 72,
    progressFill: "drain",
    priority: 1,
  },
};

/**
 * A Plugin API v2 state entry for a plugin no Player build includes. Every
 * host that forwards plugin_state must carry it to the Runtime and the
 * Runtime must leave it, playback, and the v1 plugins alone.
 */
const stateEntry = (label) => ({
  id: "state-1",
  type: "plugin_state",
  version: 1,
  plugin: "unbundled_plugin",
  definitionVersion: 1,
  stateType: "unbundled_plugin",
  stateVersion: 1,
  state: { label },
  media: [],
});

const ticker = {
  id: "alert-1",
  type: "alert_ticker",
  version: 1,
  config: {
    message: "Severe weather warning in effect until 18:00. Stay indoors.",
    severity: "warning",
    displayMode: "push",
    heightPx: 96,
    speed: "medium",
    priority: 10,
    expiresAt: "2026-09-01T18:00:00.000Z",
  },
};

export const fixtures = [
  {
    name: "setup",
    description:
      "Unpaired installation: manual server entry and a discovered server.",
    steps: [
      { present: { presentation: { state: "setup" } } },
      {
        discovered: {
          name: "Tilecast",
          serverUrl: "https://signage.example.org",
        },
      },
      { checkpoint: "setup", visual: true },
    ],
  },
  {
    name: "pairing",
    description: "Pairing code and approval QR while approval is pending.",
    steps: [
      {
        present: {
          presentation: {
            state: "pairing",
            code: "K7Q2XD",
            approvalUrl:
              "https://signage.example.org/screens/pair/K7Q2XD?installation=8c7d4a52-6a1e-4c1a-9f2b-2f6f0e6d7a10",
            organizationName: "Greenwood Schools",
          },
          activation: activation(1),
        },
      },
      {
        assertPairing: {
          code: "K7Q 2XD",
          approvalUrl:
            "https://signage.example.org/screens/pair/K7Q2XD?installation=8c7d4a52-6a1e-4c1a-9f2b-2f6f0e6d7a10",
        },
      },
      { checkpoint: "pairing", visual: true },
    ],
  },
  {
    name: "status-surfaces",
    description: "Idle, disabled, offline and safe-mode surfaces.",
    steps: [
      {
        present: {
          presentation: {
            state: "idle",
            title: "No content assigned",
            status: "no_content",
            message: "This screen is ready for content.",
            backgroundColor: "#0E141B",
            textColor: "#F5F7FA",
            footerText: "Tilecast",
          },
          activation: activation(1),
        },
      },
      { checkpoint: "idle", visual: true },
      {
        present: {
          presentation: {
            state: "unavailable",
            title: "Content unavailable",
            message: "Assigned content is not currently available.",
            status: "server_unreachable",
            backgroundColor: "#1B1020",
            textColor: "#FDE68A",
          },
          activation: activation(2),
        },
      },
      { checkpoint: "offline", visual: true },
      {
        present: {
          presentation: {
            state: "disabled",
            title: "Screen disabled",
            message: "An administrator disabled this screen.",
          },
          activation: activation(3),
        },
      },
      { checkpoint: "disabled", visual: true },
      {
        present: {
          presentation: {
            state: "safe-mode",
            reason: "The renderer restarted too often.",
          },
          activation: activation(4),
        },
      },
      { checkpoint: "safe-mode", visual: true },
    ],
  },
  {
    name: "image-fit",
    description: "Image contain, cover and fill.",
    steps: [
      {
        present: {
          presentation: playing([
            item("contain-landscape", { src: "media:landscape" }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "contain-landscape", visual: true },
      {
        present: {
          presentation: playing([
            item("contain-portrait", { src: "media:portrait" }),
          ]),
          activation: activation(2),
        },
      },
      { checkpoint: "contain-portrait", visual: true },
      {
        present: {
          presentation: playing([
            item("cover-portrait", { src: "media:portrait", fitMode: "cover" }),
          ]),
          activation: activation(3),
        },
      },
      { checkpoint: "cover-portrait", visual: true },
      {
        present: {
          presentation: playing([
            item("fill-portrait", { src: "media:portrait", fitMode: "fill" }),
          ]),
          activation: activation(4),
        },
      },
      { checkpoint: "fill-portrait", visual: true },
    ],
  },
  {
    name: "playlist-transitions",
    description: "A three-item rotation with fade and cut transitions.",
    steps: [
      {
        present: {
          presentation: playing([
            item("a", {
              src: "media:landscape",
              durationMs: 5_000,
              transition: "fade",
            }),
            item("b", {
              src: "media:square",
              durationMs: 5_000,
              transition: "none",
            }),
            item("c", {
              src: "media:portrait",
              durationMs: 5_000,
              transition: "crossfade",
            }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "first", visual: true },
      { advance: 5_000 },
      { checkpoint: "second", visual: true },
      { advance: 5_000 },
      { checkpoint: "third" },
      { advance: 5_000 },
      { checkpoint: "wrapped" },
      { command: "skip-item" },
      { advance: 0 },
      { checkpoint: "skipped" },
    ],
  },
  {
    name: "video",
    video: true,
    description:
      "Video lifecycle: first frame, progress evidence and end offset.",
    steps: [
      {
        present: {
          presentation: playing([
            item("clip", {
              kind: "video",
              src: "media:clip",
              durationMs: null,
              videoEndOffsetMs: 1_500,
            }),
            item("after", { src: "media:square" }),
          ]),
          activation: activation(1),
        },
      },
      { waitForEvidence: { kind: "video-progress", itemId: "clip" } },
      { checkpoint: "playing" },
      // The end offset completes the item on the media's own clock; the
      // one-task hand-off to the next item then runs on the manual clock.
      {
        waitForEvidence: {
          kind: "item-transition",
          itemId: "clip",
          timeoutMs: 20_000,
        },
      },
      { advance: 0 },
      { checkpoint: "advanced", visual: true },
    ],
  },
  {
    name: "synchronized",
    // Needs a feature the pre-migration bridge did not have, or a long real-time run.
    legacy: false,
    description:
      "A synchronized group joins mid-cycle and follows the shared timeline.",
    steps: [
      {
        present: {
          presentation: playing(
            [
              item("s1", { src: "media:landscape" }),
              item("s2", { src: "media:square" }),
              item("s3", { src: "media:portrait" }),
            ],
            { synchronized: true },
          ),
          activation: activation(1),
          timing: {
            groupId: "group-1",
            anchorMs: Date.parse(WALL) - 14_000,
            durationsMs: [10_000, 10_000, 10_000],
            clockOffsetMs: 0,
          },
        },
      },
      { checkpoint: "joined", visual: true },
      { stepWall: -3_600_000 },
      { advance: 5_990 },
      { checkpoint: "before-boundary" },
      { advance: 20 },
      { checkpoint: "after-boundary", visual: true },
      { command: "skip-item" },
      { checkpoint: "skip-ignored" },
    ],
  },
  {
    name: "span",
    description:
      "Span panels: one image cropped to the left and right panels of a two-panel canvas, and a Layout background cropped to a panel.",
    steps: [
      {
        present: {
          presentation: playing([
            item("span-left", {
              src: "media:landscape",
              fitMode: "cover",
              viewport: panel(0),
            }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "left-panel", visual: true },
      {
        present: {
          presentation: playing([
            item("span-right", {
              src: "media:landscape",
              fitMode: "cover",
              viewport: panel(960),
            }),
          ]),
          activation: activation(2),
        },
      },
      { checkpoint: "right-panel", visual: true },
      {
        present: {
          presentation: playing([
            item("span-layout", {
              kind: "layout",
              durationMs: null,
              layout: {
                canvasWidth: 960,
                canvasHeight: 1080,
                background: "#0B1220",
                backgroundImage: "media:landscape",
                backgroundImageViewport: {
                  x: 960,
                  y: 0,
                  width: 960,
                  height: 1080,
                  canvasWidth: 1920,
                  canvasHeight: 1080,
                },
                zones: [],
              },
            }),
          ]),
          activation: activation(3),
        },
      },
      { checkpoint: "layout-panel", visual: true },
    ],
  },
  {
    name: "layout",
    description:
      "Layout zones: render tree, image, rotating playlist and an empty zone.",
    steps: [
      {
        present: {
          presentation: playing([
            item("layout-1", { kind: "layout", durationMs: null, layout }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "layout", visual: true },
      { advance: 5_000 },
      { checkpoint: "zone-rotated", visual: true },
    ],
  },
  {
    name: "layout-primitives",
    description:
      "Layout text and shapes: vertical alignment, borders, corners, auto-fit, line limit, and the same look on a 4K canvas.",
    legacy: false,
    steps: [
      ...[1, 2].flatMap((unit) => [
        {
          present: {
            presentation: playing([
              item(`primitives-${unit}`, {
                kind: "layout",
                durationMs: null,
                layout: layoutPrimitives(unit),
              }),
            ]),
            activation: activation(unit),
          },
        },
        { checkpoint: unit === 1 ? "full-hd" : "uhd", visual: true },
      ]),
    ],
  },
  {
    name: "layout-effects",
    description:
      "Gradients, italics, shadows and turned placements, on one screen and on the right panel of a wall. Snapshots show them at rest, without entrances.",
    legacy: false,
    steps: [
      ...[0, 960].flatMap((offset, index) => [
        {
          present: {
            presentation: playing([
              item(`effects-${index}`, {
                kind: "layout",
                durationMs: null,
                layout: layoutEffects(offset),
              }),
            ]),
            activation: activation(index + 1),
          },
        },
        { checkpoint: index === 0 ? "screen" : "wall-panel", visual: true },
      ]),
    ],
  },
  {
    name: "layout-crop",
    description:
      "One picture in five boxes: filled, moved to each side, zoomed into a corner, and zoomed in a turned box.",
    legacy: false,
    steps: [
      {
        present: {
          presentation: playing([
            item("layout-crop", {
              kind: "layout",
              durationMs: null,
              layout: {
                canvasWidth: 1920,
                canvasHeight: 1080,
                background: "#16324D",
                zones: [
                  { x: 40, y: 40, width: 400, height: 1000 },
                  { x: 480, y: 40, crop: { x: 0, y: 0.5, zoom: 1 } },
                  { x: 960, y: 40, crop: { x: 1, y: 0.5, zoom: 1 } },
                  { x: 480, y: 560, crop: { x: 1, y: 1, zoom: 3 } },
                  {
                    x: 1200,
                    y: 560,
                    rotation: 12,
                    radius: 60,
                    crop: { x: 0.25, y: 0.5, zoom: 2 },
                  },
                ].map(({ crop, ...box }, index) => ({
                  id: `crop-${index}`,
                  width: 440,
                  height: 480,
                  layer: index,
                  opacity: 1,
                  ...box,
                  image: {
                    src: "media:landscape",
                    fit: "cover",
                    ...(crop ? { crop } : {}),
                  },
                })),
              },
            }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "crops", visual: true },
    ],
  },
  {
    name: "layout-mixed",
    description:
      "A real image → component Widget → decoded video → compatibility Widget rotation, with a neighboring Widget held independently.",
    legacy: false,
    video: true,
    steps: [
      {
        present: {
          presentation: playing([
            item("mixed-layout", {
              kind: "layout",
              durationMs: null,
              layout: {
                canvasWidth: 1920,
                canvasHeight: 1080,
                background: "#000000",
                zones: [
                  {
                    id: "rotation",
                    x: 0,
                    y: 0,
                    width: 960,
                    height: 1080,
                    layer: 0,
                    opacity: 1,
                    loop: true,
                    playlistItems: [
                      {
                        id: "image",
                        kind: "image",
                        src: "media:landscape",
                        durationMs: 1000,
                        fit: "contain",
                        muted: true,
                        volume: 0,
                        loop: false,
                      },
                      {
                        id: "component",
                        kind: "widget",
                        widget: clockComponent({ style: "analog" }),
                        durationMs: 1000,
                      },
                      {
                        id: "video",
                        kind: "video",
                        src: "media:clip",
                        durationMs: null,
                        fit: "contain",
                        muted: true,
                        volume: 0,
                        loop: false,
                        videoEndOffsetMs: 3000,
                      },
                      {
                        id: "compatibility",
                        kind: "widget",
                        widget: {
                          background: "#16324D",
                          root: text("Zone Widget", {
                            fontSize: 72,
                            color: "#FFFFFF",
                          }),
                        },
                        durationMs: 1000,
                      },
                    ],
                  },
                  {
                    id: "neighbor",
                    x: 960,
                    y: 0,
                    width: 960,
                    height: 1080,
                    layer: 0,
                    opacity: 1,
                    loop: false,
                    playlistItems: [
                      {
                        id: "neighbor-clock",
                        kind: "widget",
                        widget: clockComponent({ style: "minimal" }),
                        durationMs: 1000,
                      },
                    ],
                  },
                ],
              },
            }),
          ]),
          activation: activation(1),
        },
      },
      {
        waitForEvidence: {
          kind: "layout-zone-rendered",
          zoneId: "rotation",
          count: 1,
        },
      },
      {
        waitForEvidence: {
          kind: "layout-zone-rendered",
          zoneId: "neighbor",
          count: 1,
        },
      },
      {
        assertZoneItems: [
          { zoneId: "rotation", itemId: "image" },
          { zoneId: "neighbor", itemId: "neighbor-clock" },
        ],
      },
      { assertWidgets: [{ type: "tilecast.clock" }] },
      { checkpoint: "mixed-image", visual: true },
      { advance: 1000 },
      {
        waitForEvidence: {
          kind: "layout-zone-rendered",
          zoneId: "rotation",
          count: 2,
        },
      },
      {
        assertZoneItems: [
          { zoneId: "rotation", itemId: "component" },
          { zoneId: "neighbor", itemId: "neighbor-clock" },
        ],
      },
      {
        assertWidgets: [{ type: "tilecast.clock" }, { type: "tilecast.clock" }],
      },
      { checkpoint: "mixed-component", visual: true },
      { advance: 1000 },
      {
        waitForEvidence: {
          kind: "layout-zone-rendered",
          zoneId: "rotation",
          count: 3,
        },
      },
      // A decoded first frame marks the zone rendered, but actual video
      // progress is reported separately. Wait for both before comparing
      // the engines' evidence at this checkpoint.
      {
        waitForEvidence: {
          kind: "video-progress",
          itemId: "mixed-layout",
          zoneId: "rotation",
        },
      },
      {
        assertZoneItems: [
          { zoneId: "rotation", itemId: "video" },
          { zoneId: "neighbor", itemId: "neighbor-clock" },
        ],
      },
      { assertWidgets: [{ type: "tilecast.clock" }] },
      { checkpoint: "mixed-video" },
      {
        waitForEvidence: {
          kind: "layout-zone-rendered",
          zoneId: "rotation",
          count: 4,
          timeoutMs: 20000,
        },
      },
      {
        assertZoneItems: [
          { zoneId: "rotation", itemId: "compatibility" },
          { zoneId: "neighbor", itemId: "neighbor-clock" },
        ],
      },
      { assertWidgets: [{ type: "tilecast.clock" }] },
      { checkpoint: "mixed-compatibility", visual: true },
      { advance: 1000 },
      {
        waitForEvidence: {
          kind: "layout-zone-rendered",
          zoneId: "rotation",
          count: 5,
        },
      },
      {
        assertZoneItems: [
          { zoneId: "rotation", itemId: "image" },
          { zoneId: "neighbor", itemId: "neighbor-clock" },
        ],
      },
      { checkpoint: "mixed-loop", visual: true },
    ],
  },
  {
    name: "widget-compat",
    description: "The stable current-widget compatibility fixture.",
    steps: [
      {
        present: {
          presentation: playing([
            item("widget-1", {
              kind: "widget",
              durationMs: null,
              widget: compatWidget,
            }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "widget", visual: true },
      { advance: 30_000 },
      { checkpoint: "widget-alive" },
    ],
  },
  {
    name: "widget-component",
    description:
      "A first-class Widget (Clock V2) fullscreen and in three Layout zones under the unmodified runtime CSP: shadow DOM, adopted stylesheets, container units and queries, and the corrected clock.",
    steps: [
      // The host's corrected clock runs 90 s ahead of the local clock.
      { plugins: { plugins: [], clockOffsetMs: 90_000 } },
      {
        present: {
          presentation: playing([
            item("clock-1", {
              kind: "widget",
              durationMs: null,
              widget: clockComponent({ showSeconds: true }),
            }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "fullscreen", visual: true },
      {
        assertWidgets: [
          {
            type: "tilecast.clock",
            textIncludes: ["16:01", "30", "Tuesday, September 1"],
            // 4.6cqmin of a 1280 × 720 box: container units resolve.
            styles: [
              { selector: ".tc-root", property: "font-size", value: "33.12px" },
            ],
          },
        ],
      },
      { advance: 1_000 },
      { checkpoint: "ticked" },
      {
        present: {
          presentation: playing([
            item("layout-clocks", {
              kind: "layout",
              durationMs: null,
              layout: componentLayout,
            }),
          ]),
          activation: activation(2),
        },
      },
      { checkpoint: "layout", visual: true },
      {
        assertWidgets: [
          {
            type: "tilecast.clock",
            textIncludes: ["16:01", "Tuesday, September 1"],
            // Landscape zone: the dial sits beside the text.
            styles: [
              { selector: ".analog", property: "flex-direction", value: "row" },
            ],
          },
          {
            type: "tilecast.clock",
            textIncludes: ["Tokyo", "01", "Wed, Sep 2"],
            // Tall sidebar: hours over minutes.
            styles: [
              { selector: ".hm", property: "flex-direction", value: "column" },
            ],
          },
          {
            type: "tilecast.clock",
            textIncludes: ["4:01", "PM"],
            // Wide strip: one row.
            styles: [
              { selector: ".stack", property: "flex-direction", value: "row" },
            ],
          },
        ],
      },
    ],
  },
  {
    name: "event-scroller",
    description:
      "Event Scroller under the runtime CSP: offline expiry and cap refill, static reduced motion, fullscreen board and adaptive Layout rail.",
    steps: [
      {
        present: {
          presentation: playing([
            item("events-fullscreen", {
              kind: "widget",
              durationMs: null,
              widget: eventScrollerComponent(),
            }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "fullscreen", visual: true },
      {
        assertWidgets: [
          {
            type: "tilecast.event-scroller",
            textIncludes: ["WILDCAT ATHLETICS", "JV Volleyball", "5:30 PM"],
            styles: [
              {
                selector: ".track",
                property: "flex-direction",
                value: "column",
              },
              { selector: ".track", property: "animation-name", value: "none" },
              { selector: ".track", property: "transform", value: "none" },
            ],
          },
        ],
      },
      {
        present: {
          presentation: playing([
            item("events-clock", {
              kind: "widget",
              durationMs: null,
              widget: eventScrollerComponent(
                { maximumItems: 1 },
                scrollerBoundaryDocuments,
              ),
            }),
          ]),
          activation: activation(2),
        },
      },
      { checkpoint: "cached-current" },
      {
        assertWidgets: [
          { type: "tilecast.event-scroller", textIncludes: ["Current event"] },
        ],
      },
      { advance: 5008 },
      { checkpoint: "expired-refilled" },
      {
        assertWidgets: [
          { type: "tilecast.event-scroller", textIncludes: ["Next event"] },
        ],
      },
      {
        present: {
          presentation: playing([
            item("events-layout", {
              kind: "layout",
              durationMs: null,
              layout: {
                canvasWidth: 1920,
                canvasHeight: 1080,
                background: "#0e141b",
                zones: [
                  {
                    id: "board",
                    x: 60,
                    y: 60,
                    width: 1200,
                    height: 650,
                    layer: 1,
                    opacity: 1,
                    component: eventScrollerComponent(),
                  },
                  {
                    id: "sidebar",
                    x: 1340,
                    y: 60,
                    width: 500,
                    height: 960,
                    layer: 1,
                    opacity: 1,
                    component: eventScrollerComponent({
                      heading: "",
                      showLocation: true,
                      showCategory: true,
                    }),
                  },
                  {
                    id: "rail",
                    x: 60,
                    y: 810,
                    width: 1200,
                    height: 180,
                    layer: 1,
                    opacity: 1,
                    component: eventScrollerComponent({ heading: "" }),
                  },
                ],
              },
            }),
          ]),
          activation: activation(3),
        },
      },
      { checkpoint: "layout", visual: true },
      {
        assertWidgets: [
          {
            type: "tilecast.event-scroller",
            textIncludes: ["JV Volleyball"],
            styles: [
              {
                selector: ".track",
                property: "flex-direction",
                value: "column",
              },
            ],
          },
          {
            type: "tilecast.event-scroller",
            textIncludes: ["JV Volleyball"],
            styles: [
              { selector: ".location", property: "display", value: "none" },
              { selector: ".category", property: "display", value: "none" },
            ],
          },
          {
            type: "tilecast.event-scroller",
            textIncludes: ["JV Volleyball"],
            styles: [
              { selector: ".track", property: "flex-direction", value: "row" },
            ],
          },
        ],
      },
      {
        present: {
          presentation: playing([
            item("events-sizing", {
              kind: "widget",
              durationMs: null,
              widget: eventScrollerComponent({
                textScale: 160,
                headingScale: 120,
                rowLayout: "natural",
                rowSpacing: 0,
                contentPadding: 0,
                headingSpacing: 0,
              }),
            }),
          ]),
          activation: activation(4),
        },
      },
      { checkpoint: "author-sizing", visual: true },
      {
        assertWidgets: [
          {
            type: "tilecast.event-scroller",
            textIncludes: ["WILDCAT ATHLETICS", "JV Volleyball"],
            styles: [
              { selector: ".board", property: "padding-top", value: "0px" },
              { selector: ".row", property: "padding-top", value: "0px" },
              { selector: ".row", property: "padding-bottom", value: "0px" },
              { selector: ".heading", property: "margin-bottom", value: "0px" },
              {
                selector: ".heading",
                property: "padding-bottom",
                value: "0px",
              },
              { selector: ".group", property: "align-content", value: "start" },
            ],
          },
        ],
      },
    ],
  },
  {
    name: "widget-catalog",
    legacy: false,
    description:
      "Every bundled Widget renders its default fixture fullscreen as a schema 3 component under the unmodified runtime CSP.",
    steps: catalogWidgets().flatMap((widget, index, widgets) => {
      const id = `catalog-${widget.component.type.replaceAll(".", "-")}`;
      // Each fixture's data is dated for its own "now": move the wall clock
      // there, so the Widget judges freshness as its own tests do.
      const wall =
        index === 0 ? Date.parse(WALL) : fixtureNow(widgets[index - 1]);
      const step = fixtureNow(widget) - wall;
      return [
        ...(step === 0 ? [] : [{ stepWall: step }]),
        {
          present: {
            presentation: playing([
              item(id, {
                kind: "widget",
                durationMs: null,
                widget: catalogComponent(widget),
              }),
            ]),
            activation: activation(index + 1),
          },
        },
        { waitForEvidence: { kind: "widget-shown", itemId: id } },
        { checkpoint: id, visual: true },
        { assertWidgets: [{ type: widget.component.type }] },
      ];
    }),
  },
  {
    name: "widget-empty-policy",
    legacy: false,
    description:
      "Component presentation schema 3: an empty skip-eligible Widget gives its fullscreen slot to the next item and reports widget-empty; a render Widget stays; an all-empty playlist pauses one lap; a synchronized group and a Layout zone keep their timelines.",
    steps: [
      {
        present: {
          presentation: playing([
            listItem("empty-skip", "skip-eligible"),
            item("after-skip", { src: "media:landscape" }),
          ]),
          activation: activation(1),
        },
      },
      { waitForEvidence: { kind: "widget-empty", itemId: "empty-skip" } },
      // The skip is due at once on the manual clock.
      { advance: 0 },
      { waitForEvidence: { kind: "image-shown", itemId: "after-skip" } },
      { checkpoint: "skipped", visual: true },
      {
        present: {
          presentation: playing([
            listItem("empty-render", "render"),
            item("after-render", { src: "media:landscape" }),
          ]),
          activation: activation(2),
        },
      },
      { waitForEvidence: { kind: "widget-shown", itemId: "empty-render" } },
      { checkpoint: "rendered-empty", visual: true },
      // The same Widget with data, as the next manifest carries it.
      {
        present: {
          presentation: playing([
            listItem("populated", "skip-eligible", listFixture),
            item("after-populated", { src: "media:landscape" }),
          ]),
          activation: activation(3),
        },
      },
      { waitForEvidence: { kind: "widget-shown", itemId: "populated" } },
      { checkpoint: "populated", visual: true },
      {
        assertWidgets: [{ type: "tilecast.list", textIncludes: ["Projects"] }],
      },
      {
        present: {
          presentation: playing([
            listItem("all-empty-a", "skip-eligible"),
            listItem("all-empty-b", "skip-eligible"),
          ]),
          activation: activation(4),
        },
      },
      { waitForEvidence: { kind: "widget-empty", itemId: "all-empty-a" } },
      { advance: 0 },
      { waitForEvidence: { kind: "widget-empty", itemId: "all-empty-b" } },
      { checkpoint: "all-empty-lap" },
      // The lap pauses for 30 s before it tries the playlist again.
      { advance: 29_000 },
      { checkpoint: "all-empty-paused" },
      { advance: 1_000 },
      { waitForEvidence: { kind: "widget-empty", itemId: "all-empty-a" } },
      { checkpoint: "all-empty-retried" },
      {
        present: {
          presentation: playing(
            [
              listItem("sync-empty", "skip-eligible"),
              item("sync-next", { src: "media:landscape" }),
            ],
            { synchronized: true },
          ),
          activation: activation(5),
          timing: {
            groupId: "group-1",
            // The steps above advanced the clock 30 s: the group starts now,
            // on the empty Widget.
            anchorMs: Date.parse(WALL) + 30_000,
            durationsMs: [10_000, 10_000],
            clockOffsetMs: 0,
          },
        },
      },
      // A grouped screen never skips: the shared timeline owns the slot.
      { advance: 9_000 },
      { checkpoint: "sync-holds" },
      { advance: 1_010 },
      { checkpoint: "sync-boundary", visual: true },
      {
        present: {
          presentation: playing([
            item("layout-empty", {
              kind: "layout",
              durationMs: null,
              layout: {
                canvasWidth: 1920,
                canvasHeight: 1080,
                background: "#0B1220",
                zones: [
                  {
                    id: "zone-list",
                    x: 80,
                    y: 60,
                    width: 1100,
                    height: 960,
                    layer: 1,
                    opacity: 1,
                    component: listComponent("skip-eligible"),
                  },
                  {
                    id: "zone-clock",
                    x: 1260,
                    y: 60,
                    width: 580,
                    height: 960,
                    layer: 1,
                    opacity: 1,
                    component: clockComponent({}),
                  },
                ],
              },
            }),
          ]),
          activation: activation(6),
        },
      },
      { waitForEvidence: { kind: "layout-shown", itemId: "layout-empty" } },
      { advance: 30_000 },
      { checkpoint: "layout-zone-keeps-slot", visual: true },
    ],
  },
  {
    name: "data-expiry",
    legacy: false,
    description:
      "Data Source values leave a mounted Widget and a Layout zone at their hard expiry, and do not come back when the host starts the same content again.",
    steps: [
      {
        present: {
          presentation: playing([
            item("expiring", {
              kind: "widget",
              durationMs: null,
              widget: { widgetAssetId: "expiring-widget" },
            }),
          ]),
          projection: expiringProjection,
          activation: activation(1),
        },
      },
      { checkpoint: "before" },
      {
        assertWidgets: [
          { type: "tilecast.event-scroller", textIncludes: ["Next event"] },
        ],
      },
      { advance: 5_000 },
      { advance: 0 },
      { checkpoint: "expired" },
      {
        assertWidgets: [
          {
            type: "tilecast.event-scroller",
            textExcludes: ["Current event", "Next event"],
          },
        ],
      },
      {
        present: {
          presentation: playing([
            item("expiring-layout", {
              kind: "layout",
              durationMs: null,
              layout: { layoutId: "expiring-layout" },
            }),
          ]),
          projection: expiringProjection,
          activation: activation(2),
        },
      },
      { checkpoint: "restarted" },
      {
        assertWidgets: [
          {
            type: "tilecast.event-scroller",
            textExcludes: ["Current event", "Next event"],
          },
        ],
      },
    ],
  },
  {
    name: "outside-hours",
    description:
      "Outside active hours: custom text, the bouncing logo and black.",
    steps: [
      {
        present: {
          presentation: {
            state: "sleep",
            display: "custom_text",
            text: "See you tomorrow",
            textColor: "#F5F7FA",
          },
          activation: activation(1),
        },
      },
      { checkpoint: "custom-text", visual: true },
      {
        present: {
          presentation: { state: "sleep", display: "bouncing_logo" },
          activation: activation(2),
        },
      },
      { checkpoint: "bouncing-logo", visual: true },
      {
        present: {
          presentation: { state: "sleep", display: "black" },
          activation: activation(3),
        },
      },
      { checkpoint: "black", visual: true },
    ],
  },
  {
    name: "takeover",
    // Needs a feature the pre-migration bridge did not have, or a long real-time run.
    legacy: false,
    description:
      "A takeover interrupts playback and the schedule resumes after it.",
    steps: [
      {
        present: {
          presentation: playing([
            item("sched-a", { src: "media:landscape" }),
            item("sched-b", { src: "media:square" }),
          ]),
          activation: activation(1),
        },
      },
      { checkpoint: "scheduled" },
      { advance: 4_000 },
      {
        present: {
          presentation: playing(
            [item("takeover", { src: "media:portrait", durationMs: null })],
            { takeover: true },
          ),
          activation: activation(2),
        },
      },
      { checkpoint: "takeover", visual: true },
      { advance: 60_000 },
      { checkpoint: "takeover-holds" },
      {
        present: {
          presentation: playing([
            item("sched-a", { src: "media:landscape" }),
            item("sched-b", { src: "media:square" }),
          ]),
          activation: activation(3),
        },
      },
      { checkpoint: "resumed" },
    ],
  },
  {
    name: "plugins",
    description: "Countdown bar and emergency ticker priority over content.",
    steps: [
      {
        present: {
          presentation: playing([
            item("under", { src: "media:square", durationMs: null }),
          ]),
          activation: activation(1),
        },
      },
      { plugins: { plugins: [countdown] } },
      { advance: 0 },
      { checkpoint: "countdown", visual: true },
      { plugins: { plugins: [countdown, ticker] } },
      { advance: 0 },
      { checkpoint: "ticker-wins", visual: true },
      { plugins: { plugins: [] } },
      { advance: 1_000 },
      { checkpoint: "cleared", visual: true },
    ],
  },
  {
    name: "plugin-state",
    // Plugin API v2 state travels beside Plugin API 1 entries on its own
    // channel. No bundled plugin owns this entry, so the Runtime keeps it and
    // does nothing visible; what the fixture proves is that state arriving,
    // changing and clearing never restarts playback or disturbs a Plugin API 1
    // entry, on every host that forwards plugin_state.
    legacy: false,
    description:
      "Plugin API v2 state next to a v1 plugin: a plugin-only update restarts nothing.",
    capabilities: { pluginState: true },
    steps: [
      {
        present: {
          presentation: playing([
            item("under", { src: "media:square", durationMs: null }),
          ]),
          activation: activation(1),
        },
      },
      { plugins: { plugins: [countdown, stateEntry("Lobby")] } },
      { advance: 0 },
      { checkpoint: "state-beside-v1-plugin", visual: true },
      { plugins: { plugins: [countdown, stateEntry("Gym")] } },
      { advance: 0 },
      { checkpoint: "plugin-only-update" },
      { plugins: { plugins: [countdown] } },
      { advance: 0 },
      { checkpoint: "state-cleared" },
      { plugins: { plugins: [] } },
      { advance: 1_000 },
      { checkpoint: "all-cleared" },
    ],
  },
  {
    name: "identify",
    description: "The identify overlay over content, then gone.",
    steps: [
      {
        present: {
          presentation: playing([
            item("under", { src: "media:landscape", durationMs: null }),
          ]),
          activation: activation(1),
        },
      },
      { identify: { name: "Library Lobby", durationSeconds: 10 } },
      { checkpoint: "identify", visual: true },
      { advance: 10_000 },
      { checkpoint: "identify-gone" },
    ],
  },
  {
    name: "remote-web-guards",
    // No isolated remote web host exists in conformance (the fake host
    // leaves capabilities.remoteWeb null), so every remote surface must
    // fail closed here on every engine. Checkpoints are state-only: remote
    // web content is never pixel-compared.
    legacy: false,
    description:
      "A Website and YouTube without an isolated host fail with a typed error and never take the screen; other content plays on.",
    steps: [
      {
        present: {
          presentation: playing([websiteItem("site")]),
          activation: activation(1),
        },
      },
      { advance: 1_000 },
      { checkpoint: "website-unavailable" },
      {
        present: {
          presentation: playing([youtubeItem("trailer")]),
          activation: activation(2),
        },
      },
      { advance: 1_000 },
      { checkpoint: "youtube-unavailable" },
      {
        present: {
          presentation: playing([item("ok", { src: "media:square" })]),
          activation: activation(3),
        },
      },
      { checkpoint: "image-plays" },
    ],
  },
  {
    name: "projection-rejected",
    // Needs a feature the pre-migration bridge did not have, or a long real-time run.
    legacy: false,
    description:
      "A widget reference without a projection context is rejected, not shown partially.",
    steps: [
      {
        present: {
          presentation: playing([
            item("ok", { src: "media:square", durationMs: null }),
          ]),
          activation: activation(1),
        },
      },
      {
        present: {
          presentation: playing([
            item("ref", {
              kind: "widget",
              widget: { widgetAssetId: "missing" },
            }),
          ]),
          activation: activation(2),
        },
      },
      { checkpoint: "kept-previous" },
    ],
  },
].map((fixture) => ({ wallClock: WALL, viewport: VIEWPORT, ...fixture }));
