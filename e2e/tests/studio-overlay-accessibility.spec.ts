import { expect, test } from "@playwright/test";
import { resetDemo } from "../support/demo";
import { installReview } from "../../apps/dashboard/src/plugins/catalogFixtures";

test.beforeEach(async ({ request }) => resetDemo(request));

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`custom package review wraps metadata and keeps actions visible at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const review = installReview({
      signer: `https://github.com/acme/tilecast-kiosk/.github/workflows/${"release".repeat(28)}.yml@refs/tags/v1.2.0`,
      releaseName: "Release" + "a".repeat(180),
    });
    await page.route("**/api/v1/plugin-store/resolve-github", (route) =>
      route.fulfill({ json: { data: review } }),
    );
    await page.goto("/plugins/store");
    await page.getByRole("button", { name: "Add from GitHub" }).click();
    const dialog = page.getByRole("dialog", {
      name: "Add a custom repository",
    });
    await dialog.getByLabel("Repository URL").fill(review.repositoryUrl);
    const lookup = dialog.getByRole("button", { name: "Look up" });
    await lookup.click();
    const signer = dialog.getByText(`Signed by ${review.signer}`, {
      exact: true,
    });
    await expect(signer).toBeVisible();
    const body = dialog.getByRole("region", {
      name: "Add a custom repository",
    });
    const install = dialog.getByRole("button", { name: "Install package" });
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    await expect(lookup).toBeInViewport({ ratio: 1 });
    await expect(install).toBeEnabled();
    await expect(install).toBeInViewport({ ratio: 1 });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    expect(
      await body.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    expect(
      await signer.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    await dialog.getByRole("button", { name: "Technical details" }).click();
    await expect(install).toBeInViewport({ ratio: 1 });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    expect(
      await body.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    await cancel.click();
    await expect(dialog).not.toBeVisible();
  });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 820, height: 800 },
  { width: 390, height: 844 },
  { width: 375, height: 812 },
]) {
  test(`Edge setup wraps its installer and keeps actions visible at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Supply a deterministic, long public origin and cached release for this
    // layout regression; the rest of Studio still runs against Demo Mode.
    const serverUrl = `https://${"a".repeat(63)}.signage.example.org:8443`;
    await page.route("**/api/v1/install/edge", (route) =>
      route.fulfill({
        json: {
          data: {
            serverUrl,
            releases: [
              {
                releaseId: "5568c529-d9dd-4c82-9bf3-aafe8217bd2a",
                architecture: "x86_64",
                versionName: "1.5.0",
                versionCode: 1050099,
              },
            ],
          },
        },
      }),
    );
    await page.goto("/screens/add");
    const dialog = page.getByRole("dialog", { name: "Add screen" });
    await dialog.getByRole("radio", { name: /Tilecast Edge/ }).click();
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    const command = dialog.locator("pre");
    await expect(command).toHaveText(
      `curl --disable --globoff --proto '=https' -fsS '${serverUrl}/install-edge.sh' | sudo bash`,
    );
    await expect(
      dialog.getByRole("button", { name: "Copy command" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(
      dialog.getByRole("button", { name: "I have a pairing code" }),
    ).toBeInViewport({ ratio: 1 });
    // A mobile drawer's decorative bleed extends below its popup. Measure the
    // actual scrollable body instead of that intentionally oversized shell.
    const body =
      viewport.width < 640
        ? dialog.locator('[data-slot="drawer-content"] .overflow-y-auto')
        : dialog;
    expect(
      await body.evaluate(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 &&
          node.scrollHeight <= node.clientHeight + 1,
      ),
    ).toBe(true);
    expect(
      await command.evaluate(
        (node) => node.scrollWidth <= node.clientWidth + 1,
      ),
    ).toBe(true);
  });
}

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
