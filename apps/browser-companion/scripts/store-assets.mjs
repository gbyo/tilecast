// Generates the Companion's icons and its Chrome Web Store artwork from the
// Tilecast mark and wordmark in apps/player-android/branding/source. Nothing
// here redraws the logo: the source SVGs are embedded and only positioned.
//
// Outputs:
//   icons/icon-{16,32,48,128}.png        manifest and toolbar icons
//   store/promo-tile-440x280.png         small promo tile
//   store/screenshot-1280x800.png        the real popup, before and after
//                                        connecting, rendered from dist/
//
// Usage (build first, because the screenshot loads dist/popup.html):
//   npm run build --workspace @tilecast/browser-companion
//   npm run store:assets --workspace @tilecast/browser-companion
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..", "..");
const branding = join(repo, "apps", "player-android", "branding", "source");
const BACKGROUND = "#0E141B";
const INK = "#FFFFFF";

/** The source SVG as a nested <svg> element placed in the given box. */
function embed(file, x, y, width, height) {
  const source = readFileSync(join(branding, file), "utf8")
    .replace(/<\?xml[^>]*>/, "")
    .replace(/<!DOCTYPE[^>]*>/, "")
    .trim();
  return source.replace(
    /<svg\b[^>]*?\bviewBox="([^"]+)"[^>]*>/,
    (_match, viewBox) =>
      `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${viewBox}" fill="${INK}" preserveAspectRatio="xMidYMid meet">`,
  );
}

/**
 * Chrome shows 16 to 48 px icons in the toolbar and extension pages, so the
 * tile fills the canvas. The 128 px icon follows the Web Store guidance: 96 px
 * of artwork inside 16 px of transparent padding.
 */
function iconSvg(size) {
  const inset = size === 128 ? 16 : 0;
  const tile = size - inset * 2;
  const radius = Math.round(tile * 0.22);
  const mark = tile * 0.64;
  const offset = inset + (tile - mark) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect x="${inset}" y="${inset}" width="${tile}" height="${tile}" rx="${radius}" fill="${BACKGROUND}"/>
  ${embed("tilecast-mark.svg", offset, offset, mark, mark)}
</svg>`;
}

function promoTileSvg() {
  const width = 440;
  const height = 280;
  const wordmark = 280;
  const wordmarkHeight = (wordmark * 258) / 1159;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="${BACKGROUND}"/>
  ${embed("tilecast-wordmark.svg", (width - wordmark) / 2, (height - wordmarkHeight) / 2, wordmark, wordmarkHeight)}
</svg>`;
}

const ORIGIN = "https://signage.example.org";
const POPUP_HOST = "https://companion.invalid";

/** Stubs the chrome.* calls popup.js makes, for one fixed popup state. */
function chromeStub({ connected }) {
  return `
    window.chrome = {
      tabs: { query: async () => [{ id: 1, url: ${JSON.stringify(`${ORIGIN}/player/`)} }] },
      storage: { local: { get: async () => ({ grantedOrigins: ${connected ? JSON.stringify([ORIGIN]) : "[]"} }) } },
      runtime: { sendMessage: async () => ({ connected: true, stage: "capturing" }) },
    };`;
}

async function popupShot(browser, state) {
  const page = await browser.newPage({
    viewport: { width: 340, height: 400 },
    deviceScaleFactor: 2,
  });
  await page.route(`${POPUP_HOST}/**`, (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    const type =
      {
        ".js": "text/javascript",
        ".css": "text/css",
        ".png": "image/png",
      }[extname(file)] ?? "text/html";
    return route.fulfill({
      contentType: type,
      body: readFileSync(join(root, "dist", file)),
    });
  });
  await page.addInitScript(chromeStub(state));
  await page.goto(`${POPUP_HOST}/popup.html`);
  await page.waitForFunction(
    (step) =>
      document.getElementById(step)?.getAttribute("data-state") ===
      (step === "step-capture" ? "done" : "current"),
    state.connected ? "step-capture" : "step-connect",
  );
  const height = await page.evaluate(() => document.body.scrollHeight);
  const png = await page.screenshot({
    clip: { x: 0, y: 0, width: 340, height },
  });
  await page.close();
  return png;
}

function screenshotHtml(before, after) {
  const font = join(
    repo,
    "node_modules",
    "@fontsource-variable",
    "geist",
    "files",
    "geist-latin-wght-normal.woff2",
  );
  const fontData = readFileSync(font).toString("base64");
  const image = (png) => `data:image/png;base64,${png.toString("base64")}`;
  return `<!doctype html>
<html><head><style>
  @font-face { font-family: Geist; src: url(data:font/woff2;base64,${fontData}) format("woff2"); font-weight: 100 900; }
  html, body { margin: 0; width: 1280px; height: 800px; background: ${BACKGROUND}; color: #fff; font-family: Geist, sans-serif; }
  main { box-sizing: border-box; height: 100%; padding: 64px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
  h1 { font-size: 44px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 12px; }
  p.lead { font-size: 22px; color: #b7c0cc; margin: 0 0 56px; }
  .steps { display: flex; gap: 80px; align-items: flex-start; text-align: left; }
  figure { margin: 0; }
  figcaption { font-size: 20px; font-weight: 500; margin-bottom: 16px; }
  figcaption span { color: #7f8b99; margin-right: 8px; }
  img { width: 400px; display: block; border-radius: 10px; box-shadow: 0 12px 40px rgba(0,0,0,.45); }
</style></head><body><main>
  <h1>Tilecast Browser Companion</h1>
  <p class="lead">Previews, snapshots, and Watch Live for Tilecast Browser Player.</p>
  <div class="steps">
    <figure><figcaption><span>1</span>Connect one Tilecast address</figcaption><img src="${image(before)}" alt=""></figure>
    <figure><figcaption><span>2</span>Capture starts and stays on</figcaption><img src="${image(after)}" alt=""></figure>
  </div>
</main></body></html>`;
}

mkdirSync(join(root, "icons"), { recursive: true });
mkdirSync(join(root, "store"), { recursive: true });
for (const size of [16, 32, 48, 128]) {
  await sharp(Buffer.from(iconSvg(size)))
    .png()
    .toFile(join(root, "icons", `icon-${size}.png`));
}
// The store takes promo tiles and screenshots only as 24-bit PNG.
await sharp(Buffer.from(promoTileSvg()))
  .flatten({ background: BACKGROUND })
  .removeAlpha()
  .png()
  .toFile(join(root, "store", "promo-tile-440x280.png"));

const browser = await chromium.launch();
try {
  const before = await popupShot(browser, { connected: false });
  const after = await popupShot(browser, { connected: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await page.setContent(screenshotHtml(before, after));
  await page.evaluate(() => document.fonts.ready);
  writeFileSync(
    join(root, "store", "screenshot-1280x800.png"),
    await sharp(await page.screenshot())
      .removeAlpha()
      .png()
      .toBuffer(),
  );
} finally {
  await browser.close();
}
console.log("store assets written");
