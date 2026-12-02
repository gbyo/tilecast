import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("https://www.clarity.ms/**", (route) => route.abort());
  await page.route("https://www.googletagmanager.com/**", (route) =>
    route.abort(),
  );
});

test("analytics waits for consent and can be declined again", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/clarity\.ms|googletagmanager\.com/.test(request.url()))
      requests.push(request.url());
  });
  for (const path of ["/", "/features/", "/getting-started/", "/news/"]) {
    await page.goto(path);
    await expect(page.locator("[data-analytics-choice]")).toHaveCount(0);
    expect(requests).toEqual([]);
  }
  await page.goto("/privacy/");
  await expect(
    page.getByRole("button", { name: "Allow analytics" }),
  ).toBeVisible();
  expect(requests).toEqual([]);
  await page.getByRole("button", { name: "Allow analytics" }).click();
  await expect.poll(() => requests.length).toBe(2);
  requests.length = 0;
  await page.goto("/");
  await expect(page.locator("[data-analytics-choice]")).toHaveCount(0);
  await expect.poll(() => requests.length).toBe(2);
  requests.length = 0;
  await page.goto("/setup/?players=same");
  await expect(page.locator("[data-advisor] [data-app]")).toBeVisible();
  expect(requests).toEqual([]);
  await page.goto("/privacy/");
  await expect(
    page.getByText("Analytics allowed", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Decline analytics" }).click();
  await expect(page.getByText("Analytics off", { exact: true })).toBeVisible();
  requests.length = 0;
  await page.goto("/");
  await expect(page.locator("h1").first()).toBeVisible();
  expect(requests).toEqual([]);
  await expect(page.locator("[data-analytics-choice]")).toHaveCount(0);
});

test("privacy preferences fade in unless reduced motion is requested", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/privacy/");
  const panel = page.locator("[data-analytics-choice]");
  await expect(panel).toBeVisible();
  await expect(panel).not.toHaveCSS("animation-name", "none");
  await expect(panel).toHaveCSS("animation-duration", "0.18s");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(panel).toHaveCSS("animation-name", "none");
  await expect(panel).toHaveCSS("opacity", "1");
});
