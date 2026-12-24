import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  colorImage,
  expectPixel,
  freshLimits,
  hex,
  launch,
  nudge,
  pixel,
  storage,
  Studio,
} from "./support";

test.describe.configure({ mode: "serial" });
let studio: Studio;
test.beforeAll(async () => {
  await freshLimits();
  studio = await Studio.connect();
});
test.afterAll(async () => studio.dispose());

const CENTER: [number, number] = [640, 360];
const RED = hex("FF0000");
const GREEN = hex("00FF00");
const BLUE = hex("0000FF");

const image = (name: string, color: string) =>
  studio.uploadAsset(colorImage(name, color), "image/png");

const page720 = { width: 1280, height: 720, backgroundColor: "#000000" };
const fullScreen = (assetId: string, layoutId?: string) => ({
  id: randomUUID(),
  type: "asset",
  name: "Panel",
  x: 0,
  y: 0,
  width: 1280,
  height: 720,
  layer: 1,
  opacity: 1,
  visible: true,
  locked: false,
  assetId,
  ...(layoutId
    ? {
        interaction: {
          label: "Open the details",
          on: { activate: { action: "open_layout", layoutId } },
        },
      }
    : {}),
});

/** A red menu that opens a green page, and a blue playlist to replace it. */
async function kiosk(page: Page, name: string) {
  const slot = await studio.createSlot();
  const [red, green, blue] = await Promise.all([
    image(`${name}-menu`, "FF0000"),
    image(`${name}-details`, "00FF00"),
    image(`${name}-next`, "0000FF"),
  ]);
  const details = await studio.layout(`${name} details`, page720, [
    fullScreen(green),
  ]);
  const menu = await studio.layout(
    `${name} menu`,
    page720,
    [fullScreen(red, details)],
    { idleSeconds: 15, warningSeconds: 5, maxSessionSeconds: 60 },
  );
  const next = await studio.playlist(`${name} next`, [
    { assetId: blue, durationMs: 5_000 },
  ]);
  await launch(page, slot);
  await studio.assign(slot.screenId, { layoutId: menu });
  await expectPixel(page, CENTER, RED);
  return { slot, green, next };
}

const openDetails = async (page: Page) => {
  await expect(
    page.getByRole("button", { name: "Open the details" }),
  ).toBeVisible();
  // A new page ignores a tap for its first 300 ms.
  await page.waitForTimeout(500);
  // The layer resolves a tap by its position, as on a touchscreen.
  await page.mouse.click(...CENTER);
  await expectPixel(page, CENTER, GREEN, { timeout: 5_000 });
};

test("a new assignment waits for the visitor and shows when the visit ends", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { slot, green, next } = await kiosk(page, "visit");
  // The linked page is on the device before anyone opens it.
  expect(
    (await storage(page)).activations[0]!.resources.map(
      (resource) => resource.assetId,
    ),
  ).toContain(green);
  await openDetails(page);

  await studio.assign(slot.screenId, { playlistId: next });
  const selection = page.waitForResponse((response) =>
    response.url().endsWith("/api/v1/player/browser/selection"),
  );
  await nudge(page);
  await selection;
  await page.waitForTimeout(3_000);
  const [red, value] = await pixel(page, ...CENTER);
  expect([red < 40, value > 200], "the visitor keeps the page").toEqual([
    true,
    true,
  ]);
  // Nobody touches the screen again: the idle time ends the visit.
  await expectPixel(page, CENTER, BLUE, { timeout: 30_000 });

  // Activity counts the visit, and the page it opened is not a play.
  await expect
    .poll(async () => (await studio.visitors(slot.screenId)).sessions, {
      timeout: 30_000,
    })
    .toBe(1);
  expect(await studio.visitors(slot.screenId)).toMatchObject({
    averagePages: 2,
    topActions: [{ label: "Open the details", uses: 1, sessions: 1 }],
  });
  expect(
    (await studio.proof(slot.screenId)).map((play) => play.contentId),
  ).not.toContain(green);
});

test("a takeover does not wait for the visitor", async ({ page }) => {
  test.setTimeout(90_000);
  const { slot, next } = await kiosk(page, "takeover");
  await openDetails(page);
  await studio.takeover(slot.screenId, next);
  await nudge(page);
  // Well inside the 15 seconds that the visit could still last.
  await expectPixel(page, CENTER, BLUE, { timeout: 8_000 });
});

test("a touch on an attract loop opens its start page, and the loop returns", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const slot = await studio.createSlot();
  const [red, green] = await Promise.all([
    image("loop-poster", "FF0000"),
    image("loop-start", "00FF00"),
  ]);
  const start = await studio.layout(
    "loop start",
    page720,
    [fullScreen(green)],
    { idleSeconds: 15, warningSeconds: 5, maxSessionSeconds: 60 },
  );
  const loop = await studio.playlist(
    "loop",
    [{ assetId: red, durationMs: 5_000 }],
    start,
  );
  await launch(page, slot);
  await studio.assign(slot.screenId, { playlistId: loop });
  await expectPixel(page, CENTER, RED);
  await expect(
    page.getByRole("button", { name: "Start", exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(500);
  await page.mouse.click(40, 40);
  await expectPixel(page, CENTER, GREEN, { timeout: 5_000 });
  await expectPixel(page, CENTER, RED, { timeout: 30_000 });
});
