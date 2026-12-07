// Checks the built plugin and Widget directories: every listing is in the
// HTML a browser gets before any script runs, has its own page, and loads
// nothing from a package's publisher.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "parse5";
import { buildCatalog, readSources } from "../src/catalog/catalog.ts";
import { site } from "../src/seo.mjs";
import { imageExists, readPages } from "./seo-pages.mjs";

const docs = fileURLToPath(new URL("../", import.meta.url));
const dist = join(docs, "dist");
const catalog = buildCatalog(readSources(join(docs, "../..")), {
  image: () => undefined,
  preview: () => undefined,
});
const pages = readPages(dist);
const elements = (node, found = []) => {
  if (node.tagName)
    found.push({
      name: node.tagName,
      ...Object.fromEntries(
        (node.attrs ?? []).map(({ name, value }) => [name, value]),
      ),
    });
  for (const child of node.childNodes ?? []) elements(child, found);
  return found;
};
const read = (route) =>
  elements(parse(readFileSync(join(dist, route, "index.html"), "utf8")));

for (const [directory, entries] of [
  ["/plugins/", catalog.plugins],
  ["/widgets/", catalog.widgets],
]) {
  const links = read(directory)
    .filter(({ name }) => name === "a")
    .map(({ href }) => href);
  for (const { path } of entries)
    assert.ok(links.includes(path), `${directory} does not link to ${path}`);
  const listed = pages
    .get(directory)
    .data.find((entry) => entry["@type"] === "CollectionPage");
  assert.deepEqual(
    listed?.mainEntity.itemListElement.map(({ url }) => url),
    entries.map(({ path }) => site + path),
    `${directory}: structured data does not match`,
  );
  // Nothing but the listed entries has a page.
  assert.deepEqual(
    [...pages.keys()]
      .filter((route) => route.startsWith(directory) && route !== directory)
      .sort(),
    entries.map(({ path }) => path).sort(),
  );
}

for (const { path } of [
  { path: "/plugins/" },
  { path: "/widgets/" },
  ...catalog.plugins,
  ...catalog.widgets,
]) {
  const page = pages.get(path);
  assert.ok(page?.indexable, `${path} is missing or not indexable`);
  const found = read(path);
  assert.equal(
    found.filter(({ name }) => name === "h1").length,
    1,
    `${path}: needs one h1`,
  );
  for (const { src } of found.filter(({ name }) => name === "img"))
    assert.ok(
      src.startsWith("/") && imageExists(dist, site + src),
      `${path}: ${src} is not a picture on this website`,
    );
  const social = page.meta("og:image");
  assert.ok(
    social?.startsWith(site) && imageExists(dist, social),
    `${path}: no social picture`,
  );
}
for (const { path, detail } of catalog.plugins) {
  const software = pages
    .get(path)
    .data.find((entry) => entry["@type"] === "SoftwareApplication");
  assert.equal(software?.name, detail.name, `${path}: no software metadata`);
  for (const invented of ["aggregateRating", "review", "interactionStatistic"])
    assert.ok(!(invented in software), `${path}: ${invented}`);
}
console.log(
  `Checked ${catalog.plugins.length} plugin and ${catalog.widgets.length} Widget pages.`,
);
