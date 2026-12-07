import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { XMLBuilder } from "fast-xml-parser";
import { docsRoot, sourcePages } from "./docs-routes.mjs";
import { imageExists, readPages } from "./seo-pages.mjs";
import { buildState, validateState } from "./seo-state.mjs";
import { site } from "../src/seo.mjs";

const dist = join(docsRoot, "dist");
const manifest = process.env.SEO_PREVIOUS_MANIFEST;
let previous;
let skipIndexNow = Boolean(process.env.SEO_SKIP_INDEXNOW);
if (manifest && existsSync(manifest)) {
  try {
    previous = validateState(JSON.parse(readFileSync(manifest, "utf8")));
  } catch (error) {
    console.warn(
      `Published SEO manifest is invalid; use source dates and skip IndexNow: ${error.message}`,
    );
    skipIndexNow = true;
  }
}
const today = new Date().toISOString().slice(0, 10);
const pages = [...readPages(dist).values()]
  .filter((page) => page.indexable)
  .sort((a, b) => a.route.localeCompare(b.route));
for (const page of pages)
  assert.deepEqual(
    page.canonicals,
    [site + page.route],
    `${page.route}: incorrect canonical`,
  );

// Bootstrap from actual per-source history, never the current build time for
// existing pages. Omit unknown dates (e.g. shallow checkout, generated hubs).
const sourceDates = new Map();
if (!previous) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: docsRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  try {
    if (git("rev-parse", "--is-shallow-repository") === "false") {
      const sources = sourcePages().filter(({ route }) =>
        pages.some((p) => p.route === route),
      );
      for (const name of readdirSync(join(docsRoot, "src/content/news")))
        if (/\.mdx?$/.test(name))
          sources.push({
            file: `src/content/news/${name}`,
            route: `/news/${name.replace(/\.mdx?$/, "")}/`,
          });
      for (const { file, route } of sources) {
        const date = git("log", "-1", "--format=%cs", "--", file);
        if (date) sourceDates.set(route, date);
      }
    }
  } catch {
    /* Source history is optional; omit dates that cannot be verified. */
  }
}
const { state, changed } = buildState(pages, previous, sourceDates, today);
writeFileSync(join(dist, "seo-state.json"), JSON.stringify(state) + "\n");

const xml = new XMLBuilder({
  ignoreAttributes: false,
  format: true,
  suppressEmptyNode: true,
});
const declaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
const namespace = "http://www.sitemaps.org/schemas/sitemap/0.9";
const imageNamespace = "http://www.google.com/schemas/sitemap-image/1.1";
// Replace the default Starlight sitemap using the final rendered canonical
// routes, with image extensions in the same entries instead of duplicate URLs.
for (const name of readdirSync(dist))
  if (/^sitemap-\d+\.xml$/.test(name)) unlinkSync(join(dist, name));
const files = [];
for (let offset = 0; offset < pages.length; offset += 5000) {
  const name = `sitemap-${files.length}.xml`;
  const urls = pages.slice(offset, offset + 5000).map((page) => ({
    loc: site + page.route,
    ...(state.pages[page.route].lastmod
      ? { lastmod: state.pages[page.route].lastmod }
      : {}),
    "image:image": page.images
      .filter((image) => imageExists(dist, image))
      .slice(0, 1000)
      .map((image) => ({ "image:loc": image })),
  }));
  const content =
    declaration +
    xml.build({
      urlset: {
        "@_xmlns": namespace,
        "@_xmlns:image": imageNamespace,
        url: urls,
      },
    });
  assert.ok(
    Buffer.byteLength(content) < 50 * 1024 * 1024,
    "Sitemap exceeds 50 MiB",
  );
  writeFileSync(join(dist, name), content);
  files.push({ loc: `${site}/${name}` });
}
writeFileSync(
  join(dist, "sitemap-index.xml"),
  declaration +
    xml.build({ sitemapindex: { "@_xmlns": namespace, sitemap: files } }),
);
// Only the publication workflow requests this output. No network calls or
// crawler submissions happen during a local build or pull request check.
if (manifest && !skipIndexNow && process.env.GITHUB_OUTPUT)
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `changed_urls=${JSON.stringify(changed)}\n`,
  );
console.log(
  `Generated sitemap for ${pages.length} canonical pages; ${changed.length} new, changed or removed URLs.`,
);
