import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "parse5";
import { site } from "../src/seo.mjs";

const walk = (path) =>
  readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walk(join(path, entry.name))
      : [join(path, entry.name)],
  );
const nodes = function* (node) {
  yield node;
  for (const child of node.childNodes ?? []) yield* nodes(child);
};
const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
const text = (node) =>
  [...nodes(node)]
    .filter((n) => n.nodeName === "#text")
    .map((n) => n.value)
    .join("");
const normalize = (value) => value.replace(/\s+/g, " ").trim();

export function localUrl(value, route) {
  if (!value) return undefined;
  try {
    const url = new URL(value, site + route);
    if (url.origin === site && !url.username && !url.password) return url;
  } catch {
    /* Not a URL. */
  }
}

function pageLinks(root, route) {
  if (!root) return [];
  const targets = new Set();
  for (const node of nodes(root)) {
    if (
      node.tagName !== "a" ||
      attr(node, "rel")?.split(/\s+/).includes("nofollow")
    )
      continue;
    const url = localUrl(attr(node, "href"), route);
    if (!url) continue;
    let target = url.pathname.replace(/\/index\.html$/, "/");
    if (!target.endsWith("/") && !/\.[^/]+$/.test(target)) target += "/";
    if (target !== route) targets.add(target);
  }
  return [...targets];
}

// Hash content, metadata, and meaningful media/link changes, not CSS, scripts,
// generated IDs, navigation chrome, or relative last-updated labels.
function semanticContent(root, route, assetDigest) {
  const result = [];
  const visit = (node, preformatted = false) => {
    if (
      [
        "script",
        "style",
        "nav",
        "footer",
        "svg",
        "button",
        "template",
      ].includes(node.tagName)
    )
      return;
    if (node.nodeName === "#text") {
      const value = preformatted ? node.value : normalize(node.value);
      if (value) result.push(value);
    }
    if (node.tagName === "a") {
      const href = attr(node, "href");
      if (href) result.push(["link", localUrl(href, route)?.href ?? href]);
    }
    if (node.tagName === "img" && attr(node, "alt")?.trim()) {
      result.push([
        "image",
        imageReference(attr(node, "src"), route, assetDigest),
        attr(node, "alt"),
        responsiveImages(attr(node, "srcset"), route, assetDigest),
      ]);
    }
    if (node.tagName === "picture") {
      for (const source of node.childNodes ?? []) {
        if (source.tagName === "source") {
          result.push([
            "picture-source",
            attr(source, "media"),
            responsiveImages(attr(source, "srcset"), route, assetDigest),
          ]);
        }
      }
    }
    for (const child of node.childNodes ?? [])
      visit(child, preformatted || node.tagName === "pre");
  };
  if (root) visit(root);
  return result;
}

// Include responsive URLs as well as any stable-URL local asset bytes.
function imageReference(value, route, assetDigest) {
  const url = localUrl(value, route);
  return [url?.href ?? value, url ? assetDigest(url.href) : undefined];
}

function responsiveImages(srcset, route, assetDigest) {
  if (!srcset) return undefined;
  // Astro emits comma-separated URL/descriptor candidates. Keep the complete
  // attribute in the fingerprint even for unusual or external source URLs.
  return [
    srcset,
    srcset
      .split(",")
      .map((candidate) =>
        imageReference(candidate.trim().split(/\s+/)[0], route, assetDigest),
      ),
  ];
}

export function parsePage(html, route, assetDigest = () => undefined) {
  const document = parse(html);
  const all = [...nodes(document)];
  const head = all.find((n) => n.tagName === "head");
  const headNodes = head ? [...nodes(head)] : [];
  const meta = (key) =>
    attr(
      headNodes.find(
        (n) =>
          n.tagName === "meta" &&
          (attr(n, "name") === key || attr(n, "property") === key),
      ) ?? {},
      "content",
    );
  const canonicals = headNodes
    .filter((n) => n.tagName === "link" && attr(n, "rel") === "canonical")
    .map((n) => attr(n, "href"));
  const redirect = headNodes.some(
    (n) =>
      n.tagName === "meta" &&
      attr(n, "http-equiv")?.toLowerCase() === "refresh",
  );
  const noindex = headNodes.some(
    (n) =>
      n.tagName === "meta" &&
      ["robots", "googlebot", "bingbot"].includes(
        attr(n, "name")?.toLowerCase(),
      ) &&
      /(?:^|[\s,])(?:noindex|none)(?:$|[\s,])/i.test(attr(n, "content") ?? ""),
  );
  const titleNode = headNodes.find((n) => n.tagName === "title");
  const title = titleNode ? text(titleNode) : "";
  const description = meta("description") ?? "";
  const data = headNodes
    .filter(
      (n) =>
        n.tagName === "script" && attr(n, "type") === "application/ld+json",
    )
    .flatMap((n) => {
      const value = JSON.parse(text(n));
      return value["@graph"] ?? [value];
    });
  const main = all.find((n) => n.tagName === "main");
  const mainNodes = main ? [...nodes(main)] : [];
  const images = [
    ...new Set(
      mainNodes
        .filter((n) => n.tagName === "img" && attr(n, "alt")?.trim())
        .map((n) => localUrl(attr(n, "src"), route)?.href)
        .filter(Boolean),
    ),
  ];
  const indexable =
    !redirect && !noindex && !["/404/", "/404.html"].includes(route);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        title,
        description,
        data,
        semanticContent(main, route, assetDigest),
        imageReference(meta("og:image"), route, assetDigest),
        imageReference(meta("twitter:image"), route, assetDigest),
      ]),
    )
    .digest("hex");
  return {
    route,
    title,
    description,
    canonicals,
    redirect,
    noindex,
    indexable,
    data,
    images,
    fingerprint,
    links: pageLinks(document, route),
    contentLinks: pageLinks(main, route),
    meta,
  };
}

export function readPages(dist) {
  const digests = new Map();
  const assetDigest = (value) => {
    if (!digests.has(value)) {
      const url = localUrl(value, "/");
      const digest =
        url && imageExists(dist, value)
          ? createHash("sha256")
              .update(
                readFileSync(join(dist, decodeURIComponent(url.pathname))),
              )
              .digest("hex")
          : undefined;
      digests.set(value, digest);
    }
    return digests.get(value);
  };
  return new Map(
    walk(dist)
      .filter(
        (file) =>
          file.endsWith(".html") && !relative(dist, file).startsWith("demo/"),
      )
      .map((file) => {
        const route = `/${relative(dist, file)
          .split("\\")
          .join("/")
          .replace(/(^|\/)index\.html$/, "$1")}`;
        return [
          route,
          parsePage(readFileSync(file, "utf8"), route, assetDigest),
        ];
      }),
  );
}

export function imageExists(dist, value) {
  const url = localUrl(value, "/");
  if (
    !url ||
    url.search ||
    url.hash ||
    !/\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(url.pathname)
  )
    return false;
  const file = join(dist, decodeURIComponent(url.pathname));
  return existsSync(file) && statSync(file).isFile();
}

export function reachablePages(pages) {
  const reached = new Set();
  const queue = ["/"];
  for (let i = 0; i < queue.length; i++) {
    const route = queue[i];
    if (reached.has(route) || !pages.has(route)) continue;
    reached.add(route);
    for (const target of pages.get(route).links)
      if (!reached.has(target) && pages.has(target)) queue.push(target);
  }
  return reached;
}
