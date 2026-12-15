import { defineConfig } from "vite";

// Builds the shared extension security host
// (dist/conformance/security-host.js), which native engine runners inject
// into the production Runtime document to run the shared security corpus.
// It is a test artifact and is never part of dist/runtime.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist/conformance",
    emptyOutDir: false,
    target: "es2022",
    minify: false,
    lib: {
      entry: "conformance/security/security-host.ts",
      formats: ["iife"],
      name: "TilecastSecurityHost",
      fileName: () => "security-host.js",
    },
  },
});
