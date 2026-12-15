import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Installation, editorial and directory pages. axe-core checks WCAG 2.2 A and AA
// in both appearances.
const pages = [
  "/setup/",
  "/setup/installation-methods/",
  "/setup/app-platforms/",
  "/installation/",
  "/administration/managed/",
  "/download/",
  "/news/",
  "/news/signage-without-strings/",
  "/tools/",
  "/tools/digital-signage-cost-calculator/",
  "/tools/digital-signage-bandwidth-calculator/",
  "/tools/digital-signage-storage-calculator/",
  "/tools/screen-dimensions-calculator/",
  "/tools/video-wall-calculator/",
  "/tools/digital-signage-font-size-calculator/",
  "/plugins/",
  "/plugins/emergency_alerts/",
  "/plugins/gbyo.fleet-monitor/",
  "/widgets/",
  "/widgets/clock/",
  "/widgets/room_sign_room-sign/",
];

// Starlight's search button shows its keyboard shortcut next to the
// "Search" label, which label-content-name-mismatch reports on every page.
// The button belongs to Starlight, not to these pages.
const axe = (page: Page) =>
  new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .exclude("button[data-open-modal]");

test.beforeEach(async ({ page }) => {
  await page.route("https://www.clarity.ms/**", (route) => route.abort());
});

// One test per page keeps each scan within the default timeout on slower
// WebKit runners and names the page that fails.
for (const theme of ["light", "dark"] as const) {
  for (const path of pages) {
    test(`${path} passes axe (${theme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
      // Expressive Code makes a scrolling code block focusable from a
      // script shortly after load.
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".expressive-code pre")].every(
          (pre) =>
            pre.scrollWidth <= pre.clientWidth || pre.hasAttribute("tabindex"),
        ),
      );
      const results = await axe(page).analyze();
      expect(
        results.violations.map(
          (v) =>
            `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
        ),
      ).toEqual([]);
    });
  }
}

test("the Setup Advisor works from the keyboard and names a method", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/setup/");
  const advisor = page.locator("[data-advisor]").first();
  const result = advisor.locator("[data-result]");
  // Continue without an answer announces the error.
  await advisor.locator("[data-continue]").focus();
  await page.keyboard.press("Enter");
  await expect(advisor.locator("[data-error]")).toBeVisible();
  await expect(advisor.locator("[data-error]")).toHaveAttribute(
    "role",
    "alert",
  );
  for (let step = 0; step < 15 && !(await result.isVisible()); step++) {
    const radio = advisor
      .locator("fieldset.question:not([hidden]) input[type=radio]")
      .first();
    await radio.focus();
    await expect(radio).toBeFocused();
    const focus = await radio.evaluate((element) => {
      const style = getComputedStyle(element);
      return style.outlineStyle !== "none" || style.boxShadow !== "none";
    });
    expect(focus, "visible focus on the answer").toBe(true);
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
  }
  await expect(result).toBeVisible();
  await expect(
    result.getByText(/Tilecast (Container|Managed)/).first(),
  ).toBeVisible();
  const results = await axe(page).include("[data-advisor]").analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
});

test("a calculator recalculates, reports an invalid value, and keeps values in the address", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tools/video-wall-calculator/");
  const calculator = page.locator("[data-calc]");
  const canvas = calculator.locator(".calc-stat").first();
  await expect(canvas).toContainText("3,846 × 2,166 px");

  const columns = calculator.getByLabel("Panels across");
  await columns.fill("3");
  await columns.press("Tab");
  await expect(canvas).toContainText("5,772 × 2,166 px");
  await expect(page).toHaveURL(/#columns=3$/);

  await columns.fill("0");
  await columns.press("Tab");
  await expect(columns).toHaveAttribute("aria-invalid", "true");
  await expect(
    calculator.getByText("Enter a whole number from 1 to 16."),
  ).toBeVisible();
  await expect(calculator.locator("[data-invalid]")).toBeVisible();

  // A shared link opens with its values.
  await page.goto("/tools/");
  await page.goto("/tools/video-wall-calculator/#columns=4&compensation=off");
  await expect(canvas).toContainText("7,680 × 2,160 px");
  await expect(calculator.getByLabel("Off")).toBeChecked();

  await calculator.getByRole("button", { name: "Reset" }).click();
  await expect(canvas).toContainText("3,846 × 2,166 px");
  const results = await axe(page).include("[data-calc]").analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
});

test("calculator restores same-page calculation links and preserves heading anchors", async ({
  page,
}) => {
  await page.goto("/tools/video-wall-calculator/#columns=3");
  const columns = page.getByLabel("Panels across");
  await expect(columns).toHaveValue("3");
  await page.evaluate(() => {
    location.hash = "columns=4";
  });
  await expect(columns).toHaveValue("4");
  await page.evaluate(() => {
    location.hash = "how-the-calculator-works";
  });
  await expect(columns).toHaveValue("4");
  await expect(page).toHaveURL(/#how-the-calculator-works$/);
  await page.goto("/tools/digital-signage-bandwidth-calculator/");
  await expect(
    page.getByLabel("Share available for signage"),
  ).toHaveAccessibleDescription(/percent/);
});
