import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeSupportV1 } from "@tilecast/player-runtime/host-contract";
import { PlayerAPI, serverUnreachable } from "./api";
import {
  reconcileSelection,
  type ReconcileDependencies,
  type ReconcileMemory,
} from "./reconcile";
import { openDatabase } from "./storage/database";
import { IndexedObjects } from "./storage/index";
import { activeGrant, loadActivation } from "./storage/activation";
import { memoryStore } from "./test-support/memory-store";
import { advanceAgenda, prepareAgenda, validateIntervals } from "./agenda";
import { VerifiedStore } from "./storage/verified-store";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bytes = (n: number) => `asset ${n} bytes`;
const digestOf = (n: number) =>
  createHash("sha256").update(bytes(n)).digest("hex");
const asset = (n: number, mimeType = "image/png", windows = {}) => ({
  ...windows,
  assetId: id(n),
  variantId: id(n + 100),
  mimeType,
  sha256: digestOf(n),
  fileSize: bytes(n).length,
  downloadPath: `/api/v1/player/assets/${id(n)}/variants/${id(n + 100)}`,
});
const item = (n: number) => ({
  id: id(n + 200),
  assetId: id(n),
  variantId: id(n + 100),
  assetType: "image",
  fitMode: "contain",
  transition: "none",
  audioEnabled: false,
  volume: 0,
  deliveryPolicy: "download",
});
const PLAYLIST_A = id(901);
const PLAYLIST_B = id(902);
const clock = { ms: Date.now() };
type Windows = Record<number, { availableFrom?: string; expiresAt?: string }>;
const manifest = (version = 1, windows: Windows = {}) => ({
  schemaVersion: 17,
  manifestVersion: version,
  screenId: id(1),
  generatedAt: "2026-10-01T00:00:00Z",
  mode: "presentation",
  serverTime: new Date(clock.ms).toISOString(),
  schedules: [],
  websites: [],
  widgets: [],
  dataSources: [],
  layouts: [],
  plugins: [],
  // Eight assets are in the manifest. A Screen shows one playlist at a time.
  assets: [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
    asset(n, "image/png", windows[n] ?? {}),
  ),
  playlists: [
    { id: PLAYLIST_A, revision: 1, name: "A", items: [item(1), item(2)] },
    { id: PLAYLIST_B, revision: 1, name: "B", items: [item(3), item(4)] },
  ],
});

const FRAME_BODY = "<!doctype html><html><body>scores</body></html>";
const FRAME_DIGEST = createHash("sha256").update(FRAME_BODY).digest("hex");
const FRAME_PACKAGE = "e".repeat(64);
const WIDGET_ASSET = id(500);
const PLAYLIST_WIDGET = id(903);
const FRAME_PATH =
  "/api/v1/player/packages/acme.athletics/widgets/scoreboard/frame";
const frameSupport: RuntimeSupportV1 = {
  presentationSchemas: [3],
  declarativeCapabilities: {},
  widgetComponents: { "widget.external-runtime": 2 },
};
const widgetManifest = (): Record<string, unknown> => {
  const base = manifest(1);
  return {
    ...base,
    widgets: [
      {
        assetId: WIDGET_ASSET,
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
              digest: `sha256:${FRAME_PACKAGE}`,
              frame: {
                sha256: FRAME_DIGEST,
                fileSize: FRAME_BODY.length,
                downloadPath: FRAME_PATH,
              },
            },
          },
        },
      },
    ],
    playlists: [
      ...base.playlists,
      {
        id: PLAYLIST_WIDGET,
        revision: 1,
        name: "Widget",
        items: [
          {
            id: id(950),
            assetId: WIDGET_ASSET,
            variantId: null,
            assetType: "widget",
            fitMode: "contain",
            transition: "none",
            audioEnabled: false,
            volume: 0,
            deliveryPolicy: "download",
          },
        ],
      },
    ],
  };
};

const PLUGIN_FRAME_BODY = "<!doctype html><html><body>badge</body></html>";
const PLUGIN_FRAME_DIGEST = createHash("sha256")
  .update(PLUGIN_FRAME_BODY)
  .digest("hex");
const PLUGIN_FRAME_PATH =
  "/api/v1/player/packages/acme.presence/plugins/badge/frame";
const externalPlugin = (state: Record<string, unknown>) => ({
  id: "acme.presence.badge",
  type: "external_plugin",
  version: 1,
  definitionVersion: 1,
  package: {
    packageId: "acme.presence",
    packageDigest: `sha256:${"f".repeat(64)}`,
    contributionId: "acme.presence.badge",
    frame: {
      sha256: PLUGIN_FRAME_DIGEST,
      fileSize: PLUGIN_FRAME_BODY.length,
      downloadPath: PLUGIN_FRAME_PATH,
    },
  },
  runtime: { tier: "live", surfaces: ["strip.bottom"] },
  state,
  validUntil: new Date(clock.ms + 120_000).toISOString(),
});

function server(
  selectedPlaylist: string | null,
  windows: Windows = {},
  manifestOverride?: Record<string, unknown>,
) {
  const downloads: string[] = [];
  let current = selectedPlaylist;
  let failing: string | undefined;
  let selectionVersion: number | undefined;
  let selectionSource = "assignment";
  let manifests: Record<string, unknown>[] = [];
  const transport = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://signage.example.org");
    const path = url.pathname;
    const ok = (data: unknown) =>
      new Response(JSON.stringify({ data }), { status: 200 });
    if (path === "/api/v1/player/manifest")
      return ok(manifests.shift() ?? manifestOverride ?? manifest(1, windows));
    if (path === "/api/v1/player/config")
      return ok({
        configRevision: 1,
        branding: {},
        playback: {},
        website: {},
        cache: {},
      });
    if (path === "/api/v1/player/browser/selection")
      return ok({
        at: new Date(clock.ms).toISOString(),
        current: current
          ? {
              selected: {
                source: selectionSource,
                contentType: "playlist",
                contentId: current,
                ...(selectionSource === "takeover"
                  ? { selectionId: id(990) }
                  : {}),
              },
              ...(selectionVersion === undefined
                ? {}
                : { synchronization: { manifestVersion: selectionVersion } }),
            }
          : {},
      });
    downloads.push(path);
    if (failing && path.includes(failing))
      return new Response("nope", { status: 500 });
    if (path === FRAME_PATH) return new Response(FRAME_BODY, { status: 200 });
    if (path === PLUGIN_FRAME_PATH)
      return new Response(PLUGIN_FRAME_BODY, { status: 200 });
    const n = [1, 2, 3, 4, 5, 6, 7, 8].find((value) =>
      path.includes(id(value)),
    )!;
    return new Response(bytes(n), { status: 200 });
  }) as typeof fetch;
  return {
    api: new PlayerAPI(transport),
    downloads,
    select: (value: string | null) => (current = value),
    fail: (value: string | undefined) => (failing = value),
    manifestSequence: (value: Record<string, unknown>[]) => (manifests = value),
    selectionVersion: (value: number) => (selectionVersion = value),
    takeover: (value: string) => {
      current = value;
      selectionSource = "takeover";
    },
  };
}

async function setup(
  selectedPlaylist: string | null,
  windows: Windows = {},
  manifestOverride?: Record<string, unknown>,
  support?: RuntimeSupportV1,
) {
  clock.ms = Date.now();
  const database = await openDatabase(new IDBFactory());
  const memory = memoryStore();
  const remote = server(selectedPlaylist, windows, manifestOverride);
  const index = new IndexedObjects(database);
  const reconcileMemory: ReconcileMemory = {
    key: "",
    generation: 0,
    validUntilMs: null,
    clockOffsetMs: 0,
  };
  const reconcile = (
    reanchor = false,
    holdsChange?: ReconcileDependencies["holdsChange"],
  ) =>
    reconcileSelection(
      {
        reanchor,
        holdsChange,
        api: remote.api,
        database,
        files: memory.files,
        index,
        binding: {
          slotId: "slot",
          bindingId: "binding",
          serverInstallationId: "server",
        },
        support: () => support,
        signal: new AbortController().signal,
        storeOptions: {},
        exclusively: (run) => run(),
        now: () => clock.ms,
      },
      reconcileMemory,
    );
  return { database, memory, remote, reconcile, memoryState: reconcileMemory };
}

beforeEach(() => {
  vi.stubGlobal("location", { origin: "https://signage.example.org" });
});

describe("exact-closure reconciliation", () => {
  it.each([401, 403])(
    "never treats %i as an outage, including a media denial or non-JSON response",
    async (status) => {
      const api = new PlayerAPI(async () => new Response("denied", { status }));
      for (const request of [
        api.request("/api/v1/player/manifest"),
        api.media("/api/v1/player/assets/a"),
      ]) {
        const error = await request.catch((error) => error);
        expect(error).toMatchObject({ status });
        expect(serverUnreachable(error)).toBe(false);
      }
    },
  );
  it("pins only upcoming winners and grants them only at the Server boundary", async () => {
    const h = await setup(PLAYLIST_A);
    const result = await h.reconcile();
    if (!result.changed) throw new Error("Initial activation missing");
    const start = clock.ms + 60_000;
    const end = start + 120_000;
    const interval = {
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      selected: {
        source: "schedule",
        contentType: "playlist",
        contentId: PLAYLIST_B,
        selectionId: id(711),
      },
    };
    result.plan.input.nextEvaluationAt = new Date(start);
    result.upcoming = [interval];
    const index = new IndexedObjects(h.database);
    const store = new VerifiedStore(index, h.memory.files, 1024);
    const prepare = (limit: number) =>
      prepareAgenda(
        h.database,
        index,
        new VerifiedStore(index, h.memory.files, limit),
        result.activation,
        result,
        (path) => h.remote.api.media(path, new AbortController().signal),
      );
    await expect(prepare(26)).rejects.toThrow(/cache limit/);
    expect(h.remote.downloads).toHaveLength(2);
    h.remote.fail(id(4));
    await expect(prepare(1024)).rejects.toThrow();
    expect((await loadActivation(h.database, "slot"))?.agenda).toBeUndefined();
    expect((await loadActivation(h.database, "slot"))?.activationId).toBe(
      result.activation.activationId,
    );
    h.remote.fail(undefined);
    await prepare(1024);
    const active = (await loadActivation(h.database, "slot"))!;
    expect((await index.get(digestOf(3)))?.pins).toEqual(["active:slot"]);
    expect(await index.get(digestOf(5))).toBeUndefined();
    expect(
      active.presentation.projection?.media.some((m) => m.assetId === id(3)),
    ).toBe(false);
    const advance = (at: number) =>
      advanceAgenda(h.database, store, active, at);
    expect(await advance(start - 1)).toBeUndefined();
    expect(await advance(end)).toBeUndefined();
    const promoted = await advance(start);
    expect(await advance(start)).toBeUndefined();
    expect(promoted?.policy?.selection?.scheduleId).toBe(id(711));
    expect(promoted?.resources.map((r) => r.assetId)).toEqual([id(3), id(4)]);
    expect(promoted?.generation).toBe(active.generation + 1);
    for (const binding of active.presentation.projection!.media)
      expect(await activeGrant(h.database, binding.uri)).toBeUndefined();
  });

  it("keeps the prepared prefix of a long agenda and resumes it after a failure", async () => {
    const PLAYLIST_C = id(904);
    const base = manifest(1);
    const h = await setup(
      PLAYLIST_A,
      {},
      {
        ...base,
        playlists: [
          ...base.playlists,
          { id: PLAYLIST_C, revision: 1, name: "C", items: [item(5), item(6)] },
        ],
      },
    );
    const result = await h.reconcile();
    if (!result.changed) throw new Error("Initial activation missing");
    const start = clock.ms + 60_000;
    const middle = start + 6 * 60 * 60_000;
    const end = clock.ms + 24 * 60 * 60_000;
    const selected = (contentId: string, n: number) => ({
      source: "schedule",
      contentType: "playlist",
      contentId,
      selectionId: id(n),
    });
    result.plan.input.nextEvaluationAt = new Date(start);
    result.upcoming = [
      {
        start: new Date(start).toISOString(),
        end: new Date(middle).toISOString(),
        selected: selected(PLAYLIST_B, 721),
      },
      {
        start: new Date(middle).toISOString(),
        end: new Date(end).toISOString(),
        selected: selected(PLAYLIST_C, 722),
      },
    ];
    const index = new IndexedObjects(h.database);
    const prepare = (limit: number) =>
      prepareAgenda(
        h.database,
        index,
        new VerifiedStore(index, h.memory.files, limit),
        result.activation,
        result,
        (path) => h.remote.api.media(path, new AbortController().signal),
      );
    const fetched = (n: number) =>
      h.remote.downloads.filter((path) => path.includes(id(n))).length;
    const saved = async () =>
      (await loadActivation(h.database, "slot"))?.agenda?.intervals.map(
        (interval) => interval.selected?.contentId,
      );

    // The cache holds the active content and the next interval, not the
    // one after it: the agenda stops where the content stops fitting.
    expect((await prepare(52))?.intervals).toHaveLength(1);
    expect(await saved()).toEqual([PLAYLIST_B]);
    expect(fetched(5)).toBe(0);

    // A later interval that cannot download keeps the earlier one.
    h.remote.fail(id(5));
    expect((await prepare(1024))?.intervals).toHaveLength(1);
    expect(await saved()).toEqual([PLAYLIST_B]);

    // After reconnection the rest is fetched; nothing prepared is refetched.
    h.remote.fail(undefined);
    expect((await prepare(1024))?.intervals).toHaveLength(2);
    expect(await saved()).toEqual([PLAYLIST_B, PLAYLIST_C]);
    expect(fetched(3)).toBe(1);
    expect(fetched(5)).toBe(2);
    // Preparation holds no pins of its own once the agenda is saved.
    for (const n of [3, 5])
      expect((await index.get(digestOf(n)))?.pins).toEqual(["active:slot"]);
  });

  it("accepts the shared 24-hour forecast and nothing past it", () => {
    const fixtures = JSON.parse(
      readFileSync(
        new URL(
          "../../../packages/manifest-schema/schedule-forecast-fixtures.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as {
      from: string;
      segments: {
        start: string;
        end: string;
        scheduleId?: string;
        playlistId: string;
      }[];
    }[];
    for (const { from, segments } of fixtures) {
      const upcoming = segments.slice(1).map((segment) => ({
        start: segment.start,
        end: segment.end,
        selected: {
          source: segment.scheduleId ? "schedule" : "assignment",
          contentType: "playlist",
          contentId: segment.playlistId,
          ...(segment.scheduleId ? { selectionId: segment.scheduleId } : {}),
        },
      }));
      const next = Date.parse(upcoming[0]!.start);
      expect(validateIntervals(upcoming, next, Date.parse(from))).toBe(true);
      const beyond = structuredClone(upcoming);
      beyond.at(-1)!.end = new Date(
        Date.parse(beyond.at(-1)!.end) + 1,
      ).toISOString();
      expect(validateIntervals(beyond, next, Date.parse(from))).toBe(false);
    }
  });

  it("refuses gaps, overlapping intervals, invalid selections and excessive lookahead", () => {
    const at = Date.parse("2026-11-01T05:50:00Z");
    const iso = (minutes: number) =>
      new Date(at + minutes * 60_000).toISOString();
    const first = { start: iso(1), end: iso(10) };
    const valid = (start: number, end: number) =>
      validateIntervals(
        [first, { start: iso(start), end: iso(end) }],
        Date.parse(first.start),
        at,
      );
    expect(valid(10, 30)).toBe(true);
    expect(valid(9, 30)).toBe(false);
    expect(valid(11, 30)).toBe(false);
    expect(valid(10, 24 * 60)).toBe(true);
    expect(valid(10, 24 * 60 + 1)).toBe(false);
    expect(valid(10, 10)).toBe(false);
    expect(
      validateIntervals(
        [
          {
            ...first,
            selected: {
              source: "unknown",
              contentType: "playlist",
              contentId: PLAYLIST_B,
            },
          },
        ],
        Date.parse(first.start),
        at,
      ),
    ).toBe(false);
  });

  it("reanchors unchanged playback after a clock step without rotating grants", async () => {
    const h = await setup(PLAYLIST_A);
    await h.reconcile();
    const previous = await loadActivation(h.database, "slot");
    h.remote.downloads.length = 0;
    const offset = 3_600_000;
    h.remote.manifestSequence([
      { ...manifest(), serverTime: new Date(clock.ms + offset).toISOString() },
    ]);
    const refresh = await h.reconcile(true);
    expect(refresh.changed && refresh.pluginOnly).toBe(true);
    const current = await loadActivation(h.database, "slot");
    expect(current?.activationId).toEqual(previous?.activationId);
    expect(current?.presentation).toEqual(previous?.presentation);
    expect(current?.plugins.clockOffsetMs).toBe(offset);
    expect(current?.policy?.clockOffsetMs).toBe(offset);
    expect(h.memoryState.clockOffsetMs).toBe(offset);
    expect(h.remote.downloads).toEqual([]);
  });

  it("rejects an invalid clock sample before replacing the current policy", async () => {
    const h = await setup(PLAYLIST_A);
    await h.reconcile();
    const previous = await loadActivation(h.database, "slot");
    h.remote.manifestSequence([{ ...manifest(), serverTime: "invalid" }]);
    await expect(h.reconcile(true)).rejects.toThrow("Invalid Server time");
    expect(await loadActivation(h.database, "slot")).toEqual(previous);
  });

  it("downloads only the resources the selected content needs", async () => {
    const h = await setup(PLAYLIST_A);
    const result = await h.reconcile();
    expect(result.changed).toBe(true);
    expect(h.remote.downloads.sort()).toEqual(
      [1, 2].map(
        (n) => `/api/v1/player/assets/${id(n)}/variants/${id(n + 100)}`,
      ),
    );
    // Assets 3-8 are in the manifest and were never requested.
    expect(h.remote.downloads.some((path) => path.includes(id(3)))).toBe(false);
    const stored = [...h.memory.bytes.keys()];
    expect(stored.sort()).toEqual([digestOf(1), digestOf(2)].sort());
    const activation = await loadActivation(h.database, "slot");
    expect(
      activation?.resources.map((resource) => resource.digest).sort(),
    ).toEqual([digestOf(1), digestOf(2)].sort());
  });

  it("downloads, verifies and grants the frames a widget playlist needs", async () => {
    const h = await setup(PLAYLIST_WIDGET, {}, widgetManifest(), frameSupport);
    const result = await h.reconcile();
    expect(result.changed).toBe(true);
    expect(h.remote.downloads).toContain(FRAME_PATH);
    expect([...h.memory.bytes.keys()]).toContain(FRAME_DIGEST);
    const activation = await loadActivation(h.database, "slot");
    expect(activation?.frames?.map((frame) => frame.frameDigest)).toEqual([
      FRAME_DIGEST,
    ]);
    const table = activation?.presentation.projection?.widgetFrames;
    expect(table).toHaveLength(1);
    expect(table![0]).toMatchObject({
      packageId: "acme.athletics",
      packageDigest: `sha256:${FRAME_PACKAGE}`,
      frameDigest: FRAME_DIGEST,
    });
    expect(table![0]!.uri).toMatch(/^\/player\/widget-frame\/1\//);
    expect(await activeGrant(h.database, table![0]!.uri)).toMatchObject({
      kind: "frame",
      digest: FRAME_DIGEST,
    });
  });

  it("needs no download or activation when nothing changed", async () => {
    const h = await setup(PLAYLIST_A);
    await h.reconcile();
    const before = h.remote.downloads.length;
    expect((await h.reconcile()).changed).toBe(false);
    expect(h.remote.downloads.length).toBe(before);
  });

  it("prepares only new resources when the Server selects other content", async () => {
    const h = await setup(PLAYLIST_A);
    await h.reconcile();
    h.remote.downloads.length = 0;
    h.remote.select(PLAYLIST_B);
    const result = await h.reconcile();
    expect(result.changed).toBe(true);
    expect(h.remote.downloads.every((path) => !path.includes(id(1)))).toBe(
      true,
    );
    expect(h.remote.downloads).toHaveLength(2);
    expect((await loadActivation(h.database, "slot"))?.generation).toBe(2);
  });

  it("never replaces the last good activation with a partly prepared one", async () => {
    const h = await setup(PLAYLIST_A);
    await h.reconcile();
    const first = await loadActivation(h.database, "slot");
    h.remote.select(PLAYLIST_B);
    h.remote.fail(id(4));
    await expect(h.reconcile()).rejects.toThrow();
    const after = await loadActivation(h.database, "slot");
    expect(after?.activationId).toBe(first?.activationId);
    expect(h.memoryState.generation).toBe(1);
    // The failure is retried, and once the resource arrives the switch happens.
    h.remote.fail(undefined);
    expect((await h.reconcile()).changed).toBe(true);
  });

  it("shows branded no-content copy and requires no media when nothing is selected", async () => {
    const h = await setup(null);
    const result = await h.reconcile();
    expect(result.changed && result.plan.kind).toBe("idle");
    expect(h.remote.downloads).toEqual([]);
  });
});

describe("manifest and selection consistency", () => {
  it("refetches when a newly selected presentation is absent from an older manifest", async () => {
    const h = await setup(PLAYLIST_A);
    await h.reconcile();
    h.remote.takeover(PLAYLIST_B);
    h.remote.selectionVersion(2);
    const old = manifest(1);
    h.remote.manifestSequence([
      { ...old, playlists: [old.playlists[0]] },
      manifest(2),
    ]);

    const next = await h.reconcile();
    expect(next.changed).toBe(true);
    expect(next.plan.kind).toBe("playing");
    expect(next.plan.selection).toMatchObject({
      playlistId: PLAYLIST_B,
      takeoverId: id(990),
      source: "takeover",
    });
    const accepted = await loadActivation(h.database, "slot");
    expect(accepted?.policy?.manifestVersion).toBe(2);
    expect(
      accepted?.resources.map((resource) => resource.digest).sort(),
    ).toEqual([digestOf(3), digestOf(4)].sort());
  });

  it("keeps the accepted activation if the refetch is still inconsistent", async () => {
    const h = await setup(PLAYLIST_A);
    await h.reconcile();
    const before = await loadActivation(h.database, "slot");
    h.remote.select(PLAYLIST_B);
    h.remote.selectionVersion(2);
    const old = manifest(1);
    h.remote.manifestSequence([
      { ...old, playlists: [old.playlists[0]] },
      { ...old, playlists: [old.playlists[0]] },
    ]);

    await expect(h.reconcile()).rejects.toThrow(
      "Manifest changed during selection",
    );
    const after = await loadActivation(h.database, "slot");
    expect(after?.activationId).toBe(before?.activationId);
    expect(h.memoryState.generation).toBe(1);
  });
});

describe("activation stability", () => {
  it("keeps the same activation when unrelated content becomes available", async () => {
    const opens = new Date(Date.now() + 60_000).toISOString();
    // Playlist A shows image 1 and 2. Playlist B, which is not selected, uses
    // image 3, which only becomes available in the future.
    const h = await setup(PLAYLIST_A, { 3: { availableFrom: opens } });
    const first = await h.reconcile();
    expect(first.changed).toBe(true);
    expect(first.plan.validUntil).toBeNull();
    const before = await loadActivation(h.database, "slot");
    clock.ms += 120_000;
    h.remote.downloads.length = 0;
    const second = await h.reconcile();
    expect(second.changed).toBe(false);
    expect(h.remote.downloads).toEqual([]);
    const after = await loadActivation(h.database, "slot");
    expect(after?.activationId).toBe(before?.activationId);
    expect(after?.generation).toBe(before?.generation);
  });

  it("plans again when the window of the selected content opens", async () => {
    const opens = new Date(Date.now() + 60_000).toISOString();
    const h = await setup(PLAYLIST_A, { 2: { availableFrom: opens } });
    const first = await h.reconcile();
    expect(first.changed).toBe(true);
    expect(first.plan.validUntil?.toISOString()).toBe(opens);
    clock.ms += 120_000;
    expect((await h.reconcile()).changed).toBe(true);
  });
});

describe("a visitor on the screen", () => {
  it("holds a selection change without a download, then applies it", async () => {
    const h = await setup(PLAYLIST_A);
    // The first activation has nothing to stay on, so nothing holds it.
    expect((await h.reconcile(false, () => true)).changed).toBe(true);
    h.remote.downloads.length = 0;
    h.remote.select(PLAYLIST_B);
    expect(await h.reconcile(false, () => true)).toMatchObject({
      changed: false,
      held: true,
      plan: { selection: { contentId: PLAYLIST_B } },
    });
    expect(h.remote.downloads).toEqual([]);
    expect((await loadActivation(h.database, "slot"))?.generation).toBe(1);
    expect((await h.reconcile(false, () => false)).changed).toBe(true);
    expect((await loadActivation(h.database, "slot"))?.generation).toBe(2);
  });

  it("does not hold a clock correction or expired media", async () => {
    const h = await setup(PLAYLIST_A, {
      1: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
    });
    await h.reconcile();
    h.remote.select(PLAYLIST_B);
    expect((await h.reconcile(false, () => true)).changed).toBe(false);
    clock.ms += 61_000;
    expect((await h.reconcile(false, () => true)).changed).toBe(true);
    h.remote.select(PLAYLIST_A);
    expect((await h.reconcile(true, () => true)).changed).toBe(true);
  });

  it("does not hold the media of a linked Playlist whose item expired", async () => {
    clock.ms = Date.now();
    const change = new Date(clock.ms + 60_000).toISOString();
    const menu = id(970);
    const base = manifest(1);
    const h = await setup(
      PLAYLIST_A,
      {},
      {
        ...base,
        get serverTime() {
          return new Date(clock.ms).toISOString();
        },
        layouts: [
          {
            id: menu,
            document: {
              schemaVersion: 2,
              canvas: { width: 100, height: 100, backgroundColor: "#000000" },
              placements: [
                {
                  id: "open",
                  type: "primitive",
                  x: 0,
                  y: 0,
                  width: 10,
                  height: 10,
                  layer: 0,
                  opacity: 1,
                  visible: true,
                  primitive: { kind: "rectangle", fill: "#123456" },
                  interaction: {
                    label: "Open",
                    on: {
                      activate: {
                        action: "open_playlist",
                        playlistId: PLAYLIST_B,
                      },
                    },
                  },
                },
              ],
            },
          },
        ],
        playlists: [
          {
            ...base.playlists[0]!,
            items: [
              { ...item(1), assetId: "", assetType: "layout", layoutId: menu },
            ],
          },
          {
            ...base.playlists[1]!,
            items: [
              { ...item(3), expiresAt: change },
              { ...item(4), availableFrom: change },
            ],
          },
        ],
      },
    );
    await h.reconcile();
    expect(h.remote.downloads).toHaveLength(1);
    expect((await h.reconcile(false, () => true)).changed).toBe(false);
    clock.ms += 61_000;
    expect((await h.reconcile(false, () => true)).changed).toBe(true);
    expect(h.remote.downloads).toHaveLength(2);
  });
});

describe("plugin-only refresh", () => {
  const withPlugins = (
    version: number,
    plugins: unknown[],
    extra: Record<string, unknown> = {},
  ) => ({
    ...manifest(version),
    generatedAt: `2026-10-01T00:00:0${version}Z`,
    plugins,
    ...extra,
  });

  it("keeps the group timeline on plugin-only changes but reanchors after sleep", async () => {
    const h = await setup(PLAYLIST_A);
    const syncGroup = {
      id: id(770),
      playbackEpoch: new Date(clock.ms - 32000).toISOString(),
    };
    const updated = withPlugins(2, [externalPlugin({ count: 2 })], {
      syncGroup,
      serverTime: new Date(clock.ms + 35).toISOString(),
    });
    h.remote.manifestSequence([
      withPlugins(1, [externalPlugin({ count: 1 })], { syncGroup }),
      updated,
      updated,
    ]);
    const initial = await h.reconcile();
    const revision = await h.reconcile();
    if (!initial.changed || !revision.changed)
      throw new Error("missing group playback");
    expect(initial.activation.presentation.timing?.groupId).toBe(syncGroup.id);
    expect(revision.pluginOnly).toBe(true);
    expect(revision.activation.activationId).toBe(
      initial.activation.activationId,
    );
    expect(revision.activation.presentation.timing?.clockOffsetMs).toBe(35);
    const resumed = await h.reconcile(true);
    expect(resumed.changed && resumed.pluginOnly).toBeFalsy();
    expect(h.memoryState.generation).toBe(2);
  });

  it("keeps the activation and its grants when only plugin state changes", async () => {
    const h = await setup(PLAYLIST_A);
    h.remote.manifestSequence([
      withPlugins(1, [externalPlugin({ count: 1 })]),
      withPlugins(2, [externalPlugin({ count: 2 })]),
    ]);
    const first = await h.reconcile();
    expect(first.changed && first.pluginOnly).toBeFalsy();
    expect(h.remote.downloads).toContain(PLUGIN_FRAME_PATH);
    const before = await loadActivation(h.database, "slot");
    const frameUri = before!.plugins.pluginFrames![0]!.uri;
    expect(frameUri).toMatch(/^\/player\/plugin-frame\/1\//);
    expect(await activeGrant(h.database, frameUri)).toMatchObject({
      kind: "plugin-frame",
      digest: PLUGIN_FRAME_DIGEST,
    });
    h.remote.downloads.length = 0;

    const second = await h.reconcile();
    expect(second.changed && second.pluginOnly).toBe(true);
    // The frame is verified on disk; nothing is downloaded again.
    expect(h.remote.downloads).toEqual([]);
    const after = await loadActivation(h.database, "slot");
    expect(after!.activationId).toBe(before!.activationId);
    expect(after!.generation).toBe(before!.generation);
    expect(after!.presentation).toEqual(before!.presentation);
    expect(after!.plugins.pluginFrames![0]!.uri).toBe(frameUri);
    expect((after!.plugins.plugins[0] as { state: unknown }).state).toEqual({
      count: 2,
    });
    expect(after!.policy?.manifestVersion).toBe(2);
    expect(h.memoryState.manifestVersion).toBe(2);
    expect(h.memoryState.generation).toBe(1);
    for (const binding of before!.presentation.projection!.media)
      expect(await activeGrant(h.database, binding.uri)).toMatchObject({
        kind: "media",
      });
  });

  it("repairs evicted media before committing a plugin-only revision", async () => {
    const h = await setup(PLAYLIST_A);
    const update = withPlugins(2, [externalPlugin({ count: 2 })]);
    h.remote.manifestSequence([
      withPlugins(1, [externalPlugin({ count: 1 })]),
      update,
      update,
    ]);
    await h.reconcile();
    const before = await loadActivation(h.database, "slot");
    h.memory.bytes.delete(digestOf(1));
    h.remote.fail(id(1));
    await expect(h.reconcile()).rejects.toThrow();
    expect(await loadActivation(h.database, "slot")).toEqual(before);
    expect(h.memoryState.manifestVersion).toBe(1);
    h.remote.fail(undefined);
    h.remote.downloads.length = 0;
    const repaired = await h.reconcile();
    expect(repaired.changed && repaired.pluginOnly).toBe(true);
    expect(h.remote.downloads).toEqual([asset(1).downloadPath]);
    expect(h.memory.bytes.has(digestOf(1))).toBe(true);
    expect(repaired.changed && repaired.activation.presentation).toEqual(
      before!.presentation,
    );
  });

  it("never uses a plugin refresh to reauthorize an invalidated activation", async () => {
    const h = await setup(PLAYLIST_A);
    await h.reconcile();
    const before = await loadActivation(h.database, "slot");
    h.memoryState.key = "";
    const next = await h.reconcile();
    expect(next.changed).toBe(true);
    expect(next.changed && next.pluginOnly).toBeFalsy();
    expect(next.changed && next.activation.activationId).not.toBe(
      before!.activationId,
    );
  });

  it("removes a surface without a new activation and revokes its frame grant", async () => {
    const h = await setup(PLAYLIST_A);
    h.remote.manifestSequence([
      withPlugins(1, [externalPlugin({ count: 1 })]),
      withPlugins(2, []),
    ]);
    await h.reconcile();
    const before = await loadActivation(h.database, "slot");
    const frameUri = before!.plugins.pluginFrames![0]!.uri;
    const second = await h.reconcile();
    expect(second.changed && second.pluginOnly).toBe(true);
    const after = await loadActivation(h.database, "slot");
    expect(after!.activationId).toBe(before!.activationId);
    expect(after!.plugins.pluginFrames).toBeUndefined();
    expect(await activeGrant(h.database, frameUri)).toBeUndefined();
  });

  it("activates again when anything but the plugin snapshot changes", async () => {
    const h = await setup(PLAYLIST_A);
    const changed = manifest(2);
    changed.playlists[0] = { ...changed.playlists[0]!, name: "Renamed" };
    h.remote.manifestSequence([
      withPlugins(1, [externalPlugin({ count: 1 })]),
      {
        ...changed,
        plugins: [externalPlugin({ count: 2 })],
      },
    ]);
    await h.reconcile();
    const before = await loadActivation(h.database, "slot");
    const second = await h.reconcile();
    expect(second.changed).toBe(true);
    expect(second.changed && second.pluginOnly).toBeFalsy();
    const after = await loadActivation(h.database, "slot");
    expect(after!.generation).toBe(before!.generation + 1);
  });
});
