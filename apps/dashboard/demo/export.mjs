import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
let cookie;
async function request(path) {
  const response = await fetch(origin + "/api/v1/" + path, {
    headers: cookie ? { cookie } : {},
    redirect: "error",
  });
  assert.ok(response.ok, path + " " + response.status);
  cookie ??= response.headers.get("set-cookie")?.split(";")[0];
  return response;
}
async function get(path) {
  return (await (await request(path)).json()).data;
}
const auth = await get("auth/status");
assert(
  auth.demoMode &&
    auth.authenticated &&
    (await get("demo")).scenario === "ninety-six",
);

import { parse } from "yaml";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
const list = async (key) => {
  const page = await get(key + "?pageSize=100");
  assert.equal(page.total, page.items.length);
  return page.items;
};
const details = async (key) =>
  Promise.all((await list(key)).map(({ id }) => get(key + "/" + id)));
const settings = await get("settings");
const preferences = await get("me/preferences");
const screens = await list("screens");
const assignments = await Promise.all(
  screens.map(async ({ id }) => {
    const { screenId, playlistId, layoutId } = await get(
      "screens/" + id + "/playlist-assignment",
    );
    return { screenId, playlistId, layoutId };
  }),
);
const definitions = await get("content-definitions");
const catalog = await get("provider-catalog");
const filter = (doc, keys) => ({
  ...doc,
  values: Object.fromEntries(
    Object.entries(doc.values).filter(([k]) =>
      keys.some((prefix) => k.startsWith(prefix)),
    ),
  ),
  definitions: [],
});
const seed = {
  scenario: "ninety-six",
  apiVersion: parse(await readFile("../../../docs/openapi.yaml", "utf8")).info
    .version,
  user: auth.user,
  settings: filter(settings, [
    "organization.name",
    "organization.locale",
    "organization.timezone",
    "organization.date_format",
    "organization.time_format",
    "playback.",
  ]),
  preferences: filter(preferences, ["appearance", "language"]),
  screens,
  assignments,
  locations: (await get("locations")).items,
  groups: await details("screen-groups"),
  playlists: await details("playlists"),
  layouts: await details("layouts"),
  schedules: await list("schedules"),
  fonts: (await get("fonts")).items,
  assets: await list("assets"),
  tags: await get("content-tags"),
  collections: await get("content-collections"),
  folders: await get("content-folders"),
  definitions: {
    ...definitions,
    widgets: definitions.widgets.filter(
      (d) =>
        ["clock", "text"].includes(d.id) &&
        d.component?.type === "tilecast." + d.id,
    ),
    dataSources: definitions.dataSources.filter(
      (d) => d.adapterId === "manual_records",
    ),
  },
  catalog: {
    ...catalog,
    providers: catalog.providers.filter((p) =>
      ["clock", "text", "manual"].includes(p.id),
    ),
  },
};
assert.equal(seed.definitions.widgets.length, 2);
for (const screen of screens) {
  delete screen.lastKnownIp;
  delete screen.lastConnectedAt;
  delete screen.lastHeartbeatAt;
  delete screen.lastContactAt;
  delete screen.nowPlayingName;
  delete screen.nowPlayingType;
  screen.status = "online";
}
for (const a of seed.assets) {
  assert(a.type === "image" && /^[a-z0-9-]+\.jpg$/.test(a.originalFilename));
  assert.equal(
    createHash("sha256")
      .update(
        await readFile(
          "../../server/internal/demo/showcase/" + a.originalFilename,
        ),
      )
      .digest("hex"),
    a.sha256,
  );
}
for (const font of seed.fonts)
  assert(["Oswald", "Fraunces"].includes(font.family));
for (const layout of seed.layouts) {
  // LayoutDependency omits fonts. Keep the font references in the primitives.
  layout.dependencies = layout.dependencies.filter((d) => {
    if (d.type !== "font") return true;
    assert(seed.fonts.some((font) => font.id === d.id));
    return false;
  });
}
for (const p of seed.playlists) {
  assert(!p.hasUnpublishedChanges);
  for (const i of p.items)
    assert(
      i.layoutId
        ? seed.layouts.some((l) => l.id === i.layoutId)
        : seed.assets.some((a) => a.id === i.assetId),
    );
}
for (const ref of [...assignments, ...seed.schedules, ...seed.groups]) {
  if (ref.playlistId)
    assert(seed.playlists.some((p) => p.id === ref.playlistId));
  if (ref.layoutId) assert(seed.layouts.some((l) => l.id === ref.layoutId));
}
// Keep the Go scenario IDs. Give generated items, revisions and fonts stable aliases.
const aliases = new Map();
const day = 86400000;
const today = Date.parse(
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(
    new Date(),
  ),
);
const epoch = Date.UTC(2024, 0, 1);
seed.epoch = new Date(epoch).toISOString();
const output = JSON.stringify(
  seed,
  (key, value) => {
    if (
      /secret|password|token|authorization|session|installationId|credential|environment/i.test(
        key,
      ) &&
      !(key === "hasActiveCredential" && typeof value === "boolean")
    )
      throw Error(key);
    if (key === "verticalAlign" && value === "middle") return "center";
    if (typeof value !== "string") return value;
    if (/^\d{4}-\d\d-\d\d$/.test(value))
      return new Date(epoch + Date.parse(value) - today)
        .toISOString()
        .slice(0, 10);
    if (key === "oneTimeStart" || key === "oneTimeEnd")
      return new Date(epoch + Date.parse(value) - today).toISOString();
    if (key !== "epoch" && /^\d{4}-\d\d-\d\dT/.test(value)) return seed.epoch;
    return value.replace(/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/gi, (id) => {
      if (id.startsWith("de30") || id.startsWith("00000000-")) return id;
      if (!aliases.has(id))
        aliases.set(
          id,
          "de390000-0000-4000-8000-" +
            String(aliases.size + 1).padStart(12, "0"),
        );
      return aliases.get(id);
    });
  },
  2,
);
await writeFile("seed.json", output + "\n");
