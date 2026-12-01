import { defineConfig } from "@playwright/test";
import functional from "../playwright.config";

// Records the homepage product tour from a real Demo Mode Server seeded with
// the ninety-six showcase. Each chapter is recorded once per Studio theme.
// See README.md; `make record-product-tour` runs the whole pipeline.
export default defineConfig({
  ...functional,
  testDir: ".",
  testMatch: "record.spec.ts",
  globalSetup: "../global-setup.ts",
  retries: 0,
  timeout: 180_000,
  outputDir: "./test-results",
  reporter: "list",
  use: {
    ...functional.use,
    browserName: "chromium",
    // The tour stage is 16:10; Studio lays out at this size and the replay
    // scales it to the visitor's width.
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: "en-US",
    timezoneId: "America/New_York",
    trace: "retain-on-failure",
    // Studio's CSP rightly refuses inline scripts. Only this recording
    // browser bypasses it, to inject the rrweb recorder; Studio is unchanged.
    bypassCSP: true,
  },
  projects: [
    { name: "light", use: { colorScheme: "light" } },
    { name: "dark", use: { colorScheme: "dark" } },
  ],
});
