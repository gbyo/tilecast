// Renders every showcase design in slides.html to a JPEG in the parent
// directory, which the demo seed embeds. Run from the repository root:
//
//   node apps/server/internal/demo/showcase/source/render.mjs [id ...]
//
// The output is committed. Rendering needs only Playwright's Chromium and the
// fonts and photographs in this directory; nothing is fetched from a network.
import { chromium } from "@playwright/test";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const output = join(here, "..");
const only = new Set(process.argv.slice(2));
// Signage is viewed from across a room on a television; this quality keeps
// edges clean while each image stays well under the media upload limits.
const quality = 82;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 2100, height: 2100 },
    deviceScaleFactor: 1,
  });
  await page.goto(pathToFileURL(join(here, "slides.html")).href);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() =>
    [...document.images].every(
      (image) => image.complete && image.naturalWidth > 0,
    ),
  );
  const ids = await page
    .locator("section.slide")
    .evaluateAll((nodes) => nodes.map((node) => node.id));
  for (const id of ids) {
    if (only.size && !only.has(id)) continue;
    const file = join(output, `${id}.jpg`);
    await page.locator(`#${id}`).screenshot({
      path: file,
      type: "jpeg",
      quality,
      animations: "disabled",
      scale: "css",
    });
    console.log(`${id}.jpg ${Math.round((await stat(file)).size / 1024)} KB`);
  }
} finally {
  await browser.close();
}
