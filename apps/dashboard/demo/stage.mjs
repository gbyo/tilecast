import {
  readFile,
  writeFile,
  copyFile,
  mkdir,
  readdir,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const root = ".cache/pages/demo/";
const show = "../server/internal/demo/showcase/";
const seed = JSON.parse(await readFile("demo/seed.json", "utf8"));
await mkdir(root + "samples", { recursive: true });
for (const { originalFilename: name, sha256 } of seed.assets) {
  assert(/^[a-z0-9-]+\.jpg$/.test(name));
  assert.equal(
    createHash("sha256")
      .update(await readFile(show + name))
      .digest("hex"),
    sha256,
  );
  await copyFile(show + name, root + "samples/" + sha256 + ".jpg");
}
for (const family of ["Fraunces", "Oswald"]) {
  for (const suffix of ["-Variable.ttf", "-OFL.txt"])
    await copyFile(
      show + "source/fonts/" + family + suffix,
      root + "samples/" + family + suffix,
    );
}
await copyFile(show + "source/CREDITS.md", root + "samples/credits.txt");
const script = root + "mockServiceWorker.js";
const worker = await readFile(script, "utf8");
const version = createRequire(import.meta.url)("msw/package.json").version;
assert.equal(version, "3.0.10");
assert(worker.includes("PACKAGE_VERSION = '" + version + "'"));
// Even MSW's no-client fallback may only ask Pages for this build's static files.
const files = ["/demo/", "/demo/index.html"];
for (const dir of ["assets", "samples"])
  for (const name of await readdir(root + dir))
    files.push("/demo/" + dir + "/" + name);
await writeFile(
  script,
  `const staticPaths = new Set(${JSON.stringify(files)})
self.addEventListener("message", event => {
  if(event.data?.type === "DEMO_BUILD") event.ports[0].postMessage(staticPaths.has(event.data.path) && PACKAGE_VERSION === "${version}")
})
const isStaticRequest = request => {
  const url = new URL(request.url)
  return request.method === "GET" && url.origin === self.location.origin && !url.search && staticPaths.has(url.pathname)
}
// MSW 3.0.10 bypasses some clientless document navigations before calling fetch.
// Answer them here with a synthetic page. Firefox treats a navigation that a
// worker answers with Response.error() as a worker fault and fetches it from
// the network instead, so a network error would reach Pages.
self.addEventListener("fetch", event => {
  if (event.request.mode === "navigate" && !isStaticRequest(event.request)) {
    event.stopImmediatePropagation()
    event.respondWith(new Response("Not part of the Tilecast demo.", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'",
        "X-Tilecast-Demo": "blocked-navigation",
      },
    }))
  }
})
// The one outside address: the fonts that Layout templates use.
const isTemplateFont = request => request.method === "GET" && request.url.startsWith("https://cdn.jsdelivr.net/fontsource/fonts/") && !request.url.includes("?")
const staticFetch = self.fetch.bind(self)
self.fetch = (input, init) => {
  const request = new Request(input, init)
  if (!isStaticRequest(request) && !isTemplateFont(request)) return Promise.resolve(Response.error())
  return staticFetch(request, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" })
}
` +
    worker +
    `
// MSW stops mocking once a page starts to unload, but that page can still send
// requests. MSW leaves those unanswered, which would send them to Pages. This
// listener runs after MSW's and refuses whatever nothing else answered. It
// answers with a status because WebKit reports Response.error() as a page error.
self.addEventListener("fetch", event => {
  if (isStaticRequest(event.request)) return
  try {
    event.respondWith(new Response(null, { status: 503 }))
  } catch {
    // An earlier listener already answered.
  }
})
`,
);
