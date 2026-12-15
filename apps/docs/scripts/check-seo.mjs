import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { imageExists, readPages } from "./seo-pages.mjs";
import { validDate, validateState } from "./seo-state.mjs";
import { site } from "../src/seo.mjs";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const read = (path) => readFileSync(join(dist, path), "utf8");
const pages = readPages(dist);
const canonicalPages = new Map([...pages].filter(([, page]) => page.indexable));
const required = [
  "/",
  "/features/",
  "/setup/",
  "/guides/",
  "/news/",
  "/news/archive/",
  "/changelog/",
  "/download/",
];
const warnings = [];
const titles = new Map();
const descriptions = new Map();
for (const [route, page] of canonicalPages) {
  assert.deepEqual(
    page.canonicals,
    [site + route],
    `${route}: incorrect canonical`,
  );
  assert.ok(page.title.trim(), `${route}: missing title`);
  assert.ok(page.description.trim(), `${route}: missing description`);
  for (const [value, index, label] of [
    [page.title, titles, "title"],
    [page.description, descriptions, "description"],
  ]) {
    if (index.has(value))
      warnings.push(`${route}: ${label} also used by ${index.get(value)}`);
    else index.set(value, route);
  }
  if (route === "/") {
    assert.equal(page.meta("og:image"), site + "/social-card.png");
    assert.equal(page.meta("twitter:card"), "summary_large_image");
    for (const type of ["WebSite", "SoftwareApplication", "Organization"])
      assert.ok(
        page.data.some((entry) => entry["@type"] === type),
        `Home: missing ${type}`,
      );
    const app = page.data.find(
      (entry) => entry["@type"] === "SoftwareApplication",
    );
    assert.equal(app.offers.price, 0);
    assert.equal(app.downloadUrl, site + "/download/");
  } else {
    const breadcrumb = page.data.find(
      (entry) => entry["@type"] === "BreadcrumbList",
    );
    assert.ok(breadcrumb, `${route}: missing breadcrumbs`);
    const items = breadcrumb.itemListElement;
    assert.ok(items.length >= 2, `${route}: incomplete breadcrumb trail`);
    assert.equal(items[0].item, site + "/");
    assert.equal(items.at(-1).item, site + route);
    for (const [index, item] of items.entries()) {
      assert.equal(item.position, index + 1);
      assert.ok(
        item.name.trim() &&
          item.item.startsWith(site + "/") &&
          canonicalPages.has(new URL(item.item).pathname),
        `${route}: invalid breadcrumb ${item.item}`,
      );
    }
  }
  if (
    route.startsWith("/news/") &&
    route !== "/news/" &&
    route !== "/news/archive/"
  ) {
    assert.ok(
      page.data.some((entry) => entry["@type"] === "BlogPosting"),
      `${route}: missing article metadata`,
    );
    assert.equal(page.meta("og:type"), "article");
    assert.equal(page.meta("og:site_name"), "Tilecast");
    assert.ok(
      imageExists(dist, page.meta("og:image")),
      `${route}: missing social image`,
    );
  }
}
for (const route of required)
  assert.ok(canonicalPages.has(route), `${route}: missing indexable page`);
assert.ok(pages.get("/404.html")?.noindex, "404 page must be noindex");
assert.ok(existsSync(join(dist, "social-card.png")), "Missing social preview");
assert.match(
  read("indexnow.txt").trim(),
  /^[a-f0-9]{32}$/,
  "Invalid IndexNow verification key",
);
assert.ok(
  read("robots.txt").includes(`Sitemap: ${site}/sitemap-index.xml`),
  "robots.txt is missing the sitemap index",
);

const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  isArray: (_name, path) =>
    ["sitemapindex.sitemap", "urlset.url", "urlset.url.image:image"].includes(
      path,
    ),
});
const parseXml = (file) => {
  const source = read(file);
  assert.equal(XMLValidator.validate(source), true, `${file}: invalid XML`);
  return parser.parse(source);
};
const state = validateState(JSON.parse(read("seo-state.json")));
const index = parseXml("sitemap-index.xml").sitemapindex.sitemap;
assert.ok(index.length, "Missing sitemap entries");
const indexed = new Set();
let imageCount = 0;
for (const { loc } of index) {
  assert.ok(
    loc.startsWith(site + "/sitemap-") &&
      /^\/sitemap-\d+\.xml$/.test(new URL(loc).pathname),
    `Invalid sitemap: ${loc}`,
  );
  const entries = parseXml(new URL(loc).pathname.slice(1)).urlset.url;
  assert.ok(entries.length > 0 && entries.length <= 50000);
  for (const entry of entries) {
    const route = new URL(entry.loc).pathname;
    assert.equal(
      entry.loc,
      site + route,
      `Noncanonical sitemap URL: ${entry.loc}`,
    );
    assert.ok(
      canonicalPages.has(route),
      `Redirect, noindex or non-page in sitemap: ${route}`,
    );
    assert.ok(!indexed.has(route), `Duplicate sitemap URL: ${route}`);
    indexed.add(route);
    assert.ok(
      state.pages[route],
      `Sitemap page missing from manifest: ${route}`,
    );
    assert.equal(
      state.pages[route].fingerprint,
      canonicalPages.get(route).fingerprint,
    );
    assert.equal(
      entry.lastmod,
      state.pages[route].lastmod,
      `Incorrect lastmod: ${route}`,
    );
    assert.ok(entry.lastmod === undefined || validDate(entry.lastmod));
    const images = (entry["image:image"] ?? []).map(
      (image) => image["image:loc"],
    );
    assert.deepEqual(
      images,
      canonicalPages
        .get(route)
        .images.filter((image) => imageExists(dist, image))
        .slice(0, 1000),
      `${route}: incorrect image sitemap entries`,
    );
    imageCount += images.length;
  }
}
for (const route of canonicalPages.keys())
  assert.ok(indexed.has(route), `${route}: absent from sitemap`);
assert.equal(
  Object.keys(state.pages).length,
  indexed.size,
  "Manifest and sitemap diverge",
);
assert.ok(imageCount > 0, "Image sitemap is empty");
for (const warning of warnings.slice(0, 20)) console.warn(warning);
console.log(
  `SEO checks passed for ${indexed.size} canonical pages and ${imageCount} image entries; ${warnings.length} duplicate metadata warnings.`,
);
