import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { aboutParagraphs, matchesPlugin } from "@tilecast/catalog/plugin-model";
import { searchWidgets } from "@tilecast/catalog/widget-model";
import {
  firstReleases,
  stableVersions,
} from "../../scripts/refresh-catalog-releases.mjs";
import {
  buildCatalog,
  pluginCard,
  readSources,
  relatedPlugins,
  relatedWidgets,
  widgetListing,
  widgetsOf,
  type CatalogAssets,
  type CatalogSources,
} from "./catalog.ts";
import { pluginGuides, widgetNotes } from "./notes.ts";
import { renderCatalogSocialImage } from "./social-card.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const sources = readSources(root);
/** Answers a picture only when its file is in the repository. */
const assets: CatalogAssets = {
  image: (path) => (existsSync(join(root, path)) ? `/${path}` : undefined),
  preview: () => undefined,
};
const catalog = buildCatalog(sources, assets);
const digest = "sha256:" + "a".repeat(64);

const widget = (id: string, extra = {}) => ({
  id,
  name: id,
  description: "A Widget.",
  category: "information",
  icon: "clock",
  runtime: "native" as const,
  configurationSchema: { fields: [] },
  ...extra,
});

const listing = (extra = {}): CatalogSources["listings"][number] => ({
  packageId: "acme.board",
  version: "1.2.3",
  name: "Acme Board",
  description: "A board.",
  publisher: { id: "acme", name: "Acme" },
  license: "Apache-2.0",
  tilecastRange: ">=1.6.0",
  digest,
  repository: "https://github.com/acme/board",
  ...extra,
});

const record = (extra = {}): CatalogSources["packages"][string] => ({
  repository: "https://github.com/acme/board",
  version: "1.2.3",
  tilecastRange: ">=1.6.0",
  digest,
  releases: [],
  capabilities: null,
  contributions: [],
  widgets: [],
  artwork: { screenshots: [] },
  ...extra,
});

/** Sources with nothing in them but what a test names. */
const only = (extra: Partial<CatalogSources>): CatalogSources => ({
  released: { stable: "1.6.0", plugins: {}, widgets: {} },
  services: [],
  plugins: [],
  widgets: [],
  dataSources: [],
  listings: [],
  packages: {},
  ...extra,
});

test("lists every released plugin and every Marketplace listing, once", () => {
  assert.deepEqual(
    catalog.plugins.map(({ detail }) => detail.packageId).sort(),
    [
      ...sources.plugins
        .map(({ manifest }) => manifest.id)
        .filter((id) => id in sources.released.plugins),
      ...sources.listings.map(({ packageId }) => packageId),
    ].sort(),
  );
  for (const entries of [catalog.plugins, catalog.widgets]) {
    const paths = entries.map(({ path }) => path);
    assert.equal(new Set(paths).size, paths.length);
  }
});

test("addresses come from stable IDs", () => {
  for (const { detail, path } of catalog.plugins)
    assert.equal(path, `/plugins/${detail.packageId}/`);
  for (const { id, path } of catalog.widgets)
    assert.equal(path, `/widgets/${id}/`);
  for (const { path } of [...catalog.plugins, ...catalog.widgets])
    assert.match(path, /^\/(plugins|widgets)\/[a-z0-9][a-z0-9._-]*\/$/);
});

test("leaves out what no Stable release has", () => {
  const plugin = { ...sources.plugins[0] };
  const id = plugin.manifest.id;
  const own = {
    dir: `${plugin.dir}/widgets/sign`,
    manifest: widget("sign"),
    plugin: id,
  };
  const build = (released: CatalogSources["released"]) =>
    buildCatalog(only({ released, plugins: [plugin], widgets: [own] }), assets);
  const unreleased = build({
    stable: "1.6.0",
    plugins: {},
    widgets: { sign: "1.6.0" },
  });
  assert.deepEqual([unreleased.plugins, unreleased.widgets], [[], []]);
  const newWidget = build({
    stable: "1.6.0",
    plugins: { [id]: "1.0.0" },
    widgets: {},
  });
  assert.equal(newWidget.plugins[0].since, "1.0.0");
  assert.deepEqual(newWidget.widgets, []);
});

test("lists only registered Widgets a person can add", () => {
  const released = {
    stable: "1.6.0",
    plugins: {},
    widgets: { kept: "1.0.0", old: "1.0.0", off: "1.0.0" },
  };
  const widgets = [
    widget("kept"),
    widget("old", { deprecation: { deprecated: true } }),
    widget("off", { availability: { enabled: false } }),
  ].map((manifest) => ({ dir: null, manifest, plugin: null }));
  assert.deepEqual(
    buildCatalog(only({ released, widgets }), assets).widgets.map(
      ({ id }) => id,
    ),
    ["kept"],
  );
  // A package's managed board and its Data Source are not Widgets.
  const { widgets: fromPackage, plugins } = buildCatalog(
    only({
      listings: [listing()],
      packages: {
        "acme.board": record({
          contributions: [
            { kind: "widget", id: "acme.board.managed", path: "./widgets/a" },
            { kind: "widget", id: "acme.board.clock", path: "./widgets/b" },
            { kind: "dataSource", id: "acme.board.feed", path: "./sources/a" },
          ],
          widgets: [
            {
              id: "acme.board.managed",
              manifest: widget("managed", {
                deprecation: { deprecated: true },
              }),
            },
            { id: "acme.board.clock", manifest: widget("clock") },
          ],
        }),
      },
    }),
    assets,
  );
  assert.deepEqual(
    fromPackage.map(({ id, pluginId }) => [id, pluginId]),
    [["acme.board.clock", "acme.board"]],
  );
  assert.deepEqual(plugins[0].contributions?.map(({ id }) => id).sort(), [
    "acme.board.clock",
    "acme.board.feed",
  ]);
});

test("states the release Stable runs and every version, not the listed one", () => {
  const releases = ["2.0.0", "1.3.0"].map((version) => ({
    version,
    publishedAt: "2026-01-02T03:04:05Z",
    tilecastRange: ">=1.6.0",
    url: `https://github.com/acme/board/releases/tag/v${version}`,
  }));
  const build = (packages: CatalogSources["packages"]) =>
    buildCatalog(only({ listings: [listing()], packages }), assets).plugins[0];
  const { detail } = build({
    "acme.board": record({ version: "1.3.0", releases }),
  });
  assert.equal(detail.version, "1.3.0");
  assert.deepEqual(detail.releases, releases);
  // Without a verified package, the listing speaks for itself.
  const unverified = build({});
  assert.equal(unverified.detail.version, "1.2.3");
  assert.equal(unverified.capabilities, null);
});

test("shows only pictures this website saved for the listed address", () => {
  const icon = "https://raw.githubusercontent.com/acme/board/v1/icon.png";
  const shot = "https://raw.githubusercontent.com/acme/board/v1/one.png";
  const build = (
    artwork: CatalogSources["packages"][string]["artwork"],
    image: CatalogAssets["image"] = (path) => `/saved/${path}`,
  ) =>
    buildCatalog(
      only({
        listings: [
          listing({
            icon,
            screenshots: [
              { src: shot, alt: "One" },
              { src: `${shot}?2`, alt: "Two" },
            ],
          }),
        ],
        packages: { "acme.board": record({ artwork }) },
      }),
      { ...assets, image },
    ).plugins[0].detail;
  const saved = {
    icon: { source: icon, file: "icon.png" },
    screenshots: [{ source: shot, file: "screenshot-1.png" }],
  };
  const complete = build(saved);
  assert.match(complete.iconUrl ?? "", /^\/saved\/.*acme\.board\/icon\.png$/);
  assert.deepEqual(
    complete.screenshots.map(({ alt }) => alt),
    ["One"],
  );
  // The listing moved its artwork since the last refresh.
  const moved = build({
    icon: { source: `${icon}?old`, file: "icon.png" },
    screenshots: [],
  });
  assert.equal(moved.iconUrl, undefined);
  assert.deepEqual(moved.screenshots, []);
  // The file itself is missing.
  const missing = build(saved, () => undefined);
  assert.equal(missing.iconUrl, undefined);
  assert.deepEqual(missing.screenshots, []);
  for (const { detail } of catalog.plugins)
    for (const url of [detail.iconUrl, ...detail.screenshots.map((s) => s.url)])
      assert.ok(!url || url.startsWith("/"), `${url} is not on this website`);
});

test("ignores a record read from another repository", () => {
  const { plugins } = buildCatalog(
    only({
      listings: [listing({ repository: "https://github.com/other/board" })],
      packages: { "acme.board": record({ version: "9.9.9" }) },
    }),
    assets,
  );
  assert.equal(plugins[0].detail.version, "1.2.3");
});

test("never lists a package the Marketplace does not", () => {
  const { plugins, widgets } = buildCatalog(
    only({
      packages: {
        "private.custom": record({
          widgets: [{ id: "private.custom.clock", manifest: widget("clock") }],
        }),
      },
    }),
    assets,
  );
  assert.deepEqual([plugins, widgets], [[], []]);
});

test("directory cards carry no installation state", () => {
  for (const card of catalog.plugins.map(pluginCard)) {
    assert.deepEqual(
      [card.installed, card.updateAvailable, card.compatible],
      [false, false, true],
    );
    assert.ok(["included", "marketplace"].includes(card.source.kind));
  }
  assert.deepEqual(Object.keys(widgetListing(catalog.widgets[0])).sort(), [
    "category",
    "definition",
    "id",
    "owner",
    "path",
    "preview",
  ]);
});

test("plugins and their Widgets name each other", () => {
  for (const one of catalog.widgets) {
    if (one.pluginId === null) {
      assert.equal(one.owner, null);
      continue;
    }
    const owner = catalog.plugins.find(
      ({ detail }) => detail.packageId === one.pluginId,
    );
    assert.ok(owner, `${one.id} has no plugin page`);
    assert.equal(one.owner, owner.detail.name);
    assert.ok(widgetsOf(catalog, owner).includes(one));
  }
  const sign = catalog.plugins.find(
    ({ detail }) => detail.packageId === "room_sign",
  );
  assert.ok(sign);
  assert.deepEqual(
    widgetsOf(catalog, sign).map(({ id }) => id),
    ["room_sign_room-sign"],
  );
});

test("related entries never include the page itself", () => {
  for (const plugin of catalog.plugins)
    assert.ok(!relatedPlugins(catalog, plugin).includes(plugin));
  for (const one of catalog.widgets) {
    const related = relatedWidgets(catalog, one);
    assert.equal(related.length, 4);
    assert.ok(!related.includes(one));
  }
});

test("search and filters find plugins and Widgets", () => {
  const entry = {
    sourceKind: "marketplace" as const,
    categories: ["operations", "display"],
    text: ["Fleet Monitor", "See every screen"],
  };
  assert.ok(matchesPlugin(entry, "fleet"));
  assert.ok(!matchesPlugin(entry, "square"));
  assert.ok(matchesPlugin(entry, "", "Display"));
  assert.ok(!matchesPlugin(entry, "", "Hardware"));
  assert.ok(matchesPlugin(entry, "", "All", "marketplace"));
  assert.ok(!matchesPlugin(entry, "", "All", "included"));
  const found = searchWidgets(catalog.widgets, "price").map(({ id }) => id);
  assert.ok(found.includes("menu"), found.join());
});

test("notes describe Widgets and Data Sources that exist", () => {
  const published = catalog.widgets.map(({ id }) => id);
  for (const id of Object.keys(widgetNotes))
    assert.ok(
      sources.widgets.some(({ manifest }) => manifest.id === id),
      `notes for ${id}, which is not a Widget`,
    );
  for (const id of published.filter((id) => !id.includes(".")))
    assert.ok(widgetNotes[id]?.uses.length, `${id} has no uses`);
  const known = sources.dataSources.map(({ id }) => id);
  for (const [id, { sources: names = [] }] of Object.entries(widgetNotes))
    for (const name of names)
      assert.ok(known.includes(name), `${id}: no Data Source ${name}`);
  for (const id of Object.keys(pluginGuides))
    assert.ok(sources.plugins.some(({ manifest }) => manifest.id === id));
});

test("releases count from the newest unbroken run of Stable versions", () => {
  assert.deepEqual(
    stableVersions(["v1.10.0", "v1.2.0", "v1.6.0-beta.1", "v0.27.0", "edge"]),
    ["1.2.0", "1.10.0"],
  );
  assert.deepEqual(
    firstReleases([
      { version: "1.0.0", ids: ["a", "back", "gone"] },
      { version: "1.1.0", ids: ["a"] },
      { version: "1.2.0", ids: ["a", "back", "new"] },
    ]),
    { a: "1.0.0", back: "1.2.0", new: "1.2.0" },
  );
});

test("plugin About normalizes case, spacing and only trailing punctuation", () => {
  assert.deepEqual(
    aboutParagraphs({
      description: "Current conditions.",
      longDescription: "  CURRENT\tCONDITIONS !…。  ",
    }),
    [],
  );
  const longDescription =
    "Current conditions!... Updated hourly.\n\nWorks offline.";
  assert.deepEqual(
    aboutParagraphs({ description: "Current conditions.", longDescription }),
    ["Current conditions!... Updated hourly.", "Works offline."],
  );
});

test("plugin About safely handles long runs of untrusted whitespace and punctuation", () => {
  const longDescription =
    "Current" + "\t".repeat(100_000) + "!".repeat(100_000) + " conditions.";
  assert.deepEqual(
    aboutParagraphs({ description: "Current conditions.", longDescription }),
    [longDescription],
  );
});

test("Website Data Source is optional and belongs in Content; source-driven Widgets still need data", () => {
  const website = catalog.widgets.find(({ id }) => id === "website");
  assert.ok(website?.data);
  assert.equal(website.data.required, false);
  assert.equal(website.data.section, "Content");
  assert.match(website.data.description, /Optional.*data\.room/);
  assert.match(website.data.optionalSetup ?? "", /enable URL variables/);

  for (const id of ["weather", "room_sign_room-sign"]) {
    const widget = catalog.widgets.find((entry) => entry.id === id);
    assert.ok(widget?.data, id);
    assert.equal(widget.data.required, true, id);
    assert.equal(widget.data.section, "Data", id);
  }
  assert.equal(catalog.widgets.find(({ id }) => id === "clock")?.data, null);
});

test("catalog social images render without artwork when a PNG signature cannot be decoded", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tilecast-catalog-artwork-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const broken = join(directory, "broken.png");
  // The Marketplace artwork sniffer recognizes these eight PNG bytes.
  writeFileSync(broken, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const card = {
    eyebrow: "Tilecast plugin",
    name: "Example plugin",
    description: "An example plugin.",
    pictureWidth: 260,
  };
  const textOnly = await renderCatalogSocialImage({ ...card, picture: null });
  const fallback = await renderCatalogSocialImage({ ...card, picture: broken });
  assert.deepEqual(fallback, textOnly);
  const info = await sharp(fallback).metadata();
  assert.equal(info.format, "png");
  assert.equal(info.width, 1200);
  assert.equal(info.height, 630);

  const valid = join(directory, "valid.png");
  await sharp({
    create: { width: 40, height: 40, channels: 3, background: "red" },
  })
    .png()
    .toFile(valid);
  const illustrated = await renderCatalogSocialImage({
    ...card,
    picture: valid,
  });
  assert.notDeepEqual(illustrated, textOnly);
});
