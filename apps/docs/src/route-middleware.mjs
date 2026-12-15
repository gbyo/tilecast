import { spawnSync } from "node:child_process";
import { getCollection } from "astro:content";
import downloads from "./downloads.json";
import { parse } from "yaml";
import openapi from "../../../docs/openapi.yaml?raw";
import {
  breadcrumbSchema,
  productSchema,
  structuredDataHead,
  endpointDescriptions,
  setMeta,
  site,
} from "./seo.mjs";
import { defineRouteMiddleware } from "@astrojs/starlight/route-data";
import { isProductPath } from "./site-routes.mjs";

/**
 * The newest commit date of a file relative to the docs site root, which is
 * the working directory of `astro build` and `astro dev`. Undefined outside a
 * git checkout.
 */
function newestCommitDate(filePath) {
  const result = spawnSync(
    "git",
    ["log", "--format=%ct", "--max-count=1", "--", filePath],
    { cwd: process.cwd(), encoding: "utf-8" },
  );
  const seconds = Number.parseInt(result.stdout?.trim() ?? "", 10);
  return Number.isFinite(seconds) ? new Date(seconds * 1000) : undefined;
}

// Starlight also runs this middleware for custom news, changelog, and
// directory pages.
const routeLabels = async () =>
  new Map([
    ...(await getCollection("docs", ({ data }) => !data.draft)).map(
      ({ id, data }) => [`/${id}/`, data.title],
    ),
    ["/reference/api/endpoints/", "API endpoints"],
    ["/news/", "News"],
    ["/changelog/", "Changelog"],
    ["/plugins/", "Plugins"],
    ["/widgets/", "Widgets"],
  ]);
let labels;
const descriptions = endpointDescriptions(parse(openapi));

// Apply docs-wide route metadata that is easier to keep centralized than to
// repeat in page frontmatter. Generated OpenAPI reference pages have no source
// Markdown file, so their page actions are hidden below.
export const onRequest = defineRouteMiddleware(async (context) => {
  const { starlightRoute } = context.locals;
  if (!starlightRoute || !starlightRoute.entry?.data) return;

  const pathname = context.url.pathname;
  const { title, description } = starlightRoute.entry.data;
  if (
    starlightRoute.entry.id === "404" ||
    pathname === "/404.html" ||
    pathname === "/404/"
  ) {
    starlightRoute.head.push({
      tag: "meta",
      attrs: { name: "robots", content: "noindex" },
    });
  } else if (pathname === "/") {
    starlightRoute.head.push(
      structuredDataHead(...productSchema(description, downloads.stable?.tag)),
    );
  } else {
    labels ??= routeLabels();
    starlightRoute.head.push(
      structuredDataHead(breadcrumbSchema(pathname, title, await labels)),
    );
  }

  const head = starlightRoute.head;
  const endpoint = descriptions.get(pathname);
  if (endpoint) {
    setMeta(head, "description", endpoint);
    setMeta(head, "og:description", endpoint, "property");
  } else if (pathname === "/reference/api/endpoints/") {
    const summary =
      "Tilecast HTTP API endpoint reference, with request methods, authentication, parameters and response schemas.";
    setMeta(head, "description", summary);
    setMeta(head, "og:description", summary, "property");
  }
  setMeta(head, "og:site_name", "Tilecast", "property");
  if (
    isProductPath(pathname) &&
    !pathname.startsWith("/news/") &&
    !pathname.startsWith("/changelog/")
  ) {
    setMeta(head, "og:type", "website", "property");
  }
  if (!head.some((item) => item.attrs?.property === "og:image")) {
    setMeta(head, "og:image", `${site}/social-card.png`, "property");
    setMeta(
      head,
      "og:image:alt",
      "Tilecast logo and Studio overview",
      "property",
    );
  }
  const image = head.find((item) => item.attrs?.property === "og:image")?.attrs
    ?.content;
  if (image) setMeta(head, "twitter:image", image);

  // A plugin-owned page's source is in plugins/<name>/docs/, outside this
  // app. The page actions derive their Markdown copy's address from the
  // entry path, so give them the path the page would have here, and
  // plugin-docs.mjs publishes the copy. The edit link was already taken
  // from the real file.
  if (starlightRoute.entry.filePath?.startsWith("../../plugins/")) {
    // Starlight reads last-updated dates for src/content/docs only.
    starlightRoute.lastUpdated ??= newestCommitDate(
      starlightRoute.entry.filePath,
    );
    starlightRoute.entry.filePath = `src/content/docs/${starlightRoute.id}.mdx`;
  }

  if (
    isProductPath(context.url.pathname) ||
    context.url.pathname.includes("/reference/api/endpoints")
  ) {
    starlightRoute.entry.data.pageContextActions = false;
  }
});
