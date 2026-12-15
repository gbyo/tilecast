import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { openDatabase, read, write } from "./database";
import {
  activeGrant,
  commitActivation,
  commitPluginRefresh,
  loadActivation,
  type ActivationFrameResource,
  type PreparedActivation,
} from "./activation";
import type { VerifiedObject } from "./verified-store";

const digest = "a".repeat(64);
const other = "b".repeat(64);
const object = (key: string): VerifiedObject => ({
  digest: key,
  size: 10,
  mimeType: "video/mp4",
  verifiedAt: 1,
  lastUsedAt: 1,
  pins: [],
});
const activation = (generation = 1): PreparedActivation => ({
  slotId: "slot",
  bindingId: "binding",
  serverInstallationId: "server",
  generation,
  activationId: `activation-${generation}`,
  resources: [
    {
      digest,
      size: 10,
      mimeType: "video/mp4",
      assetId: "asset",
      variantId: "variant",
    },
  ],
  presentation: {
    type: "presentation",
    presentation: { state: "idle" },
    projection: { schema: 1, clockOffsetMs: 0, manifest: {}, media: [] },
  },
  plugins: { type: "plugins", plugins: [], clockOffsetMs: 0 },
});

describe("atomic browser activation and media grants", () => {
  it("never changes active state or grants for an incomplete preparation", async () => {
    const database = await openDatabase(new IDBFactory());
    await write(database, "objects", digest, object(digest));
    const first = await commitActivation(database, activation());
    const uri = first.plugins.media![0]!.uri;
    const incomplete = activation(2);
    incomplete.resources.push({ ...incomplete.resources[0]!, digest: other });
    await expect(commitActivation(database, incomplete)).rejects.toThrow(
      "unprepared",
    );
    expect((await loadActivation(database, "slot"))?.generation).toBe(1);
    expect(await activeGrant(database, uri)).toMatchObject({ generation: 1 });
    database.close();
  });

  it("replaces grants and transfers pins as one transaction", async () => {
    const database = await openDatabase(new IDBFactory());
    await write(database, "objects", digest, object(digest));
    await write(database, "objects", other, {
      ...object(other),
      pins: ["active:another-slot"],
    });
    const first = await commitActivation(database, activation());
    const old = first.plugins.media![0]!.uri;
    const next = activation(2);
    next.resources = [{ ...next.resources[0]!, digest: other }];
    const second = await commitActivation(database, next);
    const current = second.plugins.media![0]!.uri;
    expect(current).not.toBe(old);
    expect(await activeGrant(database, old)).toBeUndefined();
    expect(await activeGrant(database, current)).toMatchObject({
      digest: other,
      generation: 2,
    });
    expect(
      (await read<VerifiedObject>(database, "objects", digest))?.pins,
    ).toEqual([]);
    expect(
      (await read<VerifiedObject>(database, "objects", other))?.pins,
    ).toEqual(["active:another-slot", "active:slot"]);
    expect(second.presentation.projection!.media).toEqual(second.plugins.media);
    database.close();
  });

  it("rejects stale grants when binding metadata is replaced", async () => {
    const database = await openDatabase(new IDBFactory());
    await write(database, "objects", digest, object(digest));
    const saved = await commitActivation(database, activation());
    const uri = saved.plugins.media![0]!.uri;
    await write(database, "activations", "slot", {
      ...saved,
      bindingId: "replacement",
    });
    expect(await activeGrant(database, uri)).toBeUndefined();
    database.close();
  });
});

const frame = "c".repeat(64);
const frameResource = (): ActivationFrameResource => ({
  digest: frame,
  size: 10,
  mimeType: "text/html",
  packageId: "acme.athletics",
  packageDigest: "sha256:" + "d".repeat(64),
  frameDigest: frame,
});

describe("atomic browser activation and frame grants", () => {
  it("mints kind-pinned frame grants and publishes the frame table", async () => {
    const database = await openDatabase(new IDBFactory());
    await write(database, "objects", digest, object(digest));
    await write(database, "objects", frame, {
      ...object(frame),
      mimeType: "text/html",
    });
    const pending = activation();
    pending.frames = [frameResource()];
    const committed = await commitActivation(database, pending);
    const table = committed.presentation.projection!.widgetFrames!;
    expect(table).toHaveLength(1);
    expect(table[0]).toMatchObject({
      packageId: "acme.athletics",
      packageDigest: "sha256:" + "d".repeat(64),
      frameDigest: frame,
    });
    expect(table[0]!.uri).toMatch(/^\/player\/widget-frame\/1\/[a-f0-9-]{36}$/);
    expect(await activeGrant(database, table[0]!.uri)).toMatchObject({
      kind: "frame",
      digest: frame,
      mimeType: "text/html",
      generation: 1,
    });
    const mediaUri = committed.plugins.media![0]!.uri;
    expect(mediaUri).toMatch(/^\/player\/media\/1\/[a-f0-9-]{36}$/);
    expect(await activeGrant(database, mediaUri)).toMatchObject({
      kind: "media",
    });
    database.close();
  });

  it("never changes active state or grants for an unprepared frame", async () => {
    const database = await openDatabase(new IDBFactory());
    await write(database, "objects", digest, object(digest));
    await write(database, "objects", frame, {
      ...object(frame),
      mimeType: "text/html",
    });
    const pending = activation();
    pending.frames = [frameResource()];
    const first = await commitActivation(database, pending);
    const frameUri = first.presentation.projection!.widgetFrames![0]!.uri;
    const incomplete = activation(2);
    incomplete.frames = [{ ...frameResource(), digest: other }];
    await expect(commitActivation(database, incomplete)).rejects.toThrow(
      "unprepared frame",
    );
    expect((await loadActivation(database, "slot"))?.generation).toBe(1);
    expect(await activeGrant(database, frameUri)).toMatchObject({
      kind: "frame",
      generation: 1,
    });
    database.close();
  });
});

const pluginFrame = "e".repeat(64);
const pluginFrameResource = (
  frameDigest = pluginFrame,
): ActivationFrameResource => ({
  digest: frameDigest,
  size: 10,
  mimeType: "text/html",
  packageId: "acme.presence",
  packageDigest: "sha256:" + "f".repeat(64),
  frameDigest,
});

describe("external Plugin frame grants", () => {
  async function prepared() {
    const database = await openDatabase(new IDBFactory());
    await write(database, "objects", digest, object(digest));
    for (const key of [frame, pluginFrame, other])
      await write(database, "objects", key, {
        ...object(key),
        mimeType: "text/html",
      });
    const pending = activation();
    pending.frames = [frameResource()];
    pending.pluginFrames = [pluginFrameResource()];
    const committed = await commitActivation(database, pending);
    return { database, committed };
  }

  it("mints Plugin frame grants apart from media and Widget frame grants", async () => {
    const { database, committed } = await prepared();
    const [binding] = committed.plugins.pluginFrames!;
    expect(binding).toMatchObject({
      packageId: "acme.presence",
      frameDigest: pluginFrame,
    });
    expect(binding!.uri).toMatch(/^\/player\/plugin-frame\/1\/[a-f0-9-]{36}$/);
    expect(await activeGrant(database, binding!.uri)).toMatchObject({
      kind: "plugin-frame",
      digest: pluginFrame,
    });
    const widgetUri = committed.presentation.projection!.widgetFrames![0]!.uri;
    expect(widgetUri).not.toBe(binding!.uri);
    expect(
      (await read<VerifiedObject>(database, "objects", pluginFrame))?.pins,
    ).toEqual(["active:slot"]);
    database.close();
  });

  it("refreshes only the plugin snapshot and keeps an unchanged frame's grant", async () => {
    const { database, committed } = await prepared();
    const kept = committed.plugins.pluginFrames![0]!.uri;
    const mediaUri = committed.plugins.media![0]!.uri;
    const widgetUri = committed.presentation.projection!.widgetFrames![0]!.uri;
    const refreshed = await commitPluginRefresh(
      database,
      committed,
      [pluginFrameResource(), pluginFrameResource(other)],
      (bindings) => ({
        type: "plugins",
        plugins: [],
        clockOffsetMs: 5,
        media: committed.plugins.media!,
        pluginFrames: bindings,
      }),
    );
    expect(refreshed.activationId).toBe(committed.activationId);
    expect(refreshed.generation).toBe(committed.generation);
    expect(refreshed.presentation).toEqual(committed.presentation);
    const uris = refreshed.plugins.pluginFrames!.map((binding) => binding.uri);
    // The unchanged frame keeps its URI, so the Runtime keeps the frame.
    expect(uris[0]).toBe(kept);
    expect(uris[1]).not.toBe(kept);
    expect(await activeGrant(database, uris[1]!)).toMatchObject({
      kind: "plugin-frame",
      digest: other,
    });
    // Presentation grants are untouched.
    expect(await activeGrant(database, mediaUri)).toMatchObject({
      kind: "media",
    });
    expect(await activeGrant(database, widgetUri)).toMatchObject({
      kind: "frame",
    });
    expect(
      (await read<VerifiedObject>(database, "objects", other))?.pins,
    ).toEqual(["active:slot"]);
    expect(
      (await loadActivation(database, "slot"))?.plugins.clockOffsetMs,
    ).toBe(5);

    // Removal revokes the frame's grant and unpins it.
    const removed = await commitPluginRefresh(database, refreshed, [], () => ({
      type: "plugins",
      plugins: [],
      clockOffsetMs: 5,
      media: committed.plugins.media!,
    }));
    expect(removed.plugins.pluginFrames).toBeUndefined();
    for (const uri of uris)
      expect(await activeGrant(database, uri)).toBeUndefined();
    expect(await activeGrant(database, mediaUri)).toMatchObject({
      kind: "media",
    });
    expect(
      (await read<VerifiedObject>(database, "objects", pluginFrame))?.pins,
    ).toEqual([]);
    database.close();
  });

  it("changes nothing when the active activation moved or a frame is unprepared", async () => {
    const { database, committed } = await prepared();
    const kept = committed.plugins.pluginFrames![0]!.uri;
    const message = () => ({
      type: "plugins" as const,
      plugins: [],
      clockOffsetMs: 0,
    });
    await expect(
      commitPluginRefresh(
        database,
        { ...committed, activationId: "stale" },
        [],
        message,
      ),
    ).rejects.toThrow("changed");
    await expect(
      commitPluginRefresh(
        database,
        committed,
        [pluginFrameResource("9".repeat(64))],
        message,
      ),
    ).rejects.toThrow("unprepared frame");
    expect(await activeGrant(database, kept)).toMatchObject({
      kind: "plugin-frame",
    });
    expect(await loadActivation(database, "slot")).toEqual(committed);
    database.close();
  });
});
