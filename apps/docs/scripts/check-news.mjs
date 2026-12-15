// Check that the static archive and feed expose exactly the same articles.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dist = new URL("../dist/", import.meta.url);
const read = (path) => readFileSync(new URL(path, dist), "utf8");
const site = "https://tilecast.org";
const feed = read("rss.xml");
const index = read("news/index.html");
const archive = read("news/archive/index.html");
const items = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(
  ([, item]) => item,
);
const lists = [
  ...archive.matchAll(/<ul class="news-list[^"]*"[^>]*>([\s\S]*?)<\/ul>/g),
].map(([, list]) => list);
assert.ok(lists.length > 0, "News index has no article list");
const list = lists.join("\n");
const paths = [...list.matchAll(/href="(\/news\/[^\"]+\/)"/g)].map(
  ([, path]) => path,
);
const articleDirs = readdirSync(new URL("news/", dist), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== "archive")
  .map((entry) => `/news/${entry.name}/`);

function checkNewsLayout(html, path, current) {
  assert.doesNotMatch(
    html,
    /<html\b[^>]*\bdata-has-(sidebar|toc)\b/,
    `${path}: unexpected documentation navigation`,
  );
  assert.doesNotMatch(
    html,
    /<nav\b[^>]*\bclass="[^"\n]*\bsidebar\b/,
    `${path}: documentation sidebar rendered`,
  );
  assert.match(html, /class="home-header\b/, `${path}: missing product header`);
  assert.match(
    html,
    /class="product-footer\b/,
    `${path}: missing product footer`,
  );
  assert.match(
    html,
    new RegExp(`href="/news/" aria-current="${current}"`),
    `${path}: News is not selected in the main navigation`,
  );
  assert.equal(
    [...html.matchAll(/<h1\b/g)].length,
    1,
    `${path}: expected one main heading`,
  );
  assert.match(
    html,
    /<main\b[^>]*data-pagefind-body/,
    `${path}: page is missing from search`,
  );
  assert.match(
    html,
    /<title>[^<]+ \| Tilecast<\/title>/,
    `${path}: incorrect page title`,
  );
  assert.match(
    html,
    /<link rel="alternate" type="application\/rss\+xml"[^>]*href="\/rss\.xml"/,
  );
}

checkNewsLayout(index, "/news/", "page");
checkNewsLayout(archive, "/news/archive/", "location");
const landingLists = [
  ...index.matchAll(/<ul class="news-list[^"]*"[^>]*>([\s\S]*?)<\/ul>/g),
]
  .map(([, value]) => value)
  .join("\n");
const landingPaths = [
  ...landingLists.matchAll(/href="(\/news\/[^"]+\/)"/g),
].map(([, path]) => path);
assert.equal(
  new Set(landingPaths).size,
  landingPaths.length,
  "Duplicate landing stories",
);
assert.equal(landingPaths.length, Math.min(paths.length, 10));
assert.ok(landingPaths.every((path) => paths.includes(path)));
assert.match(index, /href="\/news\/archive\/"/);
if (paths.length)
  assert.equal(
    [...landingLists.matchAll(/<li\b[^>]*class="[^"]*\bnews-featured\b/g)]
      .length,
    1,
  );

assert.match(feed, /<rss version="2.0"/);
assert.ok(feed.includes(`<link>${site}/news/</link>`));
assert.ok(feed.includes(`href="${site}/rss.xml" rel="self"`));
assert.deepEqual(
  items.map((item) => item.match(/<link>([^<]+)<\/link>/)?.[1]),
  paths.map((path) => site + path),
  "Feed and news archive must contain the same articles in the same order",
);
assert.deepEqual([...paths].sort(), articleDirs.sort());
assert.equal(
  new Set(paths).size,
  paths.length,
  "Duplicate stories in news index",
);
const categorized = [];
for (const category of ["release", "announcement", "project-update", "story"]) {
  const categoryFeed = read("news-feed/" + category + ".xml");
  const categoryItems = [
    ...categoryFeed.matchAll(/<item>([\s\S]*?)<\/item>/g),
  ].map(([, item]) => item.match(/<link>([^<]+)<\/link>/)?.[1]);
  categorized.push(...categoryItems);
}
assert.deepEqual(
  categorized.sort(),
  paths.map((path) => site + path).sort(),
  "Category feeds must partition all articles",
);

let latest = Infinity;
for (const [i, path] of paths.entries()) {
  const item = items[i];
  const date = Date.parse(item.match(/<pubDate>([^<]+)<\/pubDate>/)?.[1] ?? "");
  assert.ok(
    Number.isFinite(date) && date <= latest,
    "Feed is not newest first",
  );
  latest = date;
  assert.ok(item.includes(`<guid isPermaLink="true">${site}${path}</guid>`));
  const article = read(`${path.slice(1)}index.html`);
  checkNewsLayout(article, path, "location");
  assert.match(
    article,
    /<article\b[^>]*class="news-article"[^>]*aria-labelledby="_top"/,
  );
  assert.ok(article.includes(`datetime="${new Date(date).toISOString()}"`));
  assert.ok(article.includes('href="/news/"'));
  assert.match(article, /\d+ min read/);
  assert.ok(
    readFileSync(new URL(`news-social/${path.split("/")[2]}.png`, dist))
      .length > 0,
  );
}

for (const path of [
  "index.html",
  "news/index.html",
  "news/archive/index.html",
]) {
  assert.match(
    read(path),
    /<link rel="alternate" type="application\/rss\+xml"[^>]*href="\/rss\.xml"/,
  );
}

console.log(`News check passed for ${paths.length} articles and the RSS feed.`);
