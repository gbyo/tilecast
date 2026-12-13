// Test-only reference engine. No native Player application or Electron is
// needed. Route the published Runtime and fixture CAS through a synthetic
// HTTPS origin because ordinary Chromium cannot register native schemes.
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { mediaResponse } from "./chromium-media.mjs";

const origin = "https://runtime.tilecast.invalid";
const [fixtureFile, runtimeDir, hostScript, mediaDir, outDir] =
  process.argv.slice(2);
const fixture = JSON.parse(await fs.readFile(fixtureFile, "utf8"));
const manifest = JSON.parse(
  await fs.readFile(path.join(runtimeDir, "runtime-manifest.json"), "utf8"),
);
const media = JSON.parse(
  await fs.readFile(path.join(mediaDir, "media.json"), "utf8"),
);
const runtimeFiles = new Map();
const manifestPath =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/;
for (const entry of manifest.files) {
  if (!manifestPath.test(entry.path) || entry.path.includes("..")) {
    throw new Error("Invalid runtime manifest path: " + entry.path);
  }
  const body = await fs.readFile(path.join(runtimeDir, entry.path));
  if (body.length !== entry.bytes)
    throw new Error("Runtime file size mismatch");
  runtimeFiles.set("/" + entry.path, body);
}
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json",
};
const mediaFiles = new Map();
for (const [name, entry] of Object.entries(media.media)) {
  const hex = /^tcmedia:\/\/sha256\/([0-9a-f]{64})$/.exec(entry.uri)?.[1];
  if (!hex || fixture.media[name] !== entry.uri) {
    throw new Error("Unexpected fixture media binding: " + name);
  }
  const url = "/__fixture_media/" + hex;
  const body = await fs.readFile(
    path.join(mediaDir, "cas", "sha256", hex.slice(0, 2), hex),
  );
  if (body.length !== entry.bytes) {
    throw new Error("Fixture media size mismatch");
  }
  mediaFiles.set(url, { body, type: entry.mimeType });
  fixture.media[name] = url;
}

// Only the fixture document's media transport differs. Keep all other
// directives, including inline style/script restrictions, intact. Never
// modify the built artifact or bypass CSP in the browser.
const index = runtimeFiles.get("/index.html").toString("utf8");
if (!index.includes("media-src tcmedia: tcweb: tcpresent:;")) {
  throw new Error(
    "Runtime media policy changed; review Chromium fixture origin",
  );
}
runtimeFiles.set(
  "/index.html",
  Buffer.from(
    index.replace(
      "media-src tcmedia: tcweb: tcpresent:;",
      "media-src 'self' tcmedia: tcweb: tcpresent:;",
    ),
  ),
);

const browser = await chromium.launch({
  channel: "chromium",
  args: [
    "--autoplay-policy=no-user-gesture-required",
    "--force-color-profile=srgb",
  ],
});
let timer;
try {
  const context = await browser.newContext({
    viewport: fixture.viewport,
    deviceScaleFactor: 1,
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "light",
    serviceWorkers: "block",
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.search || url.hash) return route.abort();
    const object = mediaFiles.get(url.pathname);
    if (object) {
      const range = route.request().headers().range;
      return route.fulfill(mediaResponse(object, range));
    }
    const body = runtimeFiles.get(url.pathname);
    if (!body) return route.fulfill({ status: 404 });
    return route.fulfill({
      status: 200,
      contentType:
        types[path.extname(url.pathname)] ?? "application/octet-stream",
      headers: { "x-content-type-options": "nosniff" },
      body,
    });
  });
  const page = await context.newPage();
  let resolveResult;
  const result = new Promise((resolve) => {
    resolveResult = resolve;
  });
  await page.exposeBinding("__tcFixtureSnapshot", async ({ frame }, name) => {
    if (
      frame !== page.mainFrame() ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(String(name))
    ) {
      throw new Error("Invalid fixture checkpoint");
    }
    await page.screenshot({
      path: path.join(outDir, name + ".png"),
      scale: "css",
    });
  });
  await page.exposeBinding("__tcFixtureFinish", ({ frame }, value) => {
    if (frame !== page.mainFrame()) {
      throw new Error("Invalid fixture result frame");
    }
    resolveResult(value);
  });
  page.on("console", (message) => console.log("[page] " + message.text()));
  page.on("pageerror", (error) => {
    resolveResult({
      fixture: fixture.name,
      checkpoints: [],
      failure: String(error),
    });
  });
  page.on("crash", () => {
    resolveResult({
      fixture: fixture.name,
      checkpoints: [],
      failure: "renderer process gone",
    });
  });
  const host = await fs.readFile(hostScript, "utf8");
  await page.addInitScript({
    content:
      "if (window === window.top) {\n" +
      "window.__tilecastConformanceRunner = Object.freeze({ fixture: " +
      JSON.stringify(fixture) +
      ", snapshot: (name) => window.__tcFixtureSnapshot(name), finish: (result) => window.__tcFixtureFinish(result) });\n" +
      host +
      "\n}",
  });
  timer = setTimeout(() => {
    resolveResult({
      fixture: fixture.name,
      checkpoints: [],
      failure: "timed out",
    });
  }, 180_000);
  await page.goto(origin + "/index.html");
  const value = await result;
  await fs.writeFile(
    path.join(outDir, "result.json"),
    JSON.stringify(value, null, 2),
  );
  if (value.failure) process.exitCode = 1;
} finally {
  clearTimeout(timer);
  await browser.close();
}
