import { expect, test, type Page } from "@playwright/test";
import { ids, resetDemo } from "../support/demo";
import { inspectFuturePlayback } from "../support/playback-plan";
import { settle } from "../support/settle";
import { loadLazyImages, snapshot, snapshotRegion } from "./support";
import { openWidgetEditor } from "../support/widget-editor";

const hallwaySplit = "de300006-0000-4000-8000-000000000001";

test.beforeEach(async ({ page }) => {
  await resetDemo(page.request);
  await page.clock.setFixedTime(new Date("2026-09-28T14:00:00Z"));
});

async function expectNoPageOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    )
    .toBe(true);
}

test("mobile playback explanation keeps evidence and instant controls inside the viewport", async ({
  page,
}) => {
  await page.goto(`/screens/${ids.cafeteriaEast}`);
  const { panel } = await inspectFuturePlayback(page);
  await expect(panel.getByText("Selection precedence")).toBeVisible();
  const activityLink = panel.getByRole("link", {
    name: "View Player-confirmed Activity",
  });
  await expect(activityLink).toBeVisible();
  await expectNoPageOverflow(page);
  const time = panel.getByLabel("Inspect an instant time");
  const timeBounds = await time.boundingBox();
  expect(timeBounds).not.toBeNull();
  expect(timeBounds!.width).toBeGreaterThanOrEqual(144);
  // The instant picker and subsequent query can leave the drawer at different
  // scroll offsets. Capture the bottom, where the controls and evidence link
  // are both visible, rather than relying on focus-induced scrolling.
  await settle(page);
  const body = panel.locator(".overflow-y-auto");
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(time).toBeInViewport();
  await expect(activityLink).toBeInViewport();
  await snapshotRegion(page, panel, "screen-playback-explanation-mobile");
});

test("mobile overview keeps uptime rows inside the viewport", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Needs attention" }),
  ).toBeVisible();

  const perScreen = page.getByRole("button", { name: /^Per screen ·/ });
  await perScreen.click();
  await expect(
    page
      .getByRole("region", { name: "Fleet health" })
      .getByRole("link", { name: "Cafeteria East" }),
  ).toBeVisible();
  await expectNoPageOverflow(page);
});

test("mobile activity picks reports from a menu and keeps filters on screen", async ({
  page,
}) => {
  await page.goto("/activity");
  await expect(
    page.getByRole("heading", { name: "Activity", exact: true }),
  ).toBeVisible();

  // Narrow screens replace the report tab strip with one native menu, so no
  // strip can overflow.
  await expect(page.getByRole("tablist")).toHaveCount(0);
  const reports = page.getByRole("combobox", { name: "Activity reports" });
  await reports.selectOption({ label: "Proof of Play" });
  await expect(page).toHaveURL(/tab=proof/);

  // One sheet holds every filter on a narrow screen.
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const filters = page.getByRole("dialog", { name: "Filters" });
  await expect(filters).toBeVisible();
  // The sheet slides in, so wait for the position it settles at.
  await expect
    .poll(async () => {
      const bounds = await filters.boundingBox();
      return bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= 375;
    })
    .toBe(true);
  await page.keyboard.press("Escape");

  const last = await reports.locator("option").last().textContent();
  await reports.selectOption({ label: last!.trim() });
  await expect(reports).toHaveValue(
    (await reports.locator("option").last().getAttribute("value"))!,
  );
  await expectNoPageOverflow(page);
});

test("mobile layout editor moves secondary actions into the file menu", async ({
  page,
}) => {
  await page.goto(`/layouts/${hallwaySplit}`);
  await expect(page.getByText("Go Falcons!", { exact: true })).toBeVisible();

  await expect(
    page.getByRole("button", { name: "Preview", exact: true }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Layout file actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Undo" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Redo" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Preview" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "History…" })).toBeVisible();
  await expectNoPageOverflow(page);
});

test("mobile content picker keeps tabs and create action reachable", async ({
  page,
}) => {
  await page.goto(`/playlists/${ids.morningAnnouncements}`);
  await expect(
    page.getByText("Add content", { exact: true }).first(),
  ).toBeVisible();

  await page.getByRole("button", { name: "Add content", exact: true }).click();
  const dialog = page.getByRole("dialog").last();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "Library" })).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "Upload" })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /create widget/i }),
  ).toBeVisible();

  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
  await expectNoPageOverflow(page);
});

test("mobile dependency search popup stays inside the viewport", async ({
  page,
}) => {
  await page.goto("/settings/dependency-graph");
  await expect(
    page.getByRole("heading", { name: "Dependency Explorer" }),
  ).toBeVisible();

  const search = page.getByRole("combobox", { name: /search/i }).first();
  await search.fill("a");
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expectNoPageOverflow(page);

  const bounds = await listbox.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
});

test("mobile Account routes stay inside the viewport", async ({ page }) => {
  await page.goto("/account/preferences");
  await expect(page.getByRole("heading", { name: "My Account" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Preferences" }),
  ).toBeVisible();
  await expectNoPageOverflow(page);

  const accountNav = page.getByRole("navigation", { name: "Account sections" });
  const navBounds = await accountNav.boundingBox();
  expect(navBounds).not.toBeNull();
  expect(navBounds!.x).toBeGreaterThanOrEqual(0);
  expect(navBounds!.x + navBounds!.width).toBeLessThanOrEqual(375);

  await page.getByRole("link", { name: "Sign-in security" }).click();
  await expect(page).toHaveURL(/\/account\/security$/);
  await expect(
    page.getByRole("heading", { level: 2, name: "Sign-in security" }),
  ).toBeVisible();
  await expectNoPageOverflow(page);

  const tabs = page.getByRole("tablist", { name: "Sign-in security" });
  const tabBounds = await tabs.boundingBox();
  expect(tabBounds).not.toBeNull();
  expect(tabBounds!.x).toBeGreaterThanOrEqual(0);
  expect(tabBounds!.x + tabBounds!.width).toBeLessThanOrEqual(375);

  await page.getByRole("tab", { name: "Personal access tokens" }).click();
  await expect(
    page.getByRole("heading", { level: 3, name: "Personal access tokens" }),
  ).toBeVisible();
  await expectNoPageOverflow(page);
});

test("mobile Widget editor keeps the preview first and every control reachable", async ({
  page,
}) => {
  await openWidgetEditor(page, "/widgets/de30000a-0000-4000-8000-000000000009");
  await expectNoPageOverflow(page);
  // Preview controls stay on one compact row: frame, time, fullscreen.
  const toolbar = page.getByRole("toolbar", { name: "Preview controls" });
  await expect(toolbar).toBeVisible();
  const bounds = await toolbar.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
  await expect(page.getByRole("tab", { name: "Content" })).toBeVisible();
  await expect(
    page.getByRole("switch", { name: "Show seconds" }),
  ).toBeVisible();
  await snapshot(page, "widget-editor-mobile");
});

test("mobile schedule editor stays inside the viewport and opens its outcome in a drawer", async ({
  page,
}) => {
  await page.goto("/schedules/de300007-0000-4000-8000-000000000003");
  await expect(
    page.getByRole("heading", { name: /Schedule editor: Morning Broadcast/ }),
  ).toBeAttached();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Morning Broadcast",
  );
  await expectNoPageOverflow(page);
  await page.getByRole("button", { name: /^Review/ }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByText("Next-run check")).toBeVisible();
  await expect(drawer.getByText(/wins on/)).toBeVisible();
  await expect(drawer.getByText("Checking…")).toBeHidden();
  await snapshot(page, "schedule-editor-mobile");
});

test("mobile Widget Explorer keeps the search, filter and pictures inside the viewport", async ({
  page,
}) => {
  await page.goto("/widgets/new");
  await expect(
    page.getByRole("link", { name: "Clock", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("searchbox", { name: "Search Widgets" }),
  ).toBeVisible();
  // The category rail gives way to a select beside the search field.
  await expect(
    page.getByRole("combobox", { name: "Widget categories" }),
  ).toBeVisible();
  await expectNoPageOverflow(page);
  await loadLazyImages(page);
  await snapshot(page, "widget-explorer-mobile");
});
