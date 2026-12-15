import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  workers: 1,
  fullyParallel: false,
  timeout: 120000,
  expect: { timeout: 20000 },
  outputDir: "test-results",
  reporter: "list",
  // TC_BROWSER_CHANNELS=chrome,msedge also runs the installed branded
  // browsers, so their evidence is separate from Playwright's Chromium.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    ...(process.env.TC_BROWSER_CHANNELS ?? "")
      .split(",")
      .filter(Boolean)
      .map((channel) => ({
        name: channel,
        use: { ...devices["Desktop Chrome"], channel },
      })),
  ],
});
