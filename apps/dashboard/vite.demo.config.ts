import { defineConfig } from "vite";
import studio from "./vite.config";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const version = createHash("sha256")
  .update(readFileSync("demo/seed.json"))
  .digest("hex");
export default defineConfig({
  ...studio,
  base: "/demo/",
  server: {},
  publicDir: false,
  build: { outDir: ".cache/pages/demo", emptyOutDir: true },
  define: {
    __PUBLIC_DEMO__: "true",
    __DEMO_VERSION__: JSON.stringify(version),
  },
  plugins: [
    studio.plugins,
    {
      name: "public-demo-entry",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          return html
            .replace("/src/main.tsx", "/src/public-demo/start.ts")
            .replace(/ {4}<link rel="(apple-touch-icon|icon)".*\n/g, "")
            .replace(
              '    <script type="module" src="/src/favicon-scheme.ts"></script>\n',
              "",
            )
            .replace(
              '<script src="/appearance-bootstrap.js"></script>',
              '<link rel="icon" href="data:,">',
            )
            .replace(
              "<title>Tilecast</title>",
              "<title>Tilecast Studio demo</title>",
            )
            .replace(
              '<meta charset="UTF-8" />',
              `<meta charset="UTF-8" />
    <meta name="referrer" content="no-referrer">
    <meta name="robots" content="noindex">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; worker-src 'self'; font-src 'self' data: blob: https://cdn.jsdelivr.net/fontsource/fonts/; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'none'">`,
            );
        },
      },
    },
  ],
});
