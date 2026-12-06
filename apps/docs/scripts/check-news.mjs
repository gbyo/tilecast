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
const lists = [...index.matchAll(/<ul class="news-list[^"]*"[^>]*>([\s\S]*?)<\/ul>/g)].map(([, list]) => list);
assert.ok(lists.length > 0, "News index has no article list");
const list = lists.join("\n");
const paths = [...list.matchAll(/href="(\/news\/[^\"]+\/)"/g)].map(
  ([, path]) => path,
);
const articleDirs = readdirSync(new URL("news/", dist), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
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
if (paths.length) {
  assert.equal(
    [...list.matchAll(/<li\b[^>]*class="[^"\n]*\bnews-featured\b/g)].length,
    1,
  );
  assert.match(
    list,
    /^\s*<li\b[^>]*class="[^"\n]*\bnews-featured\b/,
    "Newest article should lead the index",
  );
}

assert.match(feed, /<rss version="2.0"/);
assert.ok(feed.includes(`<link>${site}/news/</link>`));
assert.ok(feed.includes(`href="${site}/rss.xml" rel="self"`));
assert.deepEqual(
  items.map((item) => item.match(/<link>([^<]+)<\/link>/)?.[1]),
  paths.map((path) => site + path),
  "Feed and news index must contain the same articles in the same order",
);
assert.deepEqual([...paths].sort(), articleDirs.sort());
assert.equal(new Set(paths).size, paths.length, "Duplicate stories in news index");
if (paths.length > 0) {
  assert.equal([...lists[0].matchAll(/<li\b/g)].length, 1);
}
if (paths.length > 1) {
  assert.equal([...lists[1].matchAll(/<li\b/g)].length, Math.min(4, paths.length - 1));
  assert.match(index, /id="more-news"/);
}
if (paths.length > 5) {
  assert.equal(lists.length, 3, "Expected a lead, recent posts and a compact archive");
  assert.match(index, /id="older-posts"/);
  assert.doesNotMatch(lists[2], /news-summary/);
}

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
}

for (const path of ["index.html", "news/index.html"]) {
  assert.match(
    read(path),
    /<link rel="alternate" type="application\/rss\+xml"[^>]*href="\/rss\.xml"/,
  );
}

console.log(`News check passed for ${paths.length} articles and the RSS feed.`);
