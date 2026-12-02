import { expect, test } from "@playwright/test";

// The homepage tour replays packaged rrweb recordings. These checks run
// against the built docs site alone: no Tilecast Server is involved.
test.beforeEach(async ({ page }) => {
  // These tests cover product behavior after the visitor chooses no analytics.
  await page.addInitScript(() =>
    localStorage.setItem("tilecast-website-analytics", "denied"),
  );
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
  await expect(tour.getByRole("tabpanel")).toHaveAccessibleName("Manage");
  await expect(tour.locator('[data-poster="manage"]')).toBeVisible();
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
  await expect(panel).toHaveAccessibleName("Create");
  await expect(panel.locator('[data-poster="create"]')).toBeVisible();
  await tabs.nth(1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(2)).toBeFocused();
  await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(panel).toHaveAccessibleName("Schedule");
  await expect(panel.locator('[data-poster="schedule"]')).toBeVisible();
  await page.keyboard.press("End");
  await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
  await expect(panel).toHaveAccessibleName("Manage");
  await expect(panel.locator('[data-poster="manage"]')).toBeVisible();
});

test("mobile tour keeps chapters in one row and supports horizontal swipes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const tour = page.locator("[data-tour]");
  const tabList = tour.getByRole("tablist");
  const tabs = tabList.getByRole("tab");
  const stage = tour.locator("[data-stage]");
  await stage.scrollIntoViewIfNeeded();
  await expect(
    tour.getByRole("button", { name: "Play product tour" }),
  ).toBeVisible();
  const rows = await tabs.evaluateAll((buttons) =>
    buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
  );
  expect(new Set(rows).size).toBe(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

  const swipe = async (dx: number, dy: number, cancel = false) => {
    const touch = { pointerId: 1, pointerType: "touch", isPrimary: true };
    await stage.dispatchEvent("pointerdown", {
      ...touch,
      clientX: 150,
      clientY: 100,
    });
    if (cancel) await stage.dispatchEvent("pointercancel", touch);
    await stage.dispatchEvent("pointerup", {
      ...touch,
      clientX: 150 + dx,
      clientY: 100 + dy,
    });
  };
  await swipe(-90, 5);
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await swipe(90, 5);
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await swipe(-10, 100);
  await swipe(-90, 5, true);
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await swipe(90, 5);
  await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(() =>
      tabList.evaluate((list) => {
        const tab = list
          .querySelector('[aria-selected="true"]')!
          .getBoundingClientRect();
        const bounds = list.getBoundingClientRect();
        return tab.left >= bounds.left - 1 && tab.right <= bounds.right + 1;
      }),
    )
    .toBe(true);
  await expect(tour.getByRole("tabpanel")).toHaveAccessibleName("Manage");
  await expect(tour.locator('[data-poster="manage"]')).toBeVisible();
});

test("the tour leads directly into the homepage sections", async ({ page }) => {
  await page.goto("/");
  const tour = page.locator("[data-tour]");
  await expect(tour.getByRole("heading")).toHaveCount(0);
  await expect(tour.getByRole("link")).toHaveCount(0);
  await expect(
    page.getByRole("link", {
      name: "Explore all Tilecast features",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Download Tilecast", exact: true }),
  ).toHaveCount(0);
  // Astro may emit a non-rendering script next to the tour component.
  expect(
    await tour.evaluate((element) => {
      let next = element.nextElementSibling;
      while (next?.tagName === "SCRIPT") next = next.nextElementSibling;
      return next?.id;
    }),
  ).toBe("features");
  await expect(page.locator("#features")).toContainText("How Tilecast works");
});
