import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // These tests cover product behavior after the visitor chooses no analytics.
  await page.addInitScript(() =>
    localStorage.setItem("tilecast-website-analytics", "denied"),
  );
  await page.route("https://www.clarity.ms/**", (route) => route.abort());
});

test("mobile menu has accessible states, touch targets and native dismissal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/features/");
  const button = page.getByRole("button", { name: "Navigation menu" });
  const menu = page.locator("#tilecast-home-menu");
  const nav = page.getByRole("navigation", { name: "Mobile navigation" });

  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeHidden();
  const bounds = await button.boundingBox();
  expect(bounds!.width).toBeGreaterThanOrEqual(44);
  expect(bounds!.height).toBeGreaterThanOrEqual(44);

  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(nav).toBeVisible();
  await expect(button.locator(".menu-close-icon")).toBeVisible();
  await expect(nav.getByRole("link", { name: "Features" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  for (const link of await nav.getByRole("link").all()) {
    const rect = await link.boundingBox();
    expect(rect!.height).toBeGreaterThanOrEqual(44);
  }

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(button).toBeFocused();

  await button.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(5, 700);
  await expect(menu).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");

  await button.click();
  await nav.getByRole("link", { name: "Docs", exact: true }).click();
  await expect(page).toHaveURL(/\/getting-started\/$/);
});

for (const theme of ["light", "dark"] as const) {
  test(`mobile menu is elevated above the page in ${theme} mode`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/features/");
    const menu = page.locator("#tilecast-home-menu");
    const button = page.getByRole("button", { name: "Navigation menu" });
    await button.click();
    await expect(menu).toHaveCSS("opacity", "1");
    await expect(menu).not.toHaveCSS("box-shadow", "none");
    await expect(menu).toHaveCSS("border-top-width", "1px");
    await expect
      .poll(() =>
        menu.evaluate(
          (element) => getComputedStyle(element, "::backdrop").opacity,
        ),
      )
      .toBe("1");
    const backdrop = await menu.evaluate((element) => {
      const style = getComputedStyle(element, "::backdrop");
      return {
        background: style.backgroundColor,
        pointer: style.pointerEvents,
      };
    });
    expect(backdrop.background).toBe("rgba(0, 0, 0, 0.2)");
    expect(backdrop.pointer).toBe("none");
    await button.click();
    await expect(menu).toBeHidden();
  });
}

test("mobile menu animates on entry and exit unless reduced motion is requested", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/features/");
  const menu = page.locator("#tilecast-home-menu");
  const button = page.getByRole("button", { name: "Navigation menu" });
  await menu.evaluate((element) => {
    element.addEventListener("transitionrun", (event) => {
      if (
        event.target !== element ||
        event.propertyName !== "opacity" ||
        event.pseudoElement
      )
        return;
      element.dataset.motion = element.matches(":popover-open")
        ? "opening"
        : "closing";
    });
  });
  await button.click();
  await expect(menu).toHaveAttribute("data-motion", "opening");
  await expect(menu).toHaveCSS("opacity", "1");
  // The exit transition keeps the menu in the top layer through the CSS
  // overlay property. A browser without it, such as WebKit, closes the menu
  // at once.
  const animatesExit = await page.evaluate(() =>
    CSS.supports("overlay", "auto"),
  );
  await button.click();
  if (animatesExit) {
    await expect(menu).toHaveAttribute("data-motion", "closing");
  }
  await expect(menu).toBeHidden();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await button.click();
  await expect(menu).toHaveCSS("transition-duration", "0s");
  await expect(menu).toHaveCSS("transform", "none");
  await expect(menu).toHaveCSS("opacity", "1");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("navigation fits narrow screens and closes when switching to desktop", async ({
  page,
}) => {
  await page.goto("/");
  const button = page.getByRole("button", { name: "Navigation menu" });
  const desktop = page.getByRole("navigation", { name: "Main navigation" });
  for (const width of [320, 390, 768, 895, 896, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    if (width < 896) {
      await expect(button).toBeVisible();
      await expect(desktop).toBeHidden();
    } else {
      await expect(button).toBeHidden();
      await expect(desktop).toBeVisible();
    }
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
      `viewport ${width}px`,
    ).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await button.click();
  const menu = page.locator("#tilecast-home-menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("link", { name: "News" }).focus();
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(menu).toBeHidden();
  // The mobile trigger is intentionally hidden at desktop widths.
  await expect(
    page.getByRole("button", { name: "Navigation menu", includeHidden: true }),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(desktop.getByRole("link", { name: "News" })).toBeFocused();
});

test("Features groups the public directories and Guides stays in the footer", async ({
  page,
}) => {
  await page.goto("/features/");
  const main = page.getByRole("navigation", { name: "Main navigation" });
  const features = main.getByRole("button", { name: "Features" });
  const featuresMenu = page.locator("#tilecast-features-menu");

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(main.getByRole("link")).toHaveText(["Docs", "News", "Download"]);
  await expect(features).toHaveAttribute("aria-expanded", "false");
  await features.focus();
  await page.keyboard.press("Enter");
  await expect(features).toHaveAttribute("aria-expanded", "true");
  await expect(featuresMenu.getByRole("link")).toHaveText([
    "All features",
    "Widgets",
    "Plugins",
    "Try the demo",
  ]);
  await page.keyboard.press("Tab");
  await expect(
    featuresMenu.getByRole("link", { name: "All features" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(featuresMenu).toBeHidden();
  await expect(features).toHaveAttribute("aria-expanded", "false");

  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByRole("button", { name: "Navigation menu" }).click();
  await expect(
    page
      .getByRole("navigation", { name: "Mobile navigation" })
      .getByRole("link"),
  ).toHaveText([
    "Features",
    "Widgets",
    "Plugins",
    "Try the demo",
    "Docs",
    "News",
    "Download",
  ]);
  await page.keyboard.press("Escape");

  const footer = page.locator(".product-footer");
  await expect(footer.getByRole("link", { name: "Guides" })).toHaveAttribute(
    "href",
    "/guides/",
  );
  for (const [name, path] of [
    [/Browse plugins/i, "/plugins/"],
    [/Browse Widgets/i, "/widgets/"],
  ] as const) {
    const card = page.locator("main").getByRole("link", { name });
    await expect(card).toBeVisible();
    expect(
      await card.evaluate(
        (link: HTMLAnchorElement) => new URL(link.href).pathname,
      ),
    ).toBe(path);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [path, name, value] of [
    ["/plugins/", "Plugins", "page"],
    ["/widgets/", "Widgets", "page"],
    ["/plugins/emergency_alerts/", "Plugins", "location"],
    ["/widgets/clock/", "Widgets", "location"],
  ] as const) {
    await page.goto(path);
    await expect(features).toHaveAttribute("aria-current", "true");
    await features.click();
    await expect(featuresMenu.getByRole("link", { name })).toHaveAttribute(
      "aria-current",
      value,
    );
  }
});

test("reduced motion preserves button geometry while pressed", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const action = page.locator(".home-hero-cta.primary");
  const before = await action.boundingBox();
  expect(before).not.toBeNull();
  await action.hover();
  await page.mouse.down();
  try {
    expect(await action.boundingBox()).toEqual(before);
  } finally {
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
});
