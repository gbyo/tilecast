// Check that the static news index and feed expose exactly the same articles.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dist = new URL("../dist/", import.meta.url);
const read = (path) => readFileSync(new URL(path, dist), "utf8");
const site = "https://tilecast.org";
const feed = read("rss.xml");
const index = read("news/index.html");
const items = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(
  ([, item]) => item,
);
const list = index.match(
  /<ul class="news-list[^\"]*"[^>]*>([\s\S]*?)<\/ul>/,
)?.[1];
assert.ok(list !== undefined, "News index has no article list");
const paths = [...list.matchAll(/href="(\/news\/[^\"]+\/)"/g)].map(
  ([, path]) => path,
);
const articleDirs = readdirSync(new URL("news/", dist), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `/news/${entry.name}/`);

assert.match(feed, /<rss version="2.0"/);
assert.ok(feed.includes(`<link>${site}/news/</link>`));
assert.ok(feed.includes(`href="${site}/rss.xml" rel="self"`));
assert.deepEqual(
  items.map((item) => item.match(/<link>([^<]+)<\/link>/)?.[1]),
  paths.map((path) => site + path),
  "Feed and news index must contain the same articles in the same order",
);
assert.deepEqual([...paths].sort(), articleDirs.sort());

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
  assert.ok(article.includes(`datetime="${new Date(date).toISOString()}"`));
  assert.ok(article.includes('href="/news/"'));
}

for (const path of ["index.html", "news/index.html"]) {
  assert.match(
    read(path),
    /<link rel="alternate" type="application\/rss\+xml"[^>]*href="\/rss\.xml"/,
  );
}

console.log(`News check passed for ${paths.length} articles and the RSS feed.`);
