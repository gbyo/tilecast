import { defineConfig, devices } from "@playwright/test";
import { serverPort, studioOrigin, studioPort } from "./environment.mjs";

// Accessibility checks for the Tilecast Managed journeys in Studio. A real
// Server with a fresh database serves the API; the built Studio runs in
// Vite preview in front of it. Only the Supervisor's answers are stubbed
// (see managed.ts). Build Studio first with `npm run build`.
const container = process.env.TILECAST_A11Y_CONTAINER === "1";

export default defineConfig({
  testDir: ".",
  testMatch: container ? "container.spec.ts" : "managed.spec.ts",
  // The tests share one installation: the first ones set it up.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  outputDir: "./test-results",
  reporter: process.env.CI
    ? [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]]
    : "list",
  use: {
    baseURL: studioOrigin,
    // First-run tests handle codes, Owner passwords and enrollment tokens.
    trace: "off",
    screenshot: "off",
    reducedMotion: "reduce",
    timezoneId: "America/Chicago",
    locale: "en-US",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node e2e/accessibility/server.mjs",
      cwd: "../..",
      url: `http://127.0.0.1:${serverPort}/readyz`,
      timeout: 240_000,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
    },
    {
      command: `npx vite preview --host 127.0.0.1 --port ${studioPort} --strictPort`,
      cwd: "../../apps/dashboard",
      url: studioOrigin,
      env: { TILECAST_DEV_SERVER: `http://127.0.0.1:${serverPort}` },
      reuseExistingServer: false,
    },
  ],
});
