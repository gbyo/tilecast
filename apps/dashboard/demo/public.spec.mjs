import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

// No routing or request interception in the test harness. A page listener
// alone cannot see every request made by a Service Worker.
let server,
  traffic = "";
test.beforeAll(async () => {
  server = spawn("python3", [
    "-u",
    "-m",
    "http.server",
    "4197",
    "--bind",
    "127.0.0.1",
    "--directory",
    "../docs/dist",
  ]);
  server.stderr.on("data", (data) => (traffic += String(data)));
  await new Promise((resolve, reject) => {
    server.stdout.once("data", resolve);
    server.once("exit", reject);
  });
});
test.afterAll(() => {
  server.kill();
  expect(traffic).not.toMatch(
    /"(?:POST|PATCH|PUT|DELETE) |"GET \/api\/|visitor-private/,
  );
});
let external = [];
test.afterEach(() => {
  expect(external).toEqual([]);
});
test.beforeEach(async ({ page, baseURL }) => {
  external = [];
  page.on("request", (r) => {
    if (/^https?:/.test(r.url()) && !r.url().startsWith(baseURL + "/"))
      external.push(r.url());
  });
  page.on("pageerror", (err) => {
    // WebKit defers resize callbacks when a dialog is laid out again in one frame.
    if (
      err.message !==
      "ResizeObserver loop completed with undelivered notifications."
    )
      external.push(err.message);
  });
  page.on("websocket", (socket) => external.push(socket.url()));
  page.setDefaultTimeout(9000);
  await page.goto("/demo/");
  await expect(page.getByText("Interactive demo")).toBeVisible();
  expect(external).toEqual([]);
});
// Wait until the start page has its data. `networkidle` fires once for a
// document, and Firefox can report it before the app asks for the Playlists.
// A request that is open when its document goes away reaches Pages.
const settled = async (page) => {
  await expect(
    page.getByText("Around Campus", { exact: true }).first(),
  ).toBeVisible();
  // A resource entry exists only after its response ends.
  await page.waitForFunction(() =>
    performance
      .getEntriesByType("resource")
      .some((entry) => entry.name.endsWith("/api/v1/package-playlists")),
  );
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const open = async (page, route) => {
  await page.goto("/demo/#/" + route);
};
const api = (page, path, method = "GET", body) =>
  page.evaluate(
    async ({ path, method, body }) => {
      const response = await fetch("/api/v1/" + path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: JSON.stringify(body),
      });
      return { status: response.status, ...(await response.json()) };
    },
    { path, method, body },
  );

test("scope, navigation, privacy, and narrow layout", async ({ page }) => {
  const root = "/managed-tuf/metadata/1.root.json";
  if (existsSync("../docs/dist" + root)) {
    const response = await page.request.get(root);
    expect(await response.body()).toEqual(
      readFileSync("../supervisor/internal/release/trust/root.json"),
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      async () => (await navigator.serviceWorker.ready).scope,
    ),
  ).toBe("http://127.0.0.1:4197/demo/");
  await open(page, "playlists/de300005-0000-4000-8000-000000000105");
  await expect(button(page, "Add content")).toBeVisible();
  await page.reload();
  await expect(button(page, "Add content")).toBeVisible();
  expect(
    (await api(page, "auth/login", "POST", { username: "visitor-private" }))
      .status,
  ).toBe(501);
  expect((await api(page, "unknown")).error.code).toBe("demo_unsupported");
  await open(page, "login");
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  await expect(page.getByText("Interactive demo")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("link", { name: "Install Tilecast" }).click();
  await expect(page).toHaveURL(/\/setup\/installation-methods\/$/);
  expect(
    await page.evaluate(() => navigator.serviceWorker.controller),
  ).toBeNull();
});

test("clientless navigation cannot fetch an unlisted demo path", async ({
  context,
}) => {
  // The worker answers with its own 404. The traffic check in afterAll
  // proves that the request never reached Pages.
  const tab = await context.newPage();
  try {
    const response = await tab.goto("/demo/visitor-private");
    expect(response.status()).toBe(404);
    expect(await response.headerValue("x-tilecast-demo")).toBe(
      "blocked-navigation",
    );
    await expect(tab.locator("body")).toHaveText(
      "Not part of the Tilecast demo.",
    );
  } finally {
    await tab.close();
  }
});

test("a page that is leaving cannot reach the server", async ({ page }) => {
  // MSW posts CLIENT_CLOSE as a page unloads and then stops mocking for it,
  // while the old document can still send requests.
  const outcome = await page.evaluate(async () => {
    const worker = navigator.serviceWorker;
    const closed = new Promise((resolve) =>
      worker.addEventListener("message", ({ data }) => {
        if (data?.type === "CLIENT_CLOSED") resolve();
      }),
    );
    worker.controller.postMessage("CLIENT_CLOSE");
    await closed;
    return fetch("/api/v1/visitor-private", {
      method: "POST",
      body: "visitor-private",
    }).then((response) => response.status);
  });
  // The worker refuses it, and afterAll checks that Pages never saw it.
  expect(outcome).toBe(503);
});

test("upload, publish, assign, interrupt, resume, reload and reset", async ({
  page,
  browser,
}) => {
  await open(page, "assets");
  await expect(page.getByText("Colored Pencils").first()).toBeVisible();
  await expect(button(page, "Upload assets")).toBeEnabled();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "visitor-private.png",
      mimeType: "image/png",
      buffer: readFileSync("icons/favicon.png"),
    });
  await expect
    .poll(
      async () => (await api(page, "assets?search=visitor-private")).data.total,
    )
    .toBe(1);
  await open(page, "playlists?create=1");
  const create = page.getByRole("dialog", { name: "Create playlist" });
  await create.getByLabel("Name", { exact: true }).fill("Visitor playlist");
  await button(create, "Create playlist").click();
  await button(page, "Add content").click();
  const picker = page.getByRole("dialog", { name: "Choose content" });
  await picker.getByRole("checkbox", { name: /visitor-private/ }).check();
  await button(picker, "Add to playlist (1)").click();
  await button(page, "Publish").click();
  await expect(page.getByText("Published", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Fleet", exact: true }).click();
  await expect(page.getByText("Ninety Six High School").first()).toBeVisible();
  await button(page, "Add simulated screen").click();
  await button(page, "Choose default").click();
  const dialog = page.getByRole("dialog", { name: "Choose default content" });
  await dialog.getByRole("button", { name: /Visitor playlist/ }).click();
  await button(dialog, "Set default").click();
  const display = page.getByTestId("simulated-display");
  await expect(display).toContainText("Visitor playlist");
  const image = display.locator("img").first();
  await expect
    .poll(() => image.evaluate((img) => img.naturalWidth))
    .toBeGreaterThan(0);
  const src = await image.getAttribute("src");
  await button(page, "Present").click();
  await button(page, "Choose playlist").click();
  const choose = page.getByRole("dialog", { name: "Choose playlist" });
  await choose.getByRole("button", { name: /Around Campus/ }).click();
  await button(choose, "Use playlist").click();
  await button(page, "Show now").click();
  await expect(display).toContainText("Around Campus");
  await expect(image).not.toHaveAttribute("src", src);
  await button(page, "Stop presentation").click();
  await expect(image).toHaveAttribute("src", src);
  await page.reload();
  await expect(image).toHaveAttribute("src", src);
  const other = await browser.newPage();
  await other.goto("http://127.0.0.1:4197/demo/");
  await expect(other.getByText("Interactive demo")).toBeVisible();
  expect((await api(other, "assets?search=visitor-private")).data.total).toBe(
    0,
  );
  await other.close();
  // Let Astro finish loading its lazy islands before leaving the docs page.
  // Firefox can reject a dynamic import when its document is replaced.
  await page.goto("/installation/", { waitUntil: "networkidle" });
  await page.evaluate(() => localStorage.setItem("docs-pref", "keep"));
  await page.goto("/demo/");
  await expect(
    page.getByText("Visitor playlist", { exact: true }).first(),
  ).toBeVisible();
  await button(page, "Reset demo").click();
  const dlg = page.getByRole("alertdialog");
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByText("Visitor playlist", { exact: true }).first(),
  ).toBeVisible();
  await button(page, "Reset demo").click();
  await dlg.getByRole("button", { name: "Reset demo", exact: true }).click();
  await expect(page.getByText("Visitor playlist", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByText("Around Campus", { exact: true }).first(),
  ).toBeVisible();
  expect((await api(page, "assets?search=visitor-private")).data.total).toBe(0);
  await page.goto("/installation/", { waitUntil: "networkidle" });
  expect(await page.evaluate(() => localStorage.getItem("docs-pref"))).toBe(
    "keep",
  );
});

test("tap action and interactive preview", async ({ page, context }) => {
  const { items } = (await api(page, "layouts")).data;
  const id = (name) => items.find((layout) => layout.name === name).id;
  await open(page, "layouts/" + id("Game Night"));
  await button(page, "Layers").click();
  await button(page, "Details").click();
  await page.keyboard.press("Escape");
  await button(page, "When tapped Do nothing").click();
  await page.getByRole("combobox", { name: "Action", exact: true }).click();
  await page.getByRole("option", { name: "Open a Layout" }).click();
  await page.getByRole("combobox", { name: "Layout", exact: true }).click();
  await page.getByRole("option", { name: "Front Office Welcome" }).click();
  await page
    .getByRole("textbox", { name: "Label", exact: true })
    .fill("Visitor information");
  const opened = context.waitForEvent("page");
  await button(page, "Preview").click();
  const preview = await opened;
  // The Player's touch layer is above the controls and resolves a tap by its
  // position. A page that just opened ignores taps for 300 ms.
  const tap = async (name) => {
    await expect(button(preview, name)).toBeVisible();
    await preview.waitForTimeout(400);
    await button(preview, name).click({ force: true });
  };
  await tap("Visitor information");
  await expect(preview.getByText("Showing Front Office Welcome")).toBeVisible();
  await tap("Home");
  await expect(button(preview, "Visitor information")).toBeVisible();
  expect(
    (await api(page, "layouts/" + id("Front Office Welcome"))).data.usage
      .linkedFrom,
  ).toEqual([{ id: id("Game Night"), name: "Game Night" }]);
});

test("Layout draft and schedule editor", async ({ page }) => {
  await open(page, "layouts");
  await button(page, "Create layout").click();
  const layout = page.getByRole("dialog", { name: "Create layout" });
  await layout.getByLabel("Name", { exact: false }).fill("Browser layout");
  await layout.getByRole("radio", { name: /Announcement/ }).click();
  await button(layout, "Create layout").click();
  await button(page, "Layout settings").click();
  const width = page.getByRole("spinbutton", { name: "Width", exact: true });
  await width.fill("2000");
  await width.blur();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await button(page, "Layout settings").click();
  await expect(width).toHaveValue("2000");
  await button(page, "Publish").click();
  await expect
    .poll(
      async () =>
        (await api(page, "layouts")).data.items.find(
          (l) => l.name === "Browser layout",
        )?.publishedRevision,
    )
    .toBe(1);
  await page.goto("/demo/");
  await open(page, "schedules/new");
  await page.getByLabel("Name", { exact: true }).fill("Browser schedule");
  await button(page, "Choose a Playlist or Layout").click();
  const picker = page.getByRole("dialog", { name: "Choose presentation" });
  await picker.getByRole("button", { name: /Around Campus/ }).click();
  await button(picker, "Use this presentation").click();
  await page.getByRole("combobox", { name: "Add targets" }).click();
  await page.getByRole("option", { name: /Cafeterias/ }).click();
  await page.keyboard.press("Escape");
  await button(page, "Create schedule").click();
  await expect(page).toHaveURL(/\/schedules\/[0-9a-f-]+$/);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
});

test("edit an existing Playlist and reject a stale second tab", async ({
  page,
  context,
}) => {
  const path = "playlists/de300005-0000-4000-8000-000000000105";
  await open(page, path);
  const other = await context.newPage();
  await other.goto("/demo/");
  await expect(other.getByText("Interactive demo")).toBeVisible();
  const seconds = page.getByLabel("Playlist image duration in seconds");
  await seconds.fill("17");
  await seconds.blur();
  await button(page, "Publish").click();
  await expect
    .poll(
      async () =>
        (await api(page, path + "?view=published")).data.items[0].durationMs,
    )
    .toBe(17000);
  expect(
    (await api(other, "playlists", "POST", { name: "stale" })).status,
  ).toBe(409);
  await other.reload();
  await expect(other.getByText("Interactive demo")).toBeVisible();
  expect((await api(other, path)).data.items[0].durationMs).toBe(17000);
  await other.close();
});
test("explain memory-only storage and missing workers", async ({ page }) => {
  // Let the current document's mocked requests finish before replacing it.
  // WebKit can reject in-flight Service Worker requests during navigation.
  // This test exercises storage fallback, not interruption of a request.
  await settled(page);
  await page.addInitScript(() =>
    Object.defineProperty(window, "indexedDB", { value: undefined }),
  );
  await page.reload();
  await expect(page.getByText(/Changes last until you reload/)).toBeVisible();
  expect(
    (await api(page, "playlists", "POST", { name: "temporary" })).status,
  ).toBe(201);
  await settled(page);
  await page.reload();
  await expect(page.getByText("Interactive demo")).toBeVisible();
  expect((await api(page, "playlists?search=temporary")).data.total).toBe(0);
  await settled(page);
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "serviceWorker", { value: undefined }),
  );
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("Allow service workers");
});
