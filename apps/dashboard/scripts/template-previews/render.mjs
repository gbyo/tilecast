/**
 * Draws the pictures of the built-in Layout templates, with their real fonts
 * from the Google Fonts catalog that the Server uses. Run it after you change a
 * design: `npm run templates:previews --workspace @tilecast/dashboard`, with
 * the IDs of the changed templates to draw only those.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const app = fileURLToPath(new URL("../../", import.meta.url));
const out = fileURLToPath(
  new URL("../../src/layout-templates/previews/", import.meta.url),
);
const only = new Set(process.argv.slice(2));
const LONG_SIDE = 1200;

const server = await createServer({
  root: app,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0, hmr: false },
});
await server.listen();
const { port } = server.httpServer.address();
const browser = await chromium.launch();
let warnings = 0;
try {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1920 },
  });
  page.on("pageerror", (error) => console.error(error.message));
  await page.goto(
    `http://127.0.0.1:${port}/scripts/template-previews/index.html`,
  );
  await page.waitForFunction(() => window.templates, undefined, {
    timeout: 20_000,
  });
  await mkdir(out, { recursive: true });
  for (const [id, orientation] of await page.evaluate(() => window.templates)) {
    if (only.size && !only.has(id)) continue;
    const problems = await page.evaluate(
      ([template, side]) => window.show(template, side),
      [id, orientation],
    );
    for (const problem of problems) {
      warnings += 1;
      console.warn(`${id} (${orientation}): ${problem}`);
    }
    const [width, height] =
      orientation === "portrait" ? [1080, 1920] : [1920, 1080];
    const png = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
    const webp = await page.evaluate(
      async ([data, w, h, side]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const scale = side / Math.max(w, h);
        const canvas = new OffscreenCanvas(w * scale, h * scale);
        const context = canvas.getContext("2d");
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await canvas.convertToBlob({
          type: "image/webp",
          quality: 0.82,
        });
        return btoa(
          Array.from(new Uint8Array(await blob.arrayBuffer()), (byte) =>
            String.fromCharCode(byte),
          ).join(""),
        );
      },
      [png.toString("base64"), width, height, LONG_SIDE],
    );
    await writeFile(
      `${out}${id}-${orientation}.webp`,
      Buffer.from(webp, "base64"),
    );
  }
} finally {
  await browser.close();
  await server.close();
}
if (warnings) process.exitCode = 1;
