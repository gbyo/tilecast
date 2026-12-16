// vitest/config re-exports Vite's defineConfig with the `test` key typed, so the shared test
// setup below is checked rather than silently ignored.
import { defineConfig } from "vitest/config";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const studioPluginDependencies = [
  "react",
  "react-dom",
  "react-router",
  "react-i18next",
  "i18next",
  "@tanstack/react-query",
  "react-hook-form",
  "@hookform/resolvers",
  "zod",
  "lucide-react",
  "date-fns",
  "recharts",
];

const dashboardSourceMap =
  process.env.TILECAST_DASHBOARD_SOURCEMAP === "true" ||
  process.env.TILECAST_DASHBOARD_SOURCEMAP === "1";

const devServer = process.env.TILECAST_DEV_SERVER ?? "http://localhost:8080";

export default defineConfig({
  define: { __PUBLIC_DEMO__: "false" },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      // Studio consumes the shared Runtime source without a Node host build.
      ...Object.entries({
        "zone-playback": "engine/zone-playback.ts",
        projection: "compat/projection/index.ts",
        "host-contract": "host/contract.ts",
      }).map(([entry, source]) => ({
        find: `@tilecast/player-runtime/${entry}`,
        replacement: fileURLToPath(
          new URL(
            `../../packages/player-runtime/src/${source}`,
            import.meta.url,
          ),
        ),
      })),
      // The Studio surface bundled plugins build on (plugins/*/studio): the
      // kit, Studio's design-system components, and test helpers.
      {
        find: /^@tilecast\/studio\/ui\/(.*)$/,
        replacement: fileURLToPath(
          new URL("./src/components/ui/$1", import.meta.url),
        ),
      },
      {
        find: /^@tilecast\/studio\/testing$/,
        replacement: fileURLToPath(
          new URL("./src/plugin-host/testing.tsx", import.meta.url),
        ),
      },
      {
        find: /^@tilecast\/studio$/,
        replacement: fileURLToPath(
          new URL("./src/plugin-host/kit.ts", import.meta.url),
        ),
      },
      {
        find: "@",
        replacement: fileURLToPath(new URL("./src", import.meta.url)),
      },
    ],
    // Plugin Studio code lives in plugins/, outside this package. Resolve the
    // libraries it shares with Studio from here so there is exactly one copy
    // of each (one React, one router, one query cache).
    dedupe: studioPluginDependencies,
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    // TILECAST_DEV_SERVER selects another local Server, as the
    // accessibility suite in e2e/accessibility does.
    proxy: {
      "/api": devServer,
      // Same-origin OpenFreeMap proxy used by MapLibre (see src/lib/maplibre.ts).
      "/maps": devServer,
      "/healthz": devServer,
      "/readyz": devServer,
    },
  },
  build: {
    sourcemap: dashboardSourceMap,
    assetsInlineLimit: (filePath) =>
      /[\\\/]favicon(?:-dark)?\.png$/.test(filePath) ? false : undefined,
  },
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "lcov", "html"],
      include: ["src/**/*.{ts,tsx}", "../../plugins/*/studio/**/*.{ts,tsx}"],
      exclude: [
        "**/*.{test,spec}.{ts,tsx}",
        "src/testSetup.ts",
        "src/locales/**",
      ],
    },
    setupFiles: ["./src/testSetup.ts"],
    // Plugin Studio tests run with Studio's, in the same environment.
    include: [
      "src/**/*.{test,spec}.{ts,tsx}",
      "../../plugins/*/studio/**/*.{test,spec}.{ts,tsx}",
    ],
  },
});
