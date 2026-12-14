import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: ".",
  testMatch: "public.spec.mjs",
  workers: 1,
  outputDir: "../.cache/browser-results",
  use: {
    baseURL: "http://127.0.0.1:4197",
    viewport: { width: 1440, height: 900 },
  },
  projects: ["chromium", "firefox", "webkit"].map((browserName) => ({
    name: browserName,
    use: { browserName },
  })),
  timeout: 45000,
  expect: { timeout: 8000 },
});
