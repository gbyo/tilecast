// @ts-check
// Plugin documentation lives with each plugin, in plugins/<name>/docs/, and
// is declared in its tilecast.plugin.json. This module reads those manifests
// when the docs site builds so pages, sidebar entries, and edit links need no
// central list. Nothing is copied into apps/docs.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { glob } from "astro/loaders";
import { slug as githubSlug } from "github-slugger";
// docs-routes.mjs imports this module too. Both only call the other's
// functions after they load.
import { sourcePages } from "./scripts/docs-routes.mjs";

/** The public origin of the docs, as `site` in astro.config.mjs. */
export const docsOrigin = "https://tilecast.org";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const pluginsRoot = new URL("../../plugins/", import.meta.url);
const coreDocs = "apps/docs/src/content/docs/";

/**
 * @typedef {{ id: string, source: string, label?: string, pluginId: string,
 *   pluginName: string, group: string, badge?: string }} PluginDocPage
 */

/** @returns {PluginDocPage[]} every plugin page, by plugin name then manifest order */
export function pluginDocPages() {
  if (!existsSync(pluginsRoot)) return [];
  const pages = [];
  for (const dir of readdirSync(pluginsRoot).sort()) {
    const manifestUrl = new URL(`${dir}/tilecast.plugin.json`, pluginsRoot);
    if (!existsSync(manifestUrl)) continue;
    const manifest = JSON.parse(readFileSync(manifestUrl, "utf8"));
    for (const page of manifest.docs?.pages ?? []) {
      pages.push({
        id: page.slug,
        source: `plugins/${dir}/${page.source.slice(2)}`,
        label: page.label,
        pluginId: manifest.id,
        pluginName: manifest.name,
        group: page.sidebar?.group ?? "plugins",
        badge: page.sidebar?.badge,
      });
    }
  }
  return pages.sort((left, right) =>
    left.pluginName.localeCompare(right.pluginName),
  );
}

/**
 * Starlight sidebar items for one group. The sidebar in astro.config.mjs does
 * not use this today: plugin pages are linked from the plugin catalog page
 * instead. Use it to list a group by hand.
 * @param {string} group
 */
export function pluginSidebarItems(group) {
  return pluginDocPages()
    .filter((page) => page.group === group)
    .map((page) => ({
      slug: page.id,
      ...(page.label ? { label: page.label } : {}),
      ...(page.badge
        ? {
            badge: { text: page.badge, variant: /** @type {const} */ ("note") },
          }
        : {}),
    }));
}

/**
 * The docs collection loader: Starlight's own pages and every plugin page in
 * one glob, because a collection's loader owns all of its entries. Core pages
 * keep the IDs Starlight's docsLoader gives them; a plugin page takes the slug
 * its manifest declares.
 */
export function docsCollectionLoader() {
  const plugins = new Map(pluginDocPages().map((page) => [page.source, page]));
  return glob({
    base: repositoryRoot,
    pattern: [
      `${coreDocs}**/[^_]*.{markdown,mdown,mkdn,mkd,mdwn,md,mdx}`,
      ...[...plugins.keys()],
    ],
    generateId({ entry, data }) {
      const plugin = plugins.get(entry);
      if (plugin) return plugin.id;
      if (typeof data.slug === "string") return data.slug;
      return entry
        .slice(coreDocs.length)
        .replace(/\.[^.]+$/, "")
        .split("/")
        .map((segment) => githubSlug(segment))
        .join("/")
        .replace(/\/index$/, "");
    },
  });
}

/**
 * The page actions (Copy page, View as Markdown) serve a cleaned Markdown copy
 * of each page next to it. Their plugin copies only src/content/docs, so the
 * docs site publishes plugin pages' copies itself, cleaned the same way for
 * the constructs plugin pages use: frontmatter becomes the title heading, and
 * imports and Starlight components are reduced to plain Markdown.
 * @param {string} source
 */
export function pageMarkdown(source) {
  const outsideCode = (
    /** @type {string} */ text,
    /** @type {(value: string) => string} */ transform,
  ) =>
    text
      .split(/(```[\s\S]*?```)/g)
      .map((part, index) => (index % 2 === 1 ? part : transform(part)))
      .join("");
  let title = "";
  let body = source;
  const frontmatter = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/.exec(
    body,
  );
  if (frontmatter) {
    title =
      /title:\s*["']?([^"'\n]+)["']?/.exec(frontmatter[1] ?? "")?.[1]?.trim() ??
      "";
    body = frontmatter[2] ?? "";
  }
  body = outsideCode(body, (text) =>
    text
      .replace(/^import\s+.*?;\s*\r?\n?/gm, "")
      .replace(
        /<\s*\/?\s*(Steps|CardGrid|FileTree|Tabs|TabItem|Icon)\b[^>]*>\s*/g,
        "",
      )
      .replace(
        /<Aside\b([^>]*)>([\s\S]*?)<\/\s*Aside\s*>/g,
        (_, attributes, content) => {
          const heading =
            /title=["']([^"']+)["']/.exec(attributes)?.[1] ??
            { tip: "Tip", caution: "Caution", danger: "Danger" }[
              /type=["']([^"']+)["']/.exec(attributes)?.[1] ?? ""
            ] ??
            "Note";
          return `**${heading}:** ${String(content).trim()}`;
        },
      )
      .replace(
        /<Badge\s+(?=[^>]*text=["']([^"']+)["'])[^>]*\/?\s*>/g,
        (_, text) => text,
      )
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, ""),
  );
  body = outsideCode(body, withoutHtmlComments);
  body = body.replace(/\n{3,}/g, "\n\n").trim();
  return `${title ? `# ${title}\n\n` : ""}${body}\n`;
}

/**
 * A Markdown copy is served at `/a/b.md`, one folder above its HTML page at
 * `/a/b/`, so a relative link in it would resolve one folder too high. A
 * reader may also paste the copy into another site, where a site-root path
 * would point at that site. This resolves each relative and site-root link
 * target against the HTML page's URL and writes it as a full Tilecast URL.
 * A bare anchor, a URL with a scheme, and a protocol-relative URL stay as
 * written, and so does fenced code.
 * @param {string} markdown
 * @param {string} route route of the HTML page, such as `/operations/takeover/`
 */
export function absoluteLinks(markdown, route) {
  const resolve = (/** @type {string} */ value) => {
    if (value === "" || /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(value))
      return value;
    return new URL(value, `${docsOrigin}${route}`).href;
  };
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return line
        .replace(
          /(\]\(\s*<?)([^)\s>]+)/g,
          (_, before, value) => `${before}${resolve(value)}`,
        )
        .replace(
          /(\b(?:href|link)=["'])([^"']+)/g,
          (_, before, value) => `${before}${resolve(value)}`,
        );
    })
    .join("\n");
}

/**
 * The file name, below the build output, of the Markdown copy that the page
 * actions plugin writes for a core page: `a/b.mdx` and `a/b/index.mdx` both
 * become `a/b.md`.
 * @param {string} file path of the page below src/content/docs
 */
export function coreCopyPath(file) {
  const segments = file.replace(/\.[^./]+$/, "").split("/");
  if (segments.at(-1) === "index") segments.pop();
  return segments.length === 0 ? "index.md" : `${segments.join("/")}.md`;
}

/**
 * The core pages whose Markdown copies the page actions plugin publishes:
 * each copy's file name below the site root, such as `edge/hardware.md`, and
 * its HTML page's route.
 * @returns {{ copy: string, route: string }[]}
 */
export function coreCopies() {
  return sourcePages().flatMap((page) => {
    const copy = coreCopyOfFile(page.file);
    return copy === undefined ? [] : [{ copy, route: page.route }];
  });
}

/**
 * The copy's file name for a source file below the docs workspace, or
 * undefined for a page that is not a core page. sourcePages gives paths with
 * the platform's separator, so Windows paths are accepted too.
 * @param {string} file such as `src/content/docs/edge/hardware.mdx`
 */
export function coreCopyOfFile(file) {
  const core = "src/content/docs/";
  const path = file.replaceAll("\\", "/");
  return path.startsWith(core)
    ? coreCopyPath(path.slice(core.length))
    : undefined;
}

/**
 * Remove HTML comments, and any comment opener or closer left over, until
 * nothing changes. One pass is not enough: removing `<!---->` from
 * `<!<!---->--` leaves a new `<!--`.
 *
 * The result is only ever a Markdown copy of committed repository source,
 * served as `text/markdown` or written as a `.md` file; the HTML page is
 * rendered by Astro from the MDX itself. This is cleanup, not an HTML
 * sanitizer, but a stray opener would hide the rest of the copy in any
 * Markdown renderer, so it must not survive.
 * @param {string} text
 */
export function withoutHtmlComments(text) {
  const OPEN = "<!--";
  const CLOSE = "-->";
  let previous;
  do {
    previous = text;
    let out = "";
    let index = 0;
    for (;;) {
      const open = text.indexOf(OPEN, index);
      if (open < 0) {
        out += text.slice(index);
        break;
      }
      out += text.slice(index, open);
      const close = text.indexOf(CLOSE, open + OPEN.length);
      // An unterminated opener is dropped on its own; the text after it stays.
      index = close < 0 ? open + OPEN.length : close + CLOSE.length;
    }
    text = out.split(CLOSE).join("");
  } while (text !== previous);
  return text;
}

/**
 * The Markdown copy of a plugin page, published at `/<slug>.md`.
 * @param {PluginDocPage} page
 */
export function pluginPageCopy(page) {
  return absoluteLinks(
    pageMarkdown(
      readFileSync(
        new URL(page.source, new URL("../../", import.meta.url)),
        "utf8",
      ),
    ),
    `/${page.id}/`,
  );
}

/**
 * Hold back what a later middleware sends on `response`, then send it with
 * absoluteLinks applied if it is a successful Markdown copy. The status line
 * and headers wait too, so the length sent describes the rewritten body.
 * @param {import("node:http").ServerResponse} response
 * @param {string} route route of the HTML page
 */
function absoluteLinksInResponse(response, route) {
  /** @type {Buffer[]} */
  const chunks = [];
  /** @type {unknown[] | undefined} */
  let head;
  const writeHead = response.writeHead.bind(response);
  const end = response.end.bind(response);
  /** @param {unknown[]} args @returns {(() => void) | undefined} */
  const callbackIn = (args) =>
    /** @type {(() => void) | undefined} */ (
      args.find((value) => typeof value === "function")
    );
  /** @param {unknown} chunk @param {unknown} encoding */
  const collect = (chunk, encoding) => {
    if (typeof chunk === "string")
      chunks.push(
        Buffer.from(
          chunk,
          typeof encoding === "string"
            ? /** @type {BufferEncoding} */ (encoding)
            : "utf8",
        ),
      );
    else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
  };
  // Node's overloads reduce to (status, message?, headers?) for writeHead and
  // (chunk?, encoding?, callback?) for write and end.
  /** @type {any} */ (response).writeHead = (
    /** @type {unknown[]} */ ...args
  ) => {
    head = args;
    return response;
  };
  /** @type {any} */ (response).write = (/** @type {unknown[]} */ ...args) => {
    collect(args[0], args[1]);
    callbackIn(args)?.();
    return true;
  };
  /** @type {any} */ (response).end = (/** @type {unknown[]} */ ...args) => {
    collect(args[0], args[1]);
    let body = Buffer.concat(chunks);
    const status =
      typeof head?.[0] === "number" ? head[0] : response.statusCode;
    /** @type {Record<string, unknown>} */
    const headers = {};
    const given = head?.find(
      (value, index) => index > 0 && typeof value === "object" && value,
    );
    if (Array.isArray(given)) {
      // A flat [name, value, ...] list.
      for (let index = 0; index + 1 < given.length; index += 2)
        headers[String(given[index])] = given[index + 1];
    } else if (given) Object.assign(headers, given);
    if (status === 200) {
      body = Buffer.from(absoluteLinks(body.toString("utf8"), route));
      for (const name of Object.keys(headers))
        if (/^(content-length|etag)$/i.test(name)) delete headers[name];
      response.removeHeader("Content-Length");
      response.removeHeader("ETag");
      headers["Content-Length"] = body.length;
    }
    if (head) writeHead(status, /** @type {any} */ (headers));
    else
      for (const [name, value] of Object.entries(headers))
        response.setHeader(name, /** @type {any} */ (value));
    const done = callbackIn(args);
    return done ? end(body, done) : end(body);
  };
}

/**
 * An Astro integration that publishes `<slug>.md` for each plugin page, at
 * build time and from the development server. At build time it also makes
 * the links in the core pages' copies absolute (see absoluteLinks).
 * @returns {import("astro").AstroIntegration}
 */
export function pluginPageMarkdown() {
  return {
    name: "tilecast-plugin-page-markdown",
    hooks: {
      "astro:server:setup"({ server }) {
        server.middlewares.use((request, response, next) => {
          const path = decodeURIComponent(
            (request.url ?? "").split("?")[0] ?? "",
          );
          const page = pluginDocPages().find((candidate) =>
            path.endsWith(`/${candidate.id}.md`),
          );
          if (page) {
            response.setHeader("Content-Type", "text/markdown; charset=utf-8");
            response.end(pluginPageCopy(page));
            return;
          }
          // The page actions plugin serves the core pages' copies with their
          // links as written; make them absolute as the build does.
          // A copy keeps its folders, so match the whole path: a nested
          // guide can share its file name with a page at the root.
          const core = coreCopies().find(
            (candidate) => path === `/${candidate.copy}`,
          );
          if (core) absoluteLinksInResponse(response, core.route);
          next();
        });
      },
      "astro:build:done"({ dir }) {
        for (const page of pluginDocPages()) {
          const target = new URL(`${page.id}.md`, dir);
          mkdirSync(new URL(".", target), { recursive: true });
          writeFileSync(target, pluginPageCopy(page));
        }
        // The page actions plugin writes the core pages' copies before this
        // hook runs, with their links as written.
        for (const { copy, route } of coreCopies()) {
          const target = new URL(copy, dir);
          if (!existsSync(target)) continue;
          writeFileSync(
            target,
            absoluteLinks(readFileSync(target, "utf8"), route),
          );
        }
      },
    },
  };
}
