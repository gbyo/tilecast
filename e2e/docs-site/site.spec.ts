import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // These tests cover product behavior after the visitor chooses no analytics.
  await page.addInitScript(() =>
    localStorage.setItem("tilecast-website-analytics", "denied"),
  );
  await page.route("https://www.clarity.ms/**", (route) => route.abort());
  await page.route("https://www.googletagmanager.com/**", (route) =>
    route.abort(),
  );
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
      "/news/archive/",
      "/news/signage-without-strings/",
      "/download/",
      "/plugins/",
      "/plugins/emergency_alerts/",
      "/widgets/",
      "/widgets/clock/",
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

  test(`News uses the website layout and preserves documentation navigation (${theme})`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/news/");
    await expect(
      page.getByRole("heading", { name: "News", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".news-list > li").first()).toHaveClass(
      /news-featured/,
    );
    await expect(page.locator(".news-list .news-featured")).toHaveCount(1);
    await expect(page.locator(".news-lead-list > li")).toHaveCount(1);
    await expect(page.locator(".news-index .news-section-nav")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Latest stories", exact: true }),
    ).toBeVisible();
    const columns = await page
      .locator(".news-index .news-grid")
      .first()
      .evaluate(
        (grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length,
      );
    const viewport = page.viewportSize()!.width;
    expect(columns).toBe(viewport >= 1024 ? 3 : viewport >= 672 ? 2 : 1);
    await expect(page.locator("nav.sidebar")).toHaveCount(0);
    await expect(page.locator(".product-footer")).toBeVisible();
    await page.getByRole("link", { name: "Browse all news" }).click();
    await expect(
      page.getByRole("heading", { name: "News archive", exact: true }),
    ).toBeVisible();
    const categories = page.getByRole("navigation", {
      name: "News categories",
    });
    await categories
      .getByRole("link", { name: "Releases", exact: true })
      .click();
    await expect(page).toHaveURL(/category=release/);
    await expect(
      page
        .locator('.news-archive-entry[data-category="release"]:visible')
        .first(),
    ).toBeVisible();
    await expect(
      page.locator(
        '.news-archive-entry:not([data-category="release"]):visible',
      ),
    ).toHaveCount(0);
    await categories.getByRole("link", { name: "All", exact: true }).click();
    await expect(
      page
        .locator('.news-archive-entry:not([data-category="release"]):visible')
        .first(),
    ).toBeVisible();
    await page
      .getByRole("searchbox", { name: "Search news" })
      .fill("signage without strings");
    await expect(page.locator(".news-archive-entry:visible")).toHaveCount(1);
    await page
      .locator('.news-list a[href="/news/signage-without-strings/"]')
      .click();
    await expect(
      page.getByRole("heading", {
        name: "Signage without strings.",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator(".news-article .news-standfirst")).toBeVisible();
    await expect(page.locator(".news-article-intro time")).toHaveAttribute(
      "datetime",
      "2026-11-29T00:00:00.000Z",
    );
    await expect(
      page.locator("nav.sidebar, .right-sidebar-container"),
    ).toHaveCount(0);
    await expect(page.locator(".product-footer")).toBeVisible();
    const text = page.locator(".news-story > p").first();
    expect((await text.boundingBox())!.width).toBeLessThanOrEqual(43 * 16 + 1);
    const nav =
      info.project.name === "mobile"
        ? page.getByRole("navigation", { name: "Mobile navigation" })
        : page.getByRole("navigation", {
            name: "Main navigation",
            exact: true,
          });
    if (info.project.name === "mobile")
      await page.getByRole("button", { name: "Navigation menu" }).click();
    await expect(
      nav.getByRole("link", { name: "News", exact: true }),
    ).toHaveAttribute("aria-current", "location");
    await nav.getByRole("link", { name: "Docs", exact: true }).click();
    await expect(page.locator("nav.sidebar")).toBeAttached();
    await expect(page.locator("html")).toHaveAttribute("data-has-sidebar", "");
  });

  test(`News articles have generous vertical reading space (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/news/where-tilecast-could-run/");
    const gaps = await page.evaluate(() => {
      const gapBetween = (before: Element, after: Element) =>
        after.getBoundingClientRect().top -
        before.getBoundingClientRect().bottom;
      const gap = (selector: string) => {
        const element = document.querySelector(selector)!;
        return gapBetween(element.previousElementSibling!, element);
      };
      const heading = "h2, .sl-heading-wrapper.level-h2";
      return {
        title: gapBetween(
          document.querySelector(".news-article-heading h1")!,
          document.querySelector(".news-standfirst")!,
        ),
        metadata: gap(".news-article-intro .news-metadata"),
        contents: gap(".news-contents"),
        story: gap(".news-story"),
        paragraph: gap(".news-story > p + p"),
        section: gap(`.news-story > p + :is(${heading})`),
        afterHeading: gap(`.news-story > :is(${heading}) + p`),
        aside: gap(".news-story > .starlight-aside"),
      };
    });
    expect(gaps.title).toBeCloseTo(12, 0);
    expect(gaps.metadata).toBeGreaterThanOrEqual(24);
    expect(gaps.contents).toBeGreaterThanOrEqual(48);
    expect(gaps.story).toBeGreaterThanOrEqual(48);
    expect(gaps.paragraph).toBeGreaterThanOrEqual(24);
    expect(gaps.section).toBeGreaterThanOrEqual(
      page.viewportSize()!.width >= 1280 ? 64 : 48,
    );
    expect(gaps.afterHeading).toBeGreaterThanOrEqual(20);
    expect(gaps.aside).toBeGreaterThanOrEqual(24);
    await expect(
      page.locator(".news-story > .starlight-aside").first(),
    ).toHaveCSS("border-radius", "0px");
  });

  test(`documentation callouts retain native Starlight corners (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/installation/");
    const caution = page.locator(".starlight-aside--caution").first();
    await expect(caution).toBeVisible();
    await expect(caution).toHaveCSS("border-radius", "0px");
    await expect(caution).toHaveCSS("border-inline-start-width", "4px");
  });

  test(`Managed platform tables retain native Starlight styling (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    for (const path of [
      "/setup/installation-methods/",
      "/administration/managed/",
    ]) {
      await page.goto(path);
      const table = page.locator("table").filter({
        has: page.locator("thead th").filter({ hasText: /^Operating system$/ }),
      });
      await expect(table).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      // Starlight's native header padding is zero at the outside edges;
      // shading those cells makes their text look clipped against the edge.
      for (const header of await table.locator("th").all()) {
        await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      }
      expect(
        await table.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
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

test("custom product headings use natural font spacing", async ({ page }) => {
  await page.goto("/");
  for (const name of [
    "How Tilecast works",
    "Where to start",
    "Open source. Self-hosted.",
  ]) {
    await expect(page.getByRole("heading", { name, exact: true })).toHaveCSS(
      "letter-spacing",
      "normal",
    );
  }

  await page.goto("/setup/");
  await expect(page.locator("[data-question]:visible h2")).toHaveCSS(
    "letter-spacing",
    "normal",
  );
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

test("advisor offers both installation methods and changes the guide when the answer changes", async ({
  page,
}) => {
  await page.goto(
    "/setup/#players=same&studio=no&network=flat&host=yes&platform=android",
  );
  const advisor = page.locator("[data-advisor]");
  const question = advisor.locator("[data-question=serverMethod]");
  await expect(question).toBeVisible();
  const early =
    (await advisor.getAttribute("data-managed-early-access")) === "true";
  const enabled = (await advisor.getAttribute("data-managed")) === "true";
  await question.getByLabel(/Tilecast Container/).check();
  await advisor.locator("[data-continue]").click();
  // The saved Player answer remains in memory, but the wizard revisits that step.
  await expect(advisor.locator("[data-question=platform]")).toBeVisible();
  await advisor.locator("[data-continue]").click();
  const result = advisor.locator("[data-result]");
  await expect(
    result.getByRole("link", {
      name: "Start here · Install Tilecast Container",
    }),
  ).toHaveAttribute("href", "/installation/");
  await expect(
    result.getByRole("link", {
      name: "Install Tilecast Container",
      exact: true,
    }),
  ).toHaveAttribute("href", "/installation/");
  await result
    .getByText("Review or change your answers", { exact: true })
    .click();
  await result
    .getByRole("button", {
      name: "Change answer: How do you want to run Tilecast Server?",
    })
    .click();
  await expect(question).toBeVisible();
  await question.getByLabel(/Tilecast Managed/).check();
  await advisor.locator("[data-continue]").click();
  await advisor.locator("[data-continue]").click();
  if (early || enabled) {
    await expect(
      result.getByRole("link", {
        name: "Install Tilecast Managed",
        exact: true,
      }),
    ).toHaveAttribute(
      "href",
      "/administration/managed/#install-tilecast-managed",
    );
    await expect(
      result.getByRole("link", { name: "Set up Tilecast on a local network" }),
    ).toHaveAttribute(
      "href",
      "/administration/system/#network-setup-on-tilecast-managed",
    );
  } else {
    await expect(
      result.getByRole("link", {
        name: "Install Tilecast Container",
        exact: true,
      }),
    ).toBeVisible();
  }
});

// The product tour's behavior is covered in product-tour.spec.ts.
test("download center exposes direct packages and native channel tabs", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto("/download/");
  await expect(
    page.getByRole("heading", { name: "Download Tilecast", exact: true }),
  ).toBeVisible();
  const stable = page.getByRole("tab", { name: "Stable", exact: true });
  await expect(stable).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("link", { name: "Download Android APK" }),
  ).toHaveAttribute(
    "href",
    /github\.com\/gbyo\/tilecast\/releases\/download\/v[\d.]+\/tilecast-player\.apk$/,
  );
  await expect(
    page.getByRole("link", { name: "Download Linux ARM64" }),
  ).toHaveAttribute("href", /-aarch64\.tar\.zst$/);
  await expect(
    page.getByRole("link", { name: "Download Windows x64" }),
  ).toHaveAttribute("href", /-x86_64\.msix$/);
  await page.getByText("Verify downloads", { exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Download SHA256SUMS" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Beta", exact: true }).click();
  await expect(page.getByRole("tabpanel")).toContainText(
    "There is no published Beta newer",
  );
  expect(
    requests.some((url) => url.startsWith("https://api.github.com/")),
  ).toBe(false);
});
