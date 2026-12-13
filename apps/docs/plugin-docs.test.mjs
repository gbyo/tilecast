import assert from "node:assert/strict";
import { test } from "node:test";
import {
  absoluteLinks,
  coreCopyOfFile,
  coreCopyPath,
  pageMarkdown,
  pluginDocPages,
  pluginPageCopy,
  withoutHtmlComments,
} from "./plugin-docs.mjs";
import {
  linksInSource,
  resolveInternal,
  sourcePages,
} from "./scripts/docs-routes.mjs";

test("removes comments until none is left", () => {
  assert.equal(withoutHtmlComments("a<!-- one -->b"), "ab");
  assert.equal(withoutHtmlComments("a<!<!---->--b"), "ab");
  assert.equal(
    withoutHtmlComments("unterminated <!-- rest"),
    "unterminated  rest",
  );
  for (const input of ["<!<!---->--", "<!-<!---->--", "<!--<!---->-->"]) {
    assert.doesNotMatch(withoutHtmlComments(input), /<!--/);
  }
});

test("keeps code fences as written", () => {
  const source =
    "---\ntitle: Sample\n---\nText <!-- hidden -->\n\n```html\n<!-- shown -->\n```\n";
  assert.equal(
    pageMarkdown(source),
    "# Sample\n\nText \n\n```html\n<!-- shown -->\n```\n",
  );
});

// Plugin guides stay out of the sidebar. The plugin hub is how a reader finds
// them, so each guide a manifest declares must be linked from it.
test("every plugin guide is linked from the plugin hub", () => {
  const hub = sourcePages().find(
    (page) => page.route === "/operations/plugins/",
  );
  assert.ok(hub, "the plugin hub page exists");
  const linked = new Set(
    linksInSource(hub.text).map((link) =>
      resolveInternal(link.value, hub.route),
    ),
  );
  for (const page of pluginDocPages()) {
    assert.ok(linked.has(`/${page.id}/`), `${page.id} is linked from the hub`);
  }
});

// A Markdown copy is served at /a/b.md, one folder above its page at /a/b/.
test("relative links in a Markdown copy resolve against the HTML page", () => {
  assert.equal(
    absoluteLinks(
      'See [takeover](../takeover/#start), [here](#top), [root](/players/), [web](https://example.com/a/) and <a href="setup/">setup</a>.\n\n```md\n[kept](../kept/)\n```\n',
      "/operations/emergency-alerts/",
    ),
    'See [takeover](https://tilecast.org/operations/takeover/#start), [here](#top), [root](https://tilecast.org/players/), [web](https://example.com/a/) and <a href="https://tilecast.org/operations/emergency-alerts/setup/">setup</a>.\n\n```md\n[kept](../kept/)\n```\n',
  );
});

test("every link in a plugin page copy goes where the page link goes", () => {
  const pages = sourcePages();
  for (const plugin of pluginDocPages()) {
    const route = `/${plugin.id}/`;
    const page = pages.find((candidate) => candidate.route === route);
    assert.ok(page, `${plugin.id} is a source page`);
    const expected = linksInSource(page.text)
      .map((link) => resolveInternal(link.value, route))
      .filter((link) => link !== undefined);
    // Resolve the copy's links from the copy's own URL, as a reader does.
    const actual = linksInSource(pluginPageCopy(plugin))
      .map((link) =>
        resolveInternal(link.value, `/${plugin.id}.md`.replace(/[^/]*$/, "")),
      )
      .filter((link) => link !== undefined);
    assert.deepEqual(actual, expected, plugin.id);
  }
});

// A copy pasted into another site keeps its links on Tilecast.
test("links in a Markdown copy name the Tilecast host", () => {
  const copy = absoluteLinks(
    "[Server](./server/), [root](/players/), [other](//example.com/x/) and [anchor](#top)",
    "/troubleshooting/",
  );
  const links = [...copy.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
  // Resolved from a page on another host, as a pasted copy is.
  assert.deepEqual(
    links.map(
      (link) => new URL(link, "https://github.com/gbyo/tilecast/issues/1").href,
    ),
    [
      "https://tilecast.org/troubleshooting/server/",
      "https://tilecast.org/players/",
      "https://example.com/x/",
      "https://github.com/gbyo/tilecast/issues/1#top",
    ],
  );
});

test("core page copies are found from Windows paths too", () => {
  assert.equal(
    coreCopyOfFile("src\\content\\docs\\edge\\hardware.mdx"),
    "edge/hardware.md",
  );
  assert.equal(
    coreCopyOfFile("src/content/docs/troubleshooting.mdx"),
    "troubleshooting.md",
  );
  assert.equal(coreCopyOfFile("../../plugins/x/docs/index.mdx"), undefined);
});

test("core page copies have the file names the page actions plugin writes", () => {
  assert.equal(coreCopyPath("index.mdx"), "index.md");
  assert.equal(coreCopyPath("playlists.mdx"), "playlists.md");
  assert.equal(coreCopyPath("operations/index.mdx"), "operations.md");
  assert.equal(coreCopyPath("edge/hardware.mdx"), "edge/hardware.md");
});
