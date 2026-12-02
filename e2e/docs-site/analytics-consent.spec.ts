import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/cdn-cgi/trace", (route) =>
    route.fulfill({ contentType: "text/plain", body: "loc=DE\n" }),
  );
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
    await expect(page.locator("[data-analytics-choice]")).toBeVisible();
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
  await expect(page.locator("[data-analytics-choice]")).toBeHidden();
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
  await expect(page.locator("[data-analytics-choice]")).toBeHidden();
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

test("US traffic analytics starts by default without the popup or session replay", async ({
  page,
}) => {
  await page.route("**/cdn-cgi/trace", (route) =>
    route.fulfill({ contentType: "text/plain", body: "loc=US\n" }),
  );
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/clarity\.ms|googletagmanager\.com/.test(request.url()))
      requests.push(request.url());
  });
  await page.goto("/");
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toContain("googletagmanager.com");
  await expect(page.locator("[data-analytics-choice]")).toBeHidden();
  await page.goto("/privacy/");
  await expect(
    page.getByText("Traffic analytics on; session recordings off"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Decline analytics" }).click();
  await expect(page.getByText("Analytics off", { exact: true })).toBeVisible();
  requests.length = 0;
  await page.goto("/");
  await expect(page.locator("[data-analytics-choice]")).toBeHidden();
  expect(requests).toEqual([]);
});

test("unavailable country lookup falls back to consent", async ({ page }) => {
  await page.route("**/cdn-cgi/trace", (route) => route.abort());
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Allow analytics" }),
  ).toBeVisible();
});

test("global privacy control suppresses analytics even with a stored opt-in", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "globalPrivacyControl", { value: true });
    localStorage.setItem("tilecast-website-analytics", "allowed");
  });
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/clarity\.ms|googletagmanager\.com/.test(request.url()))
      requests.push(request.url());
  });
  await page.goto("/privacy/");
  await expect(
    page.getByText("Analytics off (Global Privacy Control)"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Allow analytics" }),
  ).toBeDisabled();
  expect(requests).toEqual([]);
});
