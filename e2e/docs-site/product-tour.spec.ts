import { expect, test } from "@playwright/test";

// The homepage tour replays packaged rrweb recordings. These checks run
// against the built docs site alone: no Tilecast Server is involved.
test.beforeEach(async ({ page }) => {
  await page.route("https://www.clarity.ms/**", (route) => route.abort());
});

const progress = (page: import("@playwright/test").Page, index: number) =>
  page
    .locator("[data-tab]")
    .nth(index)
    .evaluate((tab) =>
      Number((tab as HTMLElement).style.getPropertyValue("--progress") || 0),
    );

test("replays the recorded Studio without a server and advances its progress", async ({
  page,
}) => {
  const external: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return;
    if (url.port !== "4321") external.push(request.url());
  });
  await page.goto("/");
  const tour = page.locator("[data-tour]");
  await tour.scrollIntoViewIfNeeded();
  const frame = tour.locator(".replayer-wrapper iframe");
  await expect(frame).toHaveCount(1, { timeout: 20_000 });
  // The replay is sandboxed without scripts and cannot be clicked.
  await expect(frame).toHaveAttribute("sandbox", /allow-same-origin/);
  expect(await frame.getAttribute("sandbox")).not.toContain("allow-scripts");
  await expect(tour.locator("[data-replay]")).toHaveCSS(
    "pointer-events",
    "none",
  );
  await expect
    .poll(() => progress(page, 0), { timeout: 10_000 })
    .toBeGreaterThan(0.1);
  expect(external).toEqual([]);
});

test("switches chapters, pauses, and resumes", async ({ page }) => {
  await page.goto("/");
  const tour = page.locator("[data-tour]");
  await tour.scrollIntoViewIfNeeded();
  await expect(tour.locator(".replayer-wrapper iframe")).toHaveCount(1, {
    timeout: 20_000,
  });
  // Rapid switching leaves exactly one replay mounted for the last choice.
  const tabs = tour.getByRole("tab");
  await tabs.nth(1).click();
  await tabs.nth(2).click();
  await tabs.nth(3).click();
  await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
  await expect(tour.locator(".tour-frame[data-ready]")).toHaveCount(1, {
    timeout: 20_000,
  });
  await expect(tour.getByRole("tabpanel")).toContainText(
    "watch exactly what it is showing",
  );
  await expect.poll(() => progress(page, 3)).toBeGreaterThan(0.02);
  await tour.getByRole("button", { name: "Pause product tour" }).click();
  const paused = await progress(page, 3);
  await page.waitForTimeout(1200);
  expect(Math.abs((await progress(page, 3)) - paused)).toBeLessThan(0.01);
  await tour.getByRole("button", { name: "Play product tour" }).click();
  await expect.poll(() => progress(page, 3)).toBeGreaterThan(paused + 0.01);
  // Keyboard navigation follows the tab pattern.
  await tabs.nth(3).focus();
  await page.keyboard.press("Home");
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
});

test("respects reduced motion and keeps the stage stable", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const tour = page.locator("[data-tour]");
  const stage = tour.locator("[data-stage]");
  const before = await stage.boundingBox();
  await tour.scrollIntoViewIfNeeded();
  await expect(
    tour.getByRole("button", { name: "Play product tour" }),
  ).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  expect(await progress(page, 0)).toBeLessThan(0.02);
  const after = await stage.boundingBox();
  expect(Math.abs(after!.height - before!.height)).toBeLessThan(1);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth + 1,
    ),
  ).toBe(true);
  const tabs = tour.getByRole("tab");
  const panel = tour.getByRole("tabpanel");
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(panel).toHaveCount(1);
  await expect(
    panel.getByRole("heading", { name: "Create", exact: true }),
  ).toBeVisible();
  await tabs.nth(1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(2)).toBeFocused();
  await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(
    panel.getByRole("heading", { name: "Schedule", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("End");
  await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
  await expect(
    panel.getByRole("heading", { name: "Manage", exact: true }),
  ).toBeVisible();
});
