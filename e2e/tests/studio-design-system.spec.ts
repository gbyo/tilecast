import { expect, test, type Locator, type Page } from "@playwright/test";
import { csrfToken, ids, resetDemo } from "../support/demo";

test.beforeEach(async ({ request }) => resetDemo(request));

async function expectTarget(target: Locator, touch: boolean) {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  if (touch) {
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
  }
}

async function setDensity(page: Page, density: "comfortable" | "compact") {
  const response = await page.request.get("/api/v1/me/preferences");
  const { data } = await response.json();
  const saved = await page.request.patch("/api/v1/me/preferences", {
    headers: { "X-CSRF-Token": await csrfToken(page.request) },
    data: {
      revision: data.revision,
      values: { ...data.values, "preference.density": density },
    },
  });
  expect(saved.ok()).toBe(true);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-density", density);
}

test("saved density tightens collections without shrinking controls or changing domain data", async ({
  page,
}) => {
  await page.goto("/screens");
  await setDensity(page, "comfortable");
  const row = page.getByRole("row").filter({
    has: page.getByRole("link", { name: "Cafeteria East", exact: true }),
  });
  const action = row.getByRole("button", {
    name: "Actions for Cafeteria East",
  });
  await expect(action).toBeVisible();
  const beforeData = await (
    await page.request.get(`/api/v1/playlists/${ids.morningAnnouncements}`)
  ).json();
  const comfortable = await row.boundingBox();
  const control = await action.boundingBox();
  const font = await action.evaluate(
    (element) => getComputedStyle(element).fontSize,
  );
  await setDensity(page, "compact");
  await expect(action).toBeVisible();
  const compact = await row.boundingBox();
  expect(compact!.height).toBeLessThan(comfortable!.height);
  expect(await action.boundingBox()).toMatchObject({
    width: control!.width,
    height: control!.height,
  });
  expect(
    await action.evaluate((element) => getComputedStyle(element).fontSize),
  ).toBe(font);
  expect(
    await (
      await page.request.get(`/api/v1/playlists/${ids.morningAnnouncements}`)
    ).json(),
  ).toEqual(beforeData);
  await page.goto("/playlists");
  await page
    .getByRole("button", { name: "Create playlist", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const geometry = () =>
    dialog.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        width: style.width,
        height: style.height,
        padding: style.padding,
        font: style.fontSize,
      };
    });
  const compactDialog = await geometry();
  await page.evaluate(() => {
    document.documentElement.dataset.density = "comfortable";
  });
  expect(await geometry()).toEqual(compactDialog);
});

test("fleet context actions match overflow, preserve row navigation, and respect batch selection", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
  });
  await page.goto("/screens");
  const link = page.getByRole("link", { name: "Cafeteria East", exact: true });
  const row = page.getByRole("row").filter({ has: link });
  const button = row.getByRole("button", {
    name: "Actions for Cafeteria East",
  });
  await button.focus();
  await page.keyboard.press("Enter");
  const dropdown = await page.getByRole("menuitem").allTextContents();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await link.click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await page.getByRole("menuitem").allTextContents()).toEqual(dropdown);
  await expect(page).toHaveURL(/\/screens$/);
  await page.keyboard.press("Escape");
  // Browser-native macOS Control-click produces this contextmenu event.
  await link.dispatchEvent("click", { button: 0, ctrlKey: true });
  await link.dispatchEvent("contextmenu", {
    button: 0,
    ctrlKey: true,
    clientX: 300,
    clientY: 300,
  });
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page).toHaveURL(/\/screens$/);
  await page.keyboard.press("Escape");
  await row
    .getByRole("checkbox", { name: "Select Cafeteria East", exact: true })
    .check();
  await expect(button).toHaveCount(0);
  await row.click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await row
    .getByRole("checkbox", { name: "Select Cafeteria East", exact: true })
    .uncheck();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/screens/${ids.cafeteriaEast}`));
});

for (const width of [1440, 1024, 820, 768, 390]) {
  test(`Studio collections and editor actions fit ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    for (const path of [
      "/screens",
      "/groups",
      `/playlists/${ids.morningAnnouncements}`,
      "/layouts/de300006-0000-4000-8000-000000000001",
    ]) {
      await page.goto(path);
      await expect(page.locator('[data-slot="sidebar-inset"]')).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        )
        .toBe(true);
      if (path.startsWith("/playlists/")) {
        await expect(
          page.getByRole("button", { name: "Preview", exact: true }),
        ).toBeInViewport();
        await expect(
          page.getByRole("button", { name: "Publish", exact: true }),
        ).toBeInViewport();
      }
    }
  });
}

for (const touch of [false, true]) {
  const inputLabel = touch ? "touch" : "a fine pointer";
  test.describe(`Studio at 820px with ${inputLabel}`, () => {
    test.use({ hasTouch: touch, viewport: { width: 820, height: 1000 } });

    test("keeps layout separate from input ergonomics", async ({ page }) => {
      await page.goto("/schedules");

      const search = page.getByRole("searchbox");
      const filters = page.getByRole("button", { name: "Filters" });
      const action = page.getByRole("button", {
        name: "Actions for Morning Broadcast",
      });

      await expectTarget(search, touch);
      await expectTarget(filters, touch);
      await expectTarget(action, touch);
      await expect(search).toHaveCSS("font-size", touch ? "16px" : "14px");

      await filters.click();
      const filterSurface = page.getByRole("dialog", { name: "Filters" });
      // 820px is still an iPad-sized workspace: touch changes target geometry,
      // not the spatial decision to preserve context with a Popover.
      await expect(filterSurface).toHaveAttribute(
        "data-slot",
        "popover-content",
      );
      await page.keyboard.press("Escape");

      await page.goto("/screens");
      const link = page.getByRole("link", {
        name: "Cafeteria East",
        exact: true,
      });
      await link.click({ button: "right" });
      if (touch) {
        await expect(page.getByRole("menu")).toHaveCount(0);
      } else {
        await expect(page.getByRole("menu")).toBeVisible();
        await page.keyboard.press("Escape");
      }
    });
  });
}
test.describe("coarse pointer", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("keeps visible row actions and practical touch targets in both densities", async ({
    page,
  }) => {
    await page.goto("/schedules");
    for (const density of ["comfortable", "compact"] as const) {
      await setDensity(page, density);
      const action = page.getByRole("button", {
        name: "Actions for Morning Broadcast",
      });
      await expect(action).toBeVisible();
      const box = await action.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      await action.tap();
      const actions = page.getByRole("dialog", {
        name: "Actions for Morning Broadcast",
      });
      await expect(actions).toHaveAttribute("data-slot", "drawer-popup");
      await page.keyboard.press("Escape");
    }
    await page.goto("/layouts/de300006-0000-4000-8000-000000000001");
    await expect(
      page.getByText("Go Falcons!", { exact: true }).first(),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
});

test.describe("narrow touch viewports", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } });

  test("keeps create-layout actions reachable and template copy inside its cards", async ({
    page,
  }) => {
    await page.goto("/layouts");
    await page
      .getByRole("button", { name: "Create layout", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Create layout",
      exact: true,
    });
    const title = dialog.getByRole("heading", { name: "Create layout" });
    const close = dialog.locator('[data-slot="dialog-close"]');
    await expect(dialog).toBeInViewport({ ratio: 1 });
    const titleBox = await title.boundingBox();
    const closeBox = await close.boundingBox();
    expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(closeBox!.x);
    const announcement = dialog.getByRole("radio", { name: /Announcement/ });
    await announcement.scrollIntoViewIfNeeded();
    expect(
      await announcement
        .locator("xpath=ancestor::label")
        .evaluate((card) => card.scrollWidth <= card.clientWidth),
    ).toBe(true);
    await announcement.click();
    const create = dialog.getByRole("button", {
      name: "Create layout",
      exact: true,
    });
    await create.scrollIntoViewIfNeeded();
    await expect(create).toBeInViewport();
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
  });

  test("lays out the preview toolbar, canvas and a full-size calendar", async ({
    page,
  }) => {
    await page.goto(
      "/layouts/de300006-0000-4000-8000-000000000001/preview?date=2026-09-10",
    );
    const date = page.getByRole("button", { name: "Preview date" });
    await expect(date).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByRole("button", { name: "Close preview" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".layout-preview-frame")).toBeInViewport({
      ratio: 1,
    });
    await date.click();
    const calendar = page.locator('[data-slot="calendar"]');
    await expect(calendar).toBeInViewport({ ratio: 1 });
    const day = calendar.getByRole("button", { name: /September 15/ });
    await expectTarget(day, true);
    await day.click();
    await expect(calendar).toBeHidden();
    await expect(date).toHaveText("9/15/2026");
  });

  test("scrolls the calendar within a short touch viewport", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 300 });
    await page.goto(
      "/layouts/de300006-0000-4000-8000-000000000001/preview?date=2026-09-10",
    );
    const date = page.getByRole("button", { name: "Preview date" });
    await date.click();
    const popup = page.locator('[data-slot="popover-content"]');
    await expect(popup).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        popup.evaluate(
          (element) => element.scrollHeight > element.clientHeight,
        ),
      )
      .toBe(true);
    const day = popup.getByRole("button", { name: /September 29/ });
    await day.scrollIntoViewIfNeeded();
    await expectTarget(day, true);
    await day.click();
    await expect(popup).toBeHidden();
    await expect(date).toHaveText("9/29/2026");
  });
});

test("the preview calendar is clickable above the fullscreen canvas on desktop", async ({
  page,
}) => {
  await page.goto(
    "/layouts/de300006-0000-4000-8000-000000000001/preview?date=2026-09-10",
  );
  const date = page.getByRole("button", { name: "Preview date" });
  await date.click();
  await page
    .locator('[data-slot="calendar"]')
    .getByRole("button", { name: /September 15/ })
    .click();
  await expect(date).toHaveText("9/15/2026");
});

test("a layout resize target remains hittable beyond the artwork corner", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/layouts/de300006-0000-4000-8000-000000000001");
  await page
    .locator(".layout-placement")
    .filter({ hasText: "Go Falcons!" })
    .click();
  const handle = page.getByRole("button", { name: "Resize", exact: true });
  await expect(handle).toBeVisible();
  // The floating inspector is separate editor chrome. Collapse it to test
  // hit-testing at the artwork boundary without an intentional overlay.
  const inspector = page.getByRole("complementary", { name: /Inspector/i });
  const collapse = inspector.getByRole("button", { name: /collapse/i });
  if (await collapse.isVisible()) await collapse.click();
  await expect
    .poll(() =>
      handle.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const canvas = document
          .querySelector(".layout-canvas")!
          .getBoundingClientRect();
        const x = bounds.right - 4;
        const y = bounds.bottom - 4;
        return (
          x > canvas.right &&
          y > canvas.bottom &&
          element.contains(document.elementFromPoint(x, y))
        );
      }),
    )
    .toBe(true);
});
