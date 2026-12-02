import { expect, test } from "@playwright/test";
import { resetDemo } from "../support/demo";

test.beforeEach(async ({ request }) => resetDemo(request));

test("dialog follows a keyboard-constrained visual viewport and restores its layout", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 800 });
  await page.goto("/playlists");
  await page
    .getByRole("button", { name: "Create playlist", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // Chromium's desktop automation cannot display a real software keyboard.
  // Reproduce the mobile browser geometry while keeping layout dvh unchanged.
  await page.evaluate(() => {
    const visual = window.visualViewport!;
    Object.defineProperties(visual, {
      height: { configurable: true, value: 300 },
      offsetTop: { configurable: true, value: 60 },
    });
    visual.dispatchEvent(new Event("resize"));
  });
  await expect(page.locator("html")).toHaveAttribute(
    "data-visual-viewport-constrained",
    "true",
  );
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box !== null && box.y >= 75 && box.y + box.height <= 345;
    })
    .toBe(true);
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  await cancel.scrollIntoViewIfNeeded();
  const cancelBox = await cancel.boundingBox();
  expect(cancelBox).not.toBeNull();
  expect(cancelBox!.y).toBeGreaterThanOrEqual(60);
  expect(cancelBox!.y + cancelBox!.height).toBeLessThanOrEqual(360);
  await page.evaluate(() => {
    const visual = window.visualViewport!;
    Reflect.deleteProperty(visual, "height");
    Reflect.deleteProperty(visual, "offsetTop");
    visual.dispatchEvent(new Event("resize"));
  });
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-visual-viewport-constrained",
    "true",
  );
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box === null ? 0 : box.y + box.height / 2;
    })
    .toBeCloseTo(400, 0);
});

test("system reduced motion applies to Studio menus and dialogs", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/screens");
  await page
    .getByRole("button", { name: "Actions for Cafeteria East" })
    .click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  expect(
    await menu.evaluate((element) =>
      parseFloat(getComputedStyle(element).animationDuration),
    ),
  ).toBeLessThanOrEqual(0.001);
  await page.keyboard.press("Escape");
  await page.goto("/playlists");
  await page
    .getByRole("button", { name: "Create playlist", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // Read the numeric duration; serialization of sub-millisecond durations
  // can differ between browser engines.
  const durations = await dialog.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.animationDuration, style.transitionDuration].map(parseFloat);
  });
  expect(durations.every((duration) => duration <= 0.001)).toBe(true);
});
