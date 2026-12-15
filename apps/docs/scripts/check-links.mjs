// Checks every internal link and asset reference in the built site.
//
// Content pages use relative links so they survive a change of base path or
// language. A mistake in one of those links only shows up as a 404 on the
// deployed site, so this script resolves each one against `dist/` after the
// build and fails when a target page, file, or heading anchor is missing.
//
// It also checks the Markdown copy of each page (`<page>.md`). A reader may
// paste a copy into another site, so its links must be full Tilecast URLs,
// and each one must reach a page in `dist/`.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const base = "/";
const site = "https://tilecast.org";
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const retiredRepository = /github\.com\/Gibsonmb71\//i;

function filesEndingIn(directory, extension) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return filesEndingIn(path, extension);
    return name.endsWith(extension) ? [path] : [];
  });
}

function pageUrl(file) {
  const path = relative(dist, file).split("\\").join("/");
  if (path === "404.html") return new URL(base, site);
  return new URL(base + path.replace(/(^|\/)index\.html$/, "$1"), site);
}

function targetFile(url) {
  const path = decodeURIComponent(url.pathname.slice(base.length));
  const file = join(dist, path);
  if (path === "" || path.endsWith("/")) return join(file, "index.html");
  return file;
}

const ids = new Map();
function anchorsIn(file) {
  if (!ids.has(file)) {
    const html = readFileSync(file, "utf8");
    ids.set(
      file,
      new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])),
    );
  }
  return ids.get(file);
}

const problems = [];
const pages = filesEndingIn(dist, ".html");

/** Record a problem if a Tilecast URL has no page, file, or heading. */
function checkTarget(url, where) {
  let target = targetFile(url);
  if (existsSync(target) && statSync(target).isDirectory())
    target = join(target, "index.html");
  if (!existsSync(target)) {
    problems.push(`${where} has no target in dist/`);
    return;
  }
  const anchor = decodeURIComponent(url.hash.slice(1));
  if (anchor && anchor !== "_top" && target.endsWith(".html")) {
    if (!anchorsIn(target).has(anchor)) {
      problems.push(`${where} has no #${anchor} heading`);
    }
  }
}

for (const file of pages) {
  const html = readFileSync(file, "utf8");
  const from = pageUrl(file);
  for (const [, attribute, value] of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const where = `${relative(dist, file)}: ${attribute}="${value}"`;
    if (retiredRepository.test(value)) {
      problems.push(`${where} points to the retired repository`);
      continue;
    }
    if (value === "") continue;

    let url;
    try {
      url = new URL(value.replaceAll("&amp;", "&"), from);
    } catch {
      problems.push(`${where} is not a valid URL`);
      continue;
    }
    if (url.origin !== site) continue;
    // GitHub Pages serves this special document as /404.html, not /404/.
    if (
      relative(dist, file) === "404.html" &&
      (url.pathname === "/404/" || url.pathname === "/404")
    )
      continue;
    if (!url.pathname.startsWith(base)) {
      problems.push(`${where} is outside the ${base} base path`);
      continue;
    }

    checkTarget(url, where);
  }
}

const copies = filesEndingIn(dist, ".md");
for (const file of copies) {
  let fenced = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    for (const [, value] of line.matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
      const where = `${relative(dist, file)}: (${value})`;
      if (value.startsWith("#")) continue;
      if (!/^[a-z][a-z0-9+.-]*:|^\/\//i.test(value)) {
        problems.push(`${where} is not a full URL`);
        continue;
      }
      let url;
      try {
        url = new URL(value);
      } catch {
        problems.push(`${where} is not a valid URL`);
        continue;
      }
      if (url.origin === site) checkTarget(url, where);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`\nLink check failed: ${problems.length} broken references.`);
  process.exit(1);
}

console.log(
  `Link check passed for ${pages.length} pages and ${copies.length} Markdown copies.`,
);
