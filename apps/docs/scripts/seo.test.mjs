import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePage, reachablePages, readPages } from "./seo-pages.mjs";
import { buildState, validateState } from "./seo-state.mjs";
import {
  articleSchema,
  breadcrumbSchema,
  productSchema,
  endpointDescriptions,
  structuredDataHead,
  site,
} from "../src/seo.mjs";

const sample = (body, extra = "") =>
  `<html><head><title>Example</title><meta name="description" content="A guide"><link rel="canonical" href="${site}/guide/">${extra}</head><body><main>${body}</main></body></html>`;

test("fingerprints ignore scripts, styling, IDs and navigation but detect content changes", () => {
  const first = parsePage(
    sample(
      '<h1 id="a">Guide</h1><p>Read <a href="/docs/">the docs</a>.</p><nav>Next</nav>',
    ),
    "/guide/",
  );
  const equivalent = parsePage(
    sample(
      '<h1 class="changed" id="b">Guide</h1><p>Read <a href="https://tilecast.org/docs/">the docs</a>.</p><nav>Previous</nav><script>changed()</script>',
    ),
    "/guide/",
  );
  assert.equal(first.fingerprint, equivalent.fingerprint);
  assert.notEqual(
    first.fingerprint,
    parsePage(
      sample('<h1>Guide</h1><p>Read <a href="/other/">the docs</a>.</p>'),
      "/guide/",
    ).fingerprint,
  );
  assert.notEqual(
    first.fingerprint,
    parsePage(sample("<h1>Changed</h1>"), "/guide/").fingerprint,
  );
});

test("fingerprints preserve code indentation and responsive image changes", () => {
  const a = parsePage(sample("<pre>cli:\npath: example</pre>"), "/guide/");
  const b = parsePage(sample("<pre>cli:\n  path: example</pre>"), "/guide/");
  assert.notEqual(a.fingerprint, b.fingerprint);
  const picture = (dark) =>
    sample(
      `<picture><source srcset="/${dark}.webp 2x"><img src="/light.webp" alt="Screenshot"></picture>`,
    );
  assert.notEqual(
    parsePage(picture("dark"), "/guide/").fingerprint,
    parsePage(picture("dark-new"), "/guide/").fingerprint,
  );
});

test("local image bytes and shared social card changes invalidate affected pages", (t) => {
  const dist = mkdtempSync(join(tmpdir(), "tilecast-seo-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  mkdirSync(join(dist, "guide"));
  writeFileSync(
    join(dist, "guide/index.html"),
    sample(
      '<picture><source srcset="/dark.webp 2x"><img src="/light.webp" alt="Screenshot"></picture>',
      '<meta property="og:image" content="/social.png">',
    ),
  );
  for (const name of ["dark.webp", "light.webp", "social.png"])
    writeFileSync(join(dist, name), "original");
  const fingerprint = () => readPages(dist).get("/guide/").fingerprint;
  const before = fingerprint();
  writeFileSync(join(dist, "dark.webp"), "different dark image");
  const dark = fingerprint();
  assert.notEqual(dark, before);
  writeFileSync(join(dist, "social.png"), "different preview");
  assert.notEqual(fingerprint(), dark);
});

test("manifest keeps dates on unchanged pages, reports additions/changes/removals", () => {
  const first = parsePage(sample("Original"), "/guide/");
  const removed = parsePage(sample("Removed"), "/removed/");
  const initial = buildState(
    [first, removed],
    undefined,
    new Map([["/guide/", "2026-11-01"]]),
    "2026-12-01",
  );
  validateState(initial.state);
  assert.equal(initial.state.pages["/guide/"].lastmod, "2026-11-01");
  assert.equal(initial.state.pages["/removed/"].lastmod, undefined);
  const next = buildState(
    [first, { route: "/new/", fingerprint: "a".repeat(64) }],
    initial.state,
    new Map(),
    "2026-12-02",
  );
  assert.equal(next.state.pages["/guide/"].lastmod, "2026-11-01");
  assert.equal(next.state.pages["/new/"].lastmod, "2026-12-02");
  assert.deepEqual(next.changed, [site + "/new/", site + "/removed/"]);
  const changed = buildState(
    [parsePage(sample("Updated"), "/guide/")],
    next.state,
    new Map(),
    "2026-12-03",
  );
  assert.equal(changed.state.pages["/guide/"].lastmod, "2026-12-03");
  assert.deepEqual(
    buildState([first, removed], initial.state, new Map(), "2026-12-04")
      .changed,
    [],
  );
  assert.throws(() =>
    validateState({
      version: 1,
      pages: { "//other.example/": { fingerprint: "a".repeat(64) } },
    }),
  );
});

test("only real internal anchors establish reachability, not cycles or canonicals", () => {
  const pages = new Map([
    [
      "/",
      parsePage(
        sample(
          '<a href="https://tilecast.org/guide/">Guide</a><a rel="nofollow" href="/isolated/">Hidden</a>',
        ),
        "/",
      ),
    ],
    [
      "/guide/",
      parsePage(
        sample(
          '<img src="/_astro/example.webp" alt="Screenshot"><img src="/decorative.svg" alt="">',
        ),
        "/guide/",
      ),
    ],
    [
      "/isolated/",
      parsePage(sample('<a href="/cycle/">Next</a>'), "/isolated/"),
    ],
    ["/cycle/", parsePage(sample('<a href="/isolated/">Back</a>'), "/cycle/")],
  ]);
  assert.deepEqual([...reachablePages(pages)], ["/", "/guide/"]);
  assert.deepEqual(pages.get("/guide/").images, [
    site + "/_astro/example.webp",
  ]);
  assert.equal(
    parsePage(
      sample("", '<meta name="robots" content="nofollow, noindex">'),
      "/guide/",
    ).indexable,
    false,
  );
  assert.equal(
    parsePage(
      sample("", '<meta http-equiv="Refresh" content="0; url=/guide/">'),
      "/old/",
    ).indexable,
    false,
  );
  assert.equal(parsePage(sample(""), "/404.html").indexable, false);
});

test("schema uses real ancestors, free software metadata and truthful retrospective dates", () => {
  const schema = breadcrumbSchema(
    "/reference/api/missing/endpoint/",
    "Run endpoint",
    new Map([
      ["/reference/", "Reference"],
      ["/reference/api/", "HTTP API"],
    ]),
  );
  assert.deepEqual(
    schema.itemListElement.map((i) => i.item),
    [
      site + "/",
      site + "/reference/",
      site + "/reference/api/",
      site + "/reference/api/missing/endpoint/",
    ],
  );
  assert.equal(
    productSchema("Open source", "v1.6.0")[2].softwareVersion,
    "1.6.0",
  );
  assert.equal(productSchema("Open source", "v1.6.0")[2].offers.price, 0);
  const article = articleSchema({
    title: "Historical",
    description: "Milestone",
    path: "/news/history/",
    imageUrl: site + "/image.png",
    publishedAt: new Date("2026-10-01"),
    historical: true,
  });
  assert.equal(article.datePublished, undefined);
  assert.ok(
    !structuredDataHead({ name: "</script>" }).content.includes("</script>"),
  );
  assert.equal(
    endpointDescriptions({
      paths: {
        "/api/v1/examples": {
          get: { operationId: "listExamples", summary: "List examples" },
        },
      },
    }).get("/reference/api/endpoints/operations/listexamples/"),
    "Tilecast HTTP API: List examples (GET /api/v1/examples).",
  );
});

// Google ignores an Organization logo smaller than 112x112 pixels.
test("the Organization logo is a public PNG of at least 112x112 pixels", () => {
  const organization = productSchema("Open source")[0];
  assert.equal(organization["@type"], "Organization");
  assert.ok(organization.logo.startsWith(`${site}/`));
  const png = readFileSync(
    new URL(
      `../public${organization.logo.slice(site.length)}`,
      import.meta.url,
    ),
  );
  assert.equal(png.subarray(12, 16).toString("latin1"), "IHDR");
  assert.ok(png.readUInt32BE(16) >= 112, "width");
  assert.ok(png.readUInt32BE(20) >= 112, "height");
});
