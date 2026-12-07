// Verify the published HTML and RSS are complete and agree with the source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseChangelog } from "../changelog.mjs";

const dist = new URL("../dist/", import.meta.url);
const read = (path) => readFileSync(new URL(path, dist), "utf8");
const entries = parseChangelog(
  readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8"),
);
const index = read("changelog/index.html");
const feed = read("changelog/rss.xml");

for (const entry of entries) {
  const path = `/changelog/${entry.id}/`;
  assert.ok(index.includes(`href="${path}"`), `Missing index entry: ${path}`);
  const detail = read(`changelog/${entry.id}/index.html`);
  assert.ok(
    detail.includes('class="home-header'),
    `Missing product header: ${path}`,
  );
  assert.ok(
    detail.includes('class="product-footer'),
    `Missing footer: ${path}`,
  );
  assert.doesNotMatch(detail, /<html\b[^>]*\bdata-has-(sidebar|toc)\b/);
  assert.equal([...detail.matchAll(/<h1\b/g)].length, 1);
  assert.ok(
    detail.includes(`href="https://tilecast.org${path}"`),
    `Missing canonical URL: ${path}`,
  );
  for (const match of entry.body.matchAll(
    /https:\/\/github\.com\/gbyo\/tilecast\/(?:pull\/\d+|commit\/[a-f0-9]{40}|releases\/tag\/[\w.-]+)/g,
  )) {
    assert.ok(
      detail.includes(`href="${match[0]}"`),
      `Missing source link ${match[0]} on ${path}`,
    );
  }
  assert.equal(
    feed.includes(`<link>https://tilecast.org${path}</link>`),
    entry.channel !== "history",
    `Incorrect feed membership: ${path}`,
  );
}
assert.equal(
  [...feed.matchAll(/<item>/g)].length,
  entries.filter((entry) => entry.channel !== "history").length,
);
console.log(`Changelog check passed for ${entries.length} entries.`);
