import { readFileSync } from "node:fs";
import { parse } from "yaml";
import Ajv from "ajv/dist/2020";
import { describe, it, expect } from "vitest";
import { backend } from "./backend";
import { initial, DemoError, type State, type Schema } from "./model";
import { selected } from "./fleet";
import { fontCdn } from "./fonts";
import { templateFontsOf } from "../layout-templates/build";
import { fontImport } from "../layout-templates/fonts";
import { layoutTemplates } from "../layout-templates";
import seed from "../../demo/seed.json";

const now = "2026-06-15T15:00:00.000Z";
const schema = parse(readFileSync("../../docs/openapi.yaml", "utf8")) as {
  info: { version: string };
  components: object;
};
const ajv = new Ajv({ strict: false, validateFormats: false });
function contract(type: keyof Schema, value: unknown) {
  const validate = ajv.compile({
    components: schema.components,
    $ref: "#/components/schemas/" + type,
  });
  expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
}
const fresh = () => initial(new Date(now));
async function call(s: State, path: string, method = "GET", body?: object) {
  const req = new Request("https://example.invalid/api/v1/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return backend(s, req, now).catch((e: unknown) => {
    if (e instanceof DemoError) return e.response();
    throw e;
  });
}
describe("public Studio", () => {
  it("matches the current wire schemas and resolves showcase references", async () => {
    expect(schema.info.version).toBe(seed.apiVersion);
    const s = fresh();
    for (const [key, type] of Object.entries({
      "auth/status": "AuthStatus",
      screens: "ScreenList",
      playlists: "PlaylistList",
      layouts: "LayoutList",
      assets: "AssetList",
      schedules: "ScheduleList",
      "screen-groups": "ScreenGroupList",
      "content-definitions": "ContentDefinitionCatalog",
    }) as [string, keyof Schema][]) {
      const response = await call(s, key);
      expect(response.status).toBe(200);
      contract(type, ((await response.json()) as { data: unknown }).data);
    }
    for (const r of s.layouts) {
      contract("Layout", r);
      for (const p of r.draft.placements) {
        if (p.playlistId)
          expect(s.published.some((x) => x.id === p.playlistId)).toBe(true);
        if (p.assetId)
          expect(s.assets.some((x) => x.id === p.assetId)).toBe(true);
      }
    }
    for (const screen of s.screens) {
      const res = await call(
        s,
        "screens/" + screen.id + "/playlist-assignment",
      );
      contract(
        "ScreenPlaylistAssignment",
        ((await res.json()) as { data: unknown }).data,
      );
    }
  });
  it("projects revision lists, organization metadata and previews onto the wire contract", async () => {
    const s = fresh();
    async function validate(path: string, type: keyof Schema, body?: object) {
      const r = await call(s, path, body ? "POST" : "GET", body);
      expect(r.ok).toBe(true);
      const { data } = (await r.json()) as { data: unknown };
      contract(type, data);
    }
    await validate(
      "playlists/" + s.playlists[0]!.id + "/revisions",
      "PlaylistRevisionList",
    );
    await validate(
      "layouts/" + s.layouts[0]!.id + "/revisions",
      "LayoutRevisionList",
    );
    await validate("content-tags", "ContentTag", {
      name: "Test",
      color: "#abcdef",
    });
    await validate("content-folders", "ContentFolder", { name: "Events" });
    await validate("content-collections", "ContentCollection", {
      name: "Events",
    });
    await validate("assets/bulk-organize", "BulkAssetResult", {
      assetIds: [s.assets[0]!.id],
      addTagIds: [s.tags.at(-1)!.id],
      addCollectionIds: [s.collections.at(-1)!.id],
    });
    expect(s.assets[0]!.tags.at(-1)?.name).toBe("Test");
    expect(
      (await call(s, "content-tags/" + s.tags.at(-1)!.id, "DELETE")).status,
    ).toBe(409);
    await validate("assets", "AssetList");
    await validate("data-sources", "DataSource", {
      provider: "events",
      name: "Events",
      configuration: { records: [{ title: s.screens[0]!.name }] },
    });
    await validate("data-sources", "DataSourceListResult");
    await validate("data-sources/" + s.sources[0]!.id, "DataSourceDetail");
    await validate(
      "data-sources/" + s.sources[0]!.id + "/preview",
      "TypedRecordData",
    );
    expect(
      (
        await call(s, "data-sources", "POST", {
          provider: "json",
          configuration: { url: "https://example.invalid" },
        })
      ).status,
    ).toBe(501);
  });
  it("publishes immutable snapshots and propagates group assignments", async () => {
    const s = fresh();
    s.schedules = [];
    const p = s.playlists[0]!;
    const path = "playlists/" + p.id;
    const ids = p.items.map((i) => i.id).reverse();
    await call(s, path + "/items/order", "PUT", { itemIds: ids });
    expect(p.items[0]?.id).toBe(ids[0]);
    expect(s.published[0]?.items[0]?.id).not.toBe(ids[0]);
    expect(
      (await call(s, path + "/publish", "POST", { expectedDraftRevision: 0 }))
        .status,
    ).toBe(409);
    const result = await call(s, path + "/publish", "POST", {
      expectedDraftRevision: p.draftRevision,
    });
    expect(result.status).toBe(201);
    contract(
      "ContentSubmissionPublication",
      ((await result.json()) as { data: unknown }).data,
    );
    const group = s.groups[0]!;
    await call(
      s,
      "screens/" + group.screens[0]!.id + "/playlist-assignment",
      "PUT",
      { playlistId: p.id },
    );
    for (const m of group.screens)
      expect(
        selected(
          s,
          s.screens.find((r) => r.id === m.id)!,
          now,
        ),
      ).toMatchObject({ contentId: p.id, revision: p.revision });
    expect(s.events).toHaveLength(group.screens.length);
    expect((await call(s, path, "DELETE")).status).toBe(409);
    expect(
      (await call(s, "assets/" + p.items[0]!.assetId, "DELETE")).status,
    ).toBe(409);
  });
  it("selects overnight windows and restores the winner at the exact override boundary", async () => {
    const s = fresh(),
      screen = s.screens[0]!,
      p = s.playlists[0]!;
    const r = {
      ...s.schedules[0]!,
      playlistId: p.id,
      targets: [{ id: screen.id, type: "screen" }],
      timezone: "America/New_York",
      dailyStart: "23:00",
      dailyEnd: "01:00",
      daysOfWeek: [1],
      startDate: undefined,
      endDate: undefined,
    };
    s.schedules = [r];
    const at = "2026-06-16T04:00:00Z";
    expect(selected(s, screen, at)?.source).toBe("schedule");
    expect(selected(s, screen, "2026-06-16T05:00:00Z")?.source).toBe(
      "assignment",
    );
    const input = {
      contentId: s.assets[0]!.id,
      contentType: "asset",
      targetType: "screen",
      targetId: screen.id,
      durationMinutes: 5,
      wakeDisplay: false,
      afterAction: "resume",
    };
    const req = new Request(
      "https://example.invalid/api/v1/presentation-overrides",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    await backend(s, req, at);
    expect(selected(s, screen, at)?.source).toBe("quick_present");
    expect(selected(s, screen, "2026-06-16T04:05:00Z")?.source).toBe(
      "schedule",
    );
  });
  it("resets without sharing edits, blocks unsafe files and rejects live actions", async () => {
    const s = fresh();
    await call(s, "playlists", "POST", {
      sourceType: "static",
      name: "visitor",
    });
    expect(s.playlists.length).toBe(seed.playlists.length + 1);
    expect(fresh().playlists.length).toBe(seed.playlists.length);
    expect(
      (
        await call(s, "uploads", "POST", {
          filename: "a.html",
          mimeType: "text/html",
          sizeBytes: 5,
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await call(s, "uploads", "POST", {
          filename: "a.png",
          mimeType: "image/png",
          sizeBytes: 34 * 1024 * 1024,
        })
      ).status,
    ).toBe(413);
    expect((await call(s, "auth/login", "POST")).status).toBe(501);
    await call(s, "demo/reset", "POST");
    expect(s).toEqual(fresh());
  });
  it("adds the fonts of every template from the one allowed address", async () => {
    const s = fresh();
    const wanted = new Set(
      layoutTemplates.flatMap((design) =>
        (["landscape", "portrait"] as const)
          .filter((o) => design[o])
          .flatMap((o) => templateFontsOf(design, o)),
      ),
    );
    for (const font of wanted) {
      if (
        s.fonts.some(
          (f) => f.family.toLowerCase().replaceAll(" ", "-") === font,
        )
      )
        continue;
      const response = await call(s, "fonts/google", "POST", fontImport(font));
      expect(response.status).toBe(201);
      const { data } = (await response.json()) as {
        data: Schema["FontFamily"];
      };
      contract("FontFamily", data);
      for (const face of data.faces)
        expect(face.fileUrl.startsWith(fontCdn)).toBe(true);
      expect(
        (await call(s, "fonts/google", "POST", fontImport(font))).status,
      ).toBe(409);
    }
    expect(
      (await call(s, "fonts/google", "POST", { sourceId: "roboto" })).status,
    ).toBe(422);
    const list = await call(s, "fonts");
    contract("FontFamilyList", ((await list.json()) as { data: unknown }).data);
    for (const file of ["vite.demo.config.ts", "demo/stage.mjs"])
      expect(readFileSync(file, "utf8")).toContain(fontCdn);
  });
});
