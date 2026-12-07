import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import {
  GALLERY_FIXTURE,
  GALLERY_IMAGE_MAX_BYTES,
  GALLERY_IMAGES,
  galleryFrame,
  galleryImageSize,
} from "../../packages/widget-sdk/src/gallery";

/**
 * Photographs every Widget's gallery fixture. By default each photograph must
 * match the committed image; with --update-snapshots it replaces the image.
 * Regenerate with `npm run widgets:gallery`, which runs this suite on Linux.
 */

const root = join(__dirname, "../..");

/** Captured larger than the largest image, so every image is downsampled. */
const CAPTURE_SIDE = 2 * Math.max(...GALLERY_IMAGES.map((i) => i.longSide));

/** A channel difference above this counts as a changed pixel. */
const CHANNEL_TOLERANCE = 40;
const MAX_CHANGED_PIXELS = 0.01;

const widgets = globSync(
  [`widgets/*/${GALLERY_FIXTURE}`, `plugins/*/widgets/*/${GALLERY_FIXTURE}`],
  { cwd: root },
)
  .map((fixture) => {
    const dir = join(root, dirname(dirname(fixture)));
    const read = (file: string) =>
      JSON.parse(readFileSync(join(dir, file), "utf8"));
    const manifest = read("tilecast.widget.json");
    return {
      id: manifest.id as string,
      dir,
      frame: galleryFrame(manifest, read(GALLERY_FIXTURE)),
    };
  })
  .sort((a, b) => a.id.localeCompare(b.id));

async function changedPixels(actual: Buffer, expected: Buffer) {
  const [a, b] = await Promise.all(
    [actual, expected].map((image) =>
      sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    ),
  );
  expect({ width: a!.info.width, height: a!.info.height }).toEqual({
    width: b!.info.width,
    height: b!.info.height,
  });
  let changed = 0;
  for (let i = 0; i < a!.data.length; i += 4) {
    if (
      [0, 1, 2, 3].some(
        (c) => Math.abs(a!.data[i + c]! - b!.data[i + c]!) > CHANNEL_TOLERANCE,
      )
    )
      changed += 1;
  }
  return changed / (a!.data.length / 4);
}

test("the Widget gallery has fixtures", () => {
  expect(widgets.length).toBeGreaterThan(0);
});

for (const { id, dir, frame } of widgets) {
  test(`gallery ${id}`, async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      ...testInfo.project.use,
      deviceScaleFactor: CAPTURE_SIDE / Math.max(frame.width, frame.height),
      viewport: { width: frame.width, height: frame.height },
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `/iframe.html?id=gallery-snapshot--snapshot&viewMode=story&args=widget:${id}`,
    );
    // Overlay Widgets keep their transparency.
    await page.addStyleTag({
      content:
        "html, body, .tc-story-frame { background: transparent !important; }",
    });
    const stage = page.locator(`.tc-story-frame[data-widget="${id}"]`);
    await expect(stage).toHaveAttribute("data-state", "ready");
    await page.evaluate(async () => {
      await document.fonts.ready;
      const widget = document.querySelector("[data-tilecast-widget]") as
        (HTMLElement & { updateComplete?: Promise<unknown> }) | null;
      await widget?.updateComplete;
      await Promise.all(
        document.getAnimations().map((a) => a.finished.catch(() => {})),
      );
    });
    const capture = await stage.screenshot({
      animations: "disabled",
      caret: "hide",
      omitBackground: true,
    });
    await context.close();
    expect(errors).toEqual([]);

    const update = ["all", "changed"].includes(testInfo.config.updateSnapshots);
    for (const { file, longSide } of GALLERY_IMAGES) {
      const size = galleryImageSize(frame, longSide);
      const image = await sharp(capture)
        .resize({ ...size, fit: "fill" })
        .webp({ quality: 88, smartSubsample: true, effort: 6 })
        .toBuffer();
      expect(image.length).toBeLessThanOrEqual(GALLERY_IMAGE_MAX_BYTES);
      const path = join(dir, file);
      if (update) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, image);
        continue;
      }
      expect(
        existsSync(path),
        `${path} is missing; run npm run widgets:gallery`,
      ).toBe(true);
      await testInfo.attach(`${id}-${longSide}.webp`, {
        body: image,
        contentType: "image/webp",
      });
      expect(
        await changedPixels(image, readFileSync(path)),
        `${file} no longer matches the Widget; run npm run widgets:gallery`,
      ).toBeLessThan(MAX_CHANGED_PIXELS);
    }
  });
}
