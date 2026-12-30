import { expect, test, type Locator } from "@playwright/test";

/**
 * An island loses its `ssr` attribute before React finishes hydrating it, and
 * hydration clears text already in a controlled field. A click makes React
 * finish first, as it does when a reader clicks the field to type.
 */
async function search(main: Locator, text: string) {
  const field = main.getByLabel(/^Search/);
  await field.click();
  await field.fill(text);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("tilecast-website-analytics", "denied"),
  );
  await page.route("https://www.clarity.ms/**", (route) => route.abort());
});

test("plugins can be searched and filtered without changing the address", async ({
  page,
}) => {
  await page.goto("/plugins/");
  const main = page.locator("main");
  const card = (name: string) =>
    main.getByRole("link", { name: new RegExp(`^${name}`) });
  await page.locator("astro-island:not([ssr])").first().waitFor();

  await search(main, "square");
  await expect(card("Square Menu Board")).toBeVisible();
  await expect(card("Forms")).toHaveCount(0);
  await main.getByLabel(/^Search/).fill("");

  await main.getByRole("button", { name: "Workflow" }).click();
  await expect(card("Forms")).toBeVisible();
  await expect(card("Countdown Bar")).toHaveCount(0);
  await main.getByRole("button", { name: "All", exact: true }).click();

  await main.getByRole("combobox").click();
  await page.getByRole("option", { name: "Marketplace" }).click();
  await expect(card("Fleet Monitor")).toBeVisible();
  await expect(card("Forms")).toHaveCount(0);

  await main.getByLabel(/^Search/).fill("nothing has this name");
  await expect(main.getByRole("status")).toHaveText("0 plugins");
  expect(new URL(page.url()).search).toBe("");
});

test("Widgets can be searched, and lead to the plugin that adds them", async ({
  page,
}) => {
  await page.goto("/widgets/");
  await page.locator("astro-island:not([ssr])").first().waitFor();
  const main = page.locator("main");
  await search(main, "room sign");
  await main.getByRole("link", { name: /^Room Sign/ }).click();
  await expect(page).toHaveURL("/widgets/room_sign_room-sign/");
  await main.getByRole("link", { name: "View plugin" }).click();
  await expect(page).toHaveURL("/plugins/room_sign/");
  await main
    .getByRole("region", { name: "Widgets", exact: true })
    .getByRole("link", { name: "Room Sign" })
    .click();
  await expect(page).toHaveURL("/widgets/room_sign_room-sign/");
});

test("screenshots open and step through from the keyboard", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/plugins/emergency_alerts/");
  const shot = page
    .locator("main")
    .getByRole("button", { name: /^Enlarge screenshot/ })
    .first();
  await shot.scrollIntoViewIfNeeded();
  await page.locator("astro-island:not([ssr])").first().waitFor();
  await shot.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const picture = dialog.locator("img").first();
  const first = await picture.getAttribute("src");
  await page.keyboard.press("ArrowRight");
  await expect(dialog.locator("img").first()).not.toHaveAttribute(
    "src",
    first ?? "",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(shot).toBeFocused();
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("every listing and its install steps are there", async ({ page }) => {
    await page.goto("/plugins/");
    const main = page.locator("main");
    await expect(
      main.getByRole("link", { name: /^Fleet Monitor/ }),
    ).toBeVisible();
    // Controls that need a script are not offered.
    await expect(main.getByLabel(/^Search/)).toBeHidden();
    // Until React hydrates them they take no input, which it would clear.
    await expect(main.locator("[data-needs-script]")).toHaveAttribute(
      "inert",
      "",
    );

    await page.goto("/plugins/gbyo.fleet-monitor/");
    await expect(main.getByText("Review & install")).toBeVisible();
    await expect(
      main.getByRole("button", { name: "Copy package ID" }),
    ).toBeHidden();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/widgets/");
    await expect(main.getByLabel(/^Search/)).toBeHidden();
    await expect(
      main.locator("[data-needs-script]", { has: page.getByLabel(/^Search/) }),
    ).toHaveAttribute("inert", "");
    await expect(
      main.getByRole("button", { name: /^Integrations/ }),
    ).toBeHidden();
    const browser = main.locator("[data-widget-browser]");
    await expect(browser).toHaveCSS(
      "grid-template-columns",
      /^\d+(?:\.\d+)?px$/,
    );
    expect(
      await main.locator('a[href^="/widgets/"]').count(),
    ).toBeGreaterThanOrEqual(33);
    await main.getByRole("link", { name: /^Website/ }).click();
    await expect(page).toHaveURL("/widgets/website/");
    const status = main.getByRole("region", { name: "Get this Widget" });
    await expect(status.getByText("Optional", { exact: true })).toBeVisible();
    await expect(
      main.getByText(
        /Under Content, if the web address uses Data Source values/,
      ),
    ).toBeVisible();
  });
});
