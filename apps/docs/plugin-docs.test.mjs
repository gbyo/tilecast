import assert from "node:assert/strict";
import { test } from "node:test";
import {
  absoluteLinks,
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
    'See [takeover](/operations/takeover/#start), [here](#top), [root](/players/), [web](https://example.com/a/) and <a href="/operations/emergency-alerts/setup/">setup</a>.\n\n```md\n[kept](../kept/)\n```\n',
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

test("core page copies have the file names the page actions plugin writes", () => {
  assert.equal(coreCopyPath("index.mdx"), "index.md");
  assert.equal(coreCopyPath("playlists.mdx"), "playlists.md");
  assert.equal(coreCopyPath("operations/index.mdx"), "operations.md");
  assert.equal(coreCopyPath("edge/hardware.mdx"), "edge/hardware.md");
});
