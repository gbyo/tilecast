import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";
import { setupCode } from "./environment.mjs";
import {
  stubCloudflare,
  stubManaged,
  stubRecovery,
  type ManagedState,
} from "./managed";

// Accessibility of the Tilecast Managed journeys in Studio: first-run setup
// with a setup code, restore during setup, System overview, network,
// updates, backups, diagnostics, a running adoption, and a Supervisor that
// does not answer. axe-core checks WCAG 2.2 A and AA. The keyboard checks
// cover what axe cannot see: focus order into and out of dialogs, visible
// focus, and validation messages tied to their fields.

// The Owner session that first-run setup creates, reused by later tests.
const session = join(__dirname, "test-results/owner.json");
const languages = [
  "en",
  "es",
  "ru",
  "fr",
  "pt",
  "nl",
  "zh",
  "hi",
  "bn",
] as const;

const axe = (page: Page) =>
  new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
    "wcag22aa",
  ]);

async function settled(page: Page) {
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    // A control that was just enabled fades in from half opacity. axe
    // would measure the colors halfway through that transition, so wait
    // until a few frames pass with no finite animation running.
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    for (let quiet = 0; quiet < 3;) {
      await frame();
      const running = document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity);
      if (running.length === 0) quiet += 1;
      else {
        quiet = 0;
        await Promise.all(running.map((a) => a.finished.catch(() => null)));
      }
    }
  });
}

async function expectAccessible(page: Page, label: string) {
  await settled(page);
  const results = await axe(page).analyze();
  expect(
    results.violations.flatMap((v) =>
      v.nodes.map(
        (n) =>
          `${v.id} (${v.impact}) ${n.target.join(" ")}: ${n.any[0]?.message ?? n.failureSummary}\n  ${n.html}`,
      ),
    ),
    label,
  ).toEqual([]);
}

async function expectVisibleFocus(page: Page, label: string) {
  const visible = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return false;
    const style = getComputedStyle(element);
    return style.outlineStyle !== "none" || style.boxShadow !== "none";
  });
  expect(visible, `${label}: focus is visible`).toBe(true);
}

async function expectFits(page: Page, label: string) {
  const fits = await page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth + 1,
  );
  expect(fits, `${label}: no horizontal page scroll`).toBe(true);
}

test.describe.configure({ mode: "serial" });

test.describe("first run", () => {
  test("restore during setup is accessible", async ({ page }) => {
    await stubRecovery(page);
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Tilecast is installed" }),
    ).toBeVisible();
    await expectAccessible(page, "welcome with restore");
    await page
      .getByRole("button", { name: "Restore an existing installation" })
      .click();
    await page.getByLabel("Setup code").fill(setupCode);
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Where is the backup?" }),
    ).toBeVisible();
    await expectAccessible(page, "restore source");
    await page
      .getByRole("button", { name: /A backup archive on this computer/ })
      .click();
    await expect(
      page.getByRole("heading", { name: "Choose an archive" }),
    ).toBeVisible();
    await expectAccessible(page, "restore archive list");
    await page
      .getByRole("radiogroup", { name: "Archive" })
      .getByRole("radio")
      .first()
      .check();
    await page.getByRole("button", { name: "Next" }).click();
    await expect(
      page.getByRole("heading", { name: "Replace this installation?" }),
    ).toBeVisible();
    await expectAccessible(page, "restore confirmation");
    // The confirmation refuses anything but RESTORE and says why at the field.
    const confirm = page.getByLabel("Type RESTORE to confirm");
    await confirm.fill("restore");
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(
      page.getByText("Type RESTORE in capital letters."),
    ).toBeVisible();
    await expect(confirm).toHaveAttribute("aria-invalid", "true");
    await expectAccessible(page, "restore confirmation error");
  });

  test("setup with a setup code is accessible and keyboard operable", async ({
    page,
  }) => {
    await stubManaged(page, { connected: true });
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Tilecast is installed" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Get started" }),
    ).toBeFocused();
    await expectVisibleFocus(page, "welcome");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Secure your installation" }),
    ).toBeVisible();
    await expectAccessible(page, "setup code");

    const code = page.getByLabel("Setup code");
    await code.fill("WRNG-CODE-0000");
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("The setup code is not correct."),
    ).toBeVisible();
    await expect(code).toHaveAttribute("aria-invalid", "true");
    await expectAccessible(page, "setup code error");

    await code.fill(setupCode);
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Create your administrator account" }),
    ).toBeVisible();
    await expectAccessible(page, "account");
    await page.getByLabel("Your name").fill("Avery Owner");
    await page.getByLabel("Email or username").fill("owner");
    await page
      .getByLabel("Password", { exact: true })
      .fill("a long accessibility test password");
    await page.getByLabel("Confirm password").fill("a different password here");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText("Passwords do not match")).toBeVisible();
    await expect(page.getByLabel("Confirm password")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expectAccessible(page, "account error");
    await page
      .getByLabel("Confirm password")
      .fill("a long accessibility test password");
    await page.getByRole("button", { name: "Next" }).click();

    await expect(page.getByLabel("Organization name")).toBeVisible();
    await expectAccessible(page, "organization");
    await page
      .getByLabel("Organization name")
      .fill("Springfield Public Library");
    await page.getByRole("button", { name: "Create installation" }).click();
    await expect(page).toHaveURL(/\/welcome$/);
    await expect(
      page.getByText("Tilecast Supervisor", { exact: true }),
    ).toBeVisible();
    await expectAccessible(page, "system check");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(
      page.getByRole("radio", { name: /Only on this network/ }),
    ).toBeChecked();
    await page.getByRole("radio", { name: /Also away from this site/ }).click();
    await expect(
      page.getByRole("heading", { name: "Choose how staff reach Studio" }),
    ).toBeVisible();
    await expectAccessible(page, "network remote access");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expectAccessible(page, "network");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("radio", { name: /Windows/ })).toBeVisible();
    await expectAccessible(page, "first device");
    await page.setViewportSize({ width: 375, height: 812 });
    await expectFits(page, "first device");
    await page.context().storageState({ path: session });
  });
});

test.describe("an installed Managed host", () => {
  test.use({ storageState: session });

  const connected: ManagedState = { connected: true, issues: true };
  const pages = [
    ["/settings/system", "System overview"],
    ["/settings/system/network", "Network"],
    ["/settings/system/updates", "Updates"],
    ["/settings/operations/backups", "Backup and restore"],
    ["/settings/system/email", "Email"],
    ["/settings/system/diagnostics", "Diagnostics"],
  ] as const;

  for (const scheme of ["light", "dark"] as const) {
    test(`System pages pass axe (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await stubManaged(page, connected);
      for (const [path, label] of pages) {
        await page.goto(path);
        await expect(page.getByRole("main")).toBeVisible();
        await expectAccessible(page, `${label} (${scheme})`);
      }
    });
  }

  test("the network change wizard takes focus and returns it", async ({
    page,
  }) => {
    await stubManaged(page, connected);
    await page.goto("/settings/system/network");
    const open = page.getByRole("button", { name: "Change setup" });
    await open.focus();
    await page.keyboard.press("Enter");
    // The wizard replaces the button, so focus moves to its first step.
    const heading = page.getByRole("heading", {
      name: "How should Tilecast be reached?",
    });
    await expect(heading).toBeFocused();
    await expectAccessible(page, "network wizard");
    await page.keyboard.press("Tab");
    const cancel = page.getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused();
    await expectVisibleFocus(page, "network wizard cancel");
    await page.keyboard.press("Enter");
    await expect(heading).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("automatic Cloudflare setup finishes inside first-run setup", async ({
    page,
  }) => {
    await stubManaged(page, connected);
    await stubCloudflare(page);
    await page.goto("/welcome?step=network");
    await page.getByRole("radio", { name: /Also away from this site/ }).click();
    await expect(
      page.getByRole("radio", { name: /Automatic Cloudflare setup/ }),
    ).toBeChecked();
    await expectAccessible(page, "Cloudflare choice");
    await page.getByRole("button", { name: "Next", exact: true }).click();

    // Studio runs on a loopback address here, which is a secure context.
    const token = page.getByLabel("API token");
    await expect(token).toBeVisible();
    await expectAccessible(page, "Cloudflare authorization");
    await token.fill("cf-api-token-0123456789abcdefghijklmnopqrstuv");
    await page.getByRole("button", { name: "Verify token" }).click();
    await expect(page.getByLabel("Public name", { exact: true })).toHaveValue(
      "signage",
    );
    await expectAccessible(page, "Cloudflare name");
    await page.getByRole("button", { name: "Check name" }).click();
    // Screens keep the local network: first-run setup never offers to drop it.
    await expect(
      page.getByText(
        "Screens at this site keep using http://192.168.1.10:8080.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Check", exact: true }).click();
    await expect(
      page.getByText("tilecast-signage-example-org-1a2b3c4d"),
    ).toBeVisible();
    await expectAccessible(page, "Cloudflare review");
    await page.getByRole("button", { name: "Start setup" }).click();

    const confirm = page.getByRole("button", {
      name: "Keep this address",
    });
    await expect(confirm).toBeVisible();
    await expectAccessible(page, "Cloudflare confirmation");
    await confirm.click();
    await expect(
      page.getByText("Remote access is ready at signage.example.org"),
    ).toBeVisible();
    // Setup runs inside the first-run step, so it finishes where it began.
    await expect(page).toHaveURL(/\/welcome\?step=network$/);
    await expect(
      page.getByText("https://signage.example.org").first(),
    ).toBeVisible();
    await expect(
      page.getByText("http://192.168.1.10:8080").first(),
    ).toBeVisible();
  });

  test("the update review dialog keeps focus and returns it", async ({
    page,
  }) => {
    await stubManaged(page, connected);
    await page.goto("/settings/system/updates");
    const open = page.getByRole("button", { name: "Review update" });
    await open.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Signed release metadata")).toBeVisible();
    await expect
      .poll(() =>
        dialog.evaluate((node) => node.contains(document.activeElement)),
      )
      .toBe(true);
    await expectAccessible(page, "update review");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("a running adoption and update show progress in text", async ({
    page,
  }) => {
    const phases = {
      adoption: "Creating the recovery point…",
      update: "Downloading the update…",
    };
    for (const runningJob of ["adoption", "update"] as const) {
      await stubManaged(page, { connected: true, issues: false, runningJob });
      await page.goto("/settings/system");
      // Progress is a status word and the current phase in a live region,
      // not only a color or an animation.
      const phase = page.getByText(phases[runningJob]);
      await expect(phase).toBeVisible();
      await expect(
        page.locator('[aria-live="polite"]').filter({ has: phase }),
      ).toContainText("In progress");
      await expectAccessible(page, `${runningJob} running`);
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
  });

  test("a Supervisor that does not answer is reported accessibly", async ({
    page,
  }) => {
    await stubManaged(page, { connected: false, issues: false });
    for (const path of [
      "/settings/system",
      "/settings/system/network",
      "/settings/system/updates",
    ]) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      await expectAccessible(page, `disconnected ${path}`);
    }
  });

  test("System pages fit a phone", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await stubManaged(page, connected);
    for (const [path, label] of pages) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      await expectAccessible(page, `${label} (phone)`);
      await expectFits(page, `${label} (phone)`);
    }
  });

  for (const language of languages) {
    test(`System pages in ${language}`, async ({ browser }) => {
      const context = await browser.newContext({
        storageState: session,
        locale: language,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      await page.addInitScript(
        (value) => localStorage.setItem("tilecast.language", value),
        language,
      );
      await stubManaged(page, connected);
      for (const [path, label] of pages.slice(0, 4)) {
        await page.goto(path);
        await expect(page.locator("html")).toHaveAttribute(
          "lang",
          new RegExp(`^${language}`),
        );
        await expectAccessible(page, `${label} (${language})`);
        // A missing translation shows its key, for example system.updates.check.
        const keys = await page
          .locator("main")
          .evaluate(
            (main) =>
              main.innerText.match(/\b[a-z]+(?:\.[a-zA-Z0-9]+){2,}\b/g) ?? [],
          );
        expect(
          keys.filter((key) => !/^\d|\.(?:org|com|local|tar)\b/.test(key)),
          `${label} (${language}) raw keys`,
        ).toEqual([]);
      }
      await context.close();
    });
  }
});
