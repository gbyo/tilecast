import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const site = "https://tilecast.org";
const read = (path) => readFileSync(join(dist, path), "utf8");
const walk = (path) =>
  readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walk(join(path, entry.name))
      : [join(path, entry.name)],
  );
const attributes = (tag) =>
  Object.fromEntries(
    [...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [
      key,
      value,
    ]),
  );
const tags = (html, name) =>
  [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map(([tag]) =>
    attributes(tag),
  );
const canonical = (html) =>
  tags(html, "link").filter((tag) => tag.rel === "canonical");
const meta = (html, name) =>
  tags(html, "meta").find((tag) => tag.name === name || tag.property === name)
    ?.content;
const jsonLd = (html) =>
  [
    ...html.matchAll(
      /<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
    ),
  ].map(([, json]) => JSON.parse(json));
const required = new Set([
  "/",
  "/features/",
  "/setup/",
  "/guides/",
  "/news/",
  "/news/archive/",
  "/changelog/",
  "/download/",
]);
const titles = new Map();
const warnings = [];
const routes = new Set();
const redirectRoutes = new Set();

for (const file of walk(dist).filter(
  (path) => path.endsWith("/index.html") || path.endsWith("\\index.html"),
)) {
  const route =
    "/" +
    relative(dist, file)
      .split("\\")
      .join("/")
      .replace(/index\.html$/, "");
  const html = readFileSync(file, "utf8");
  if (/http-equiv="refresh"/i.test(html)) {
    redirectRoutes.add(route);
    continue;
  }
  routes.add(route);
  const title = html.match(/<title>([^<]+)<\/title>/i)?.[1];
  const description = meta(html, "description");
  const canonicals = canonical(html);
  const issues = [];
  if (!title?.trim()) issues.push("missing title");
  if (!description?.trim()) issues.push("missing description");
  if (canonicals.length !== 1 || canonicals[0].href !== site + route)
    issues.push("missing, duplicate or mismatched canonical");
  if (title) {
    if (titles.has(title))
      warnings.push(`${route}: title also used by ${titles.get(title)}`);
    else titles.set(title, route);
  }
  if (
    issues.length &&
    (required.has(route) ||
      route.startsWith("/news/") ||
      route.startsWith("/changelog/"))
  )
    assert.fail(`${route}: ${issues.join(", ")}`);
  if (issues.length) warnings.push(`${route}: ${issues.join(", ")}`);
  const data = jsonLd(html).flatMap((entry) => entry["@graph"] ?? [entry]);
  if (route === "/") {
    assert.equal(meta(html, "og:image"), site + "/social-card.png");
    assert.equal(meta(html, "twitter:card"), "summary_large_image");
    assert.ok(data.some((entry) => entry["@type"] === "WebSite"));
    assert.ok(data.some((entry) => entry["@type"] === "SoftwareApplication"));
  }
  if (
    route.startsWith("/news/") &&
    route !== "/news/" &&
    route !== "/news/archive/"
  ) {
    assert.ok(
      data.some((entry) => entry["@type"] === "BlogPosting"),
      `${route}: missing article metadata`,
    );
    assert.equal(
      meta(html, "og:type"),
      "article",
      `${route}: incorrect Open Graph type`,
    );
    assert.equal(meta(html, "og:site_name"), "Tilecast");
    const image = meta(html, "og:image");
    assert.ok(
      image?.startsWith(site + "/"),
      `${route}: missing local social image`,
    );
    assert.ok(
      existsSync(join(dist, new URL(image).pathname.slice(1))),
      `${route}: missing social image file`,
    );
  }
}
for (const route of required)
  assert.ok(routes.has(route), `${route}: missing page`);
assert.ok(existsSync(join(dist, "social-card.png")), "Missing social preview");
const sitemapIndex = read("sitemap-index.xml");
const sitemapFiles = [...sitemapIndex.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
  ([, url]) => new URL(url).pathname.slice(1),
);
assert.ok(sitemapFiles.length, "Missing sitemap entries");
const indexed = new Set(
  sitemapFiles.flatMap((file) =>
    [...read(file).matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      ([, url]) => new URL(url).pathname,
    ),
  ),
);
for (const route of required)
  assert.ok(indexed.has(route), `${route}: absent from sitemap`);
for (const route of routes)
  if (route.startsWith("/news/"))
    assert.ok(indexed.has(route), `${route}: absent from sitemap`);
for (const route of indexed) {
  if (redirectRoutes.has(route) || !routes.has(route))
    warnings.push(`${route}: sitemap contains a redirect or non-page URL`);
}
for (const warning of warnings) console.warn(warning);
console.log(
  `SEO checks passed for product pages; ${warnings.length} site-wide audit warnings.`,
);
