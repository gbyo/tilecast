// Check emitted srcsets, not just component options: Astro can generate an
// additional transform for the fallback src if it is not in the srcset.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "parse5";

const dist = new URL("../dist/", import.meta.url);
const read = (route) => parse(readFileSync(new URL(route, dist), "utf8"));
const attr = (node, name) =>
  node.attrs?.find((attribute) => attribute.name === name)?.value;
function* walk(node) {
  yield node;
  for (const child of node.childNodes ?? []) yield* walk(child);
}
const find = (node, predicate) => [...walk(node)].filter(predicate);
const hasClass = (node, name) =>
  attr(node, "class")?.split(/\s+/).includes(name);

function candidates(node) {
  const entries = (attr(node, "srcset") ?? "").split(",").map((candidate) => {
    const [url, descriptor] = candidate.trim().split(/\s+/);
    assert.match(descriptor ?? "", /^\d+w$/);
    assert.ok(url.startsWith("/_astro/") && url.endsWith(".webp"), url);
    assert.ok(existsSync(new URL(url.slice(1), dist)), url);
    return [Number.parseInt(descriptor, 10), url];
  });
  const result = new Map(entries);
  assert.equal(result.size, entries.length);
  if (node.tagName === "img") {
    assert.ok(
      [...result.values()].includes(attr(node, "src")),
      "Extra fallback image",
    );
  }
  return result;
}

function checkPicture(picture, budget) {
  const [light] = find(picture, (node) => node.tagName === "img");
  const [dark] = find(picture, (node) => node.tagName === "source");
  const lightWidths = candidates(light);
  const darkWidths = candidates(dark);
  assert.ok(lightWidths.size <= budget && lightWidths.size >= 2);
  assert.deepEqual([...darkWidths.keys()], [...lightWidths.keys()]);
  assert.ok(
    [...darkWidths.values()].every(
      (url) => ![...lightWidths.values()].includes(url),
    ),
  );
  assert.equal(attr(dark, "sizes"), attr(light, "sizes"));
}

const screenshots = find(
  read("layouts/index.html"),
  (node) => attr(node, "data-theme-screenshot") !== undefined,
);
assert.ok(screenshots.length > 0);
for (const picture of screenshots) checkPicture(picture, 3);

const posters = find(read("index.html"), (node) =>
  hasClass(node, "tour-poster"),
);
assert.equal(posters.length, 4);
for (const picture of posters) checkPicture(picture, 2);

const archive = read("news/archive/index.html");
const articles = new Map();
for (const entry of find(archive, (node) =>
  hasClass(node, "news-archive-entry"),
)) {
  const [thumb] = find(entry, (node) => node.tagName === "img");
  if (!thumb) continue;
  const [link] = find(entry, (node) => node.tagName === "a");
  const route = attr(link, "href");
  const small = candidates(thumb);
  const [cover] = find(read(route.slice(1) + "index.html"), (node) =>
    hasClass(node, "news-article-cover"),
  );
  const large = candidates(cover);
  assert.ok(small.size <= 1 && large.size <= 2, route);
  const all = new Map([...small, ...large]);
  assert.ok(all.size <= 3, route);
  articles.set(route, all);
}
assert.ok(articles.size > 0);
for (const entry of find(read("news/index.html"), (node) =>
  hasClass(node, "news-entry"),
)) {
  const [cover] = find(entry, (node) => node.tagName === "img");
  if (!cover) continue;
  const [link] = find(entry, (node) => node.tagName === "a");
  const route = attr(link, "href");
  const sizes = candidates(cover);
  assert.ok(sizes.size <= 2, route);
  for (const [width, url] of sizes) {
    assert.equal(articles.get(route)?.get(width), url, route);
  }
}

console.log(
  "Responsive image budgets and shared news cover variants verified.",
);
