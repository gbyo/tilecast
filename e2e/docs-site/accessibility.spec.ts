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

for (const theme of ["light", "dark"] as const) {
  test(`installation, news and directory pages pass axe (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    for (const path of pages) {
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
        path,
      ).toEqual([]);
    }
  });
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
