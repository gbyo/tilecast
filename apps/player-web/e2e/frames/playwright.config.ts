import { defineConfig } from "@playwright/test";
import { browsers } from "../browsers";
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  workers: 1,
  fullyParallel: false,
  timeout: 120000,
  expect: { timeout: 20000 },
  outputDir: "test-results",
  reporter: "list",
  projects: browsers,
});
