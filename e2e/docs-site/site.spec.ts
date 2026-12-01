import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("https://www.clarity.ms/**", (route) => route.abort());
});

for (const theme of ["light", "dark"] as const) {
  test(`product pages fit the viewport (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    for (const path of [
      "/",
      "/features/",
      "/setup/",
      "/guides/",
      "/news/",
      "/download/",
    ]) {
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1,
        ),
        path,
      ).toBe(true);
    }
  });
}

test("homepage navigation and logo remain aligned", async ({ page }, info) => {
  await page.goto("/");
  const logo = page.locator(".home-brand .site-title");
  await expect(logo).toBeVisible();
  const before = await logo.boundingBox();
  const row = await page.locator(".home-header").boundingBox();
  const header = await page.locator("header").first().boundingBox();
  expect(before).not.toBeNull();
  expect(row).not.toBeNull();
  expect(header).not.toBeNull();
  expect(
    Math.abs(row!.y + row!.height / 2 - header!.y - header!.height / 2),
  ).toBeLessThan(2);
  if (info.project.name !== "mobile") {
    await logo.hover();
    expect(await logo.boundingBox()).toEqual(before);
    const nav = await page.locator(".home-nav").boundingBox();
    expect(
      Math.abs(nav!.y + nav!.height / 2 - row!.y - row!.height / 2),
    ).toBeLessThan(2);
  } else {
    await page.getByRole("button", { name: "Navigation menu" }).click();
    await expect(
      page.getByRole("navigation", { name: "Mobile navigation" }),
    ).toBeVisible();
  }
});

test("advisor does not load analytics or send answers in query strings", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto("/setup/?players=same");
  await expect(page.locator("[data-advisor] [data-app]")).toBeVisible();
  await expect.poll(() => new URL(page.url()).search).toBe("");
  await expect.poll(() => new URL(page.url()).hash).toContain("players=same");
  const question = page.locator("[data-question]:visible");
  await question.locator("input[type=radio]").first().check();
  await expect.poll(() => new URL(page.url()).hash).toContain("studio=");
  expect(requests.some((url) => url.includes("clarity.ms"))).toBe(false);
  await page.reload();
  await expect(page.locator("[data-question]:visible")).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
});

test("product tour supports manual and keyboard navigation", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const tour = page.locator("[data-tour]");
  const tabs = tour.getByRole("tab");
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(
    tour.getByRole("button", { name: "Play product tour" }),
  ).toBeVisible();
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(tour.getByRole("tabpanel")).toHaveCount(1);
  await expect(tour.getByRole("tabpanel")).toContainText("Arrange media");
  await tabs.nth(1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(2)).toBeFocused();
  await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(tour.getByRole("tabpanel")).toContainText("Choose what plays");
  await page.keyboard.press("End");
  await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
  await expect(tour.getByRole("tabpanel")).toContainText("connected screens");
});

test("product tour has a pause control", async ({ page }) => {
  await page.goto("/");
  const tour = page.locator("[data-tour]");
  await tour.getByRole("button", { name: "Pause product tour" }).click();
  await expect(
    tour.getByRole("button", { name: "Play product tour" }),
  ).toBeVisible();
  await tour.getByRole("button", { name: "Play product tour" }).click();
  await expect(
    tour.getByRole("button", { name: "Pause product tour" }),
  ).toBeVisible();
});

test("download center exposes direct packages and native channel tabs", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto("/download/");
  await expect(page.getByRole("heading", { name: "Download Tilecast", exact: true })).toBeVisible();
  const stable = page.getByRole("tab", { name: "Stable", exact: true });
  await expect(stable).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("link", { name: "Download Android APK" })).toHaveAttribute("href", /github\.com\/gbyo\/tilecast\/releases\/download\/v[\d.]+\/tilecast-player\.apk$/);
  await expect(page.getByRole("link", { name: "Download Linux ARM64" })).toHaveAttribute("href", /-aarch64\.tar\.zst$/);
  await expect(page.getByRole("link", { name: "Download Windows x64" })).toHaveAttribute("href", /-x86_64\.msix$/);
  await page.getByText("Verify downloads", { exact: true }).click();
  await expect(page.getByRole("link", { name: "Download SHA256SUMS" })).toBeVisible();
  await page.getByRole("tab", { name: "Beta", exact: true }).click();
  await expect(page.getByRole("tabpanel")).toContainText("There is no published Beta newer");
  expect(requests.some((url) => url.startsWith("https://api.github.com/"))).toBe(false);
});
