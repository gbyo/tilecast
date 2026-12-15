// Studio preview adapter for the shared external extension security corpus
// (packages/player-contracts/fixtures/extension-security).
//
// Production path: the shared Widget frame is served with the Server preview
// frame policy (preview_frame.go) and mounted by the production
// SandboxedWidgetExecutor, the way WidgetPreviewHost mounts it, inside a
// page under the Studio document policy (middleware.go). Granted media goes
// through Studio's own reader (previewMediaBlob). The media route needs a
// SameSite=Strict session cookie, as the Server's does.
//
// Evidence: a canary on a different origin, as an attacker's would be,
// records every request by vector. The canary must be reachable, must see
// nothing while the frame reports that it ran with its granted image, and
// must see the passive leaks when the same bytes run behind a test-only
// weakened policy.
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { evidenceSuffix, studioPolicies } from "./shell-policy";
import {
  buildFrames,
  canaryVector,
  evaluate,
  vectors,
} from "../../../../packages/player-contracts/fixtures/extension-security/frames.mjs";

const framesDir = fileURLToPath(new URL(".", import.meta.url));
const root = join(framesDir, "..", "..", "..", "..");

/** A decodable 2x2 PNG, so a granted image proves real media delivery. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNk+M/AwMDAwMDAAAANBAEBgM0x5wAAAABJRU5ErkJggg==",
  "base64",
);
const FRAME = "/api/v1/packages/acme.security/widgets/probe/frame";
const CONTROL = "/api/v1/packages/acme.control/widgets/probe/frame";
const MEDIA = "/api/v1/assets/asset/preview";
const SESSION = "tc_session=preview-test";

let studio: Server;
let canaryServer: Server;
let origin: string;
let canaryOrigin: string;
let executorScript: string;
const frames = buildFrames();
const hits: string[] = [];
const mediaReads: { cookie: boolean }[] = [];

async function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || !address) throw new Error("no port");
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

async function close(server: Server | undefined) {
  if (!server) return;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

test.beforeAll(async () => {
  const policy = studioPolicies(root);
  const out = mkdtempSync(join(tmpdir(), "tilecast-studio-security-e2e-"));
  execFileSync(
    join(root, "node_modules", ".bin", "esbuild"),
    [
      join(framesDir, "security-entry.ts"),
      "--bundle",
      "--format=iife",
      "--global-name=TilecastSecurity",
      `--outfile=${join(out, "executor.js")}`,
      "--log-level=error",
    ],
    { stdio: "inherit" },
  );
  executorScript = readFileSync(join(out, "executor.js"), "utf8");

  canaryServer = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const vector = canaryVector(url.pathname);
    if (vector) hits.push(vector);
    response.writeHead(vector ? 200 : 404, {
      "Content-Type": "text/plain",
      "Access-Control-Allow-Origin": "*",
    });
    response.end(vector ? "canary" : "");
  });
  canaryOrigin = await listen(canaryServer);

  studio = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const frameHeaders = (csp: string) => ({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
      "X-Frame-Options": "SAMEORIGIN",
      "Cache-Control": "no-store",
    });
    switch (url.pathname) {
      case "/studio":
        response.writeHead(200, {
          "Content-Type": "text/html",
          "Content-Security-Policy": policy.studio,
          "Set-Cookie": `${SESSION}; Path=/; HttpOnly; SameSite=Strict`,
        });
        response.end(
          `<!DOCTYPE html><html><head><meta charset="utf-8"><title>studio preview probe</title></head><body><div id="probe">studio preview probe</div><div id="stage" style="width:960px;height:540px"></div></body></html>`,
        );
        return;
      case "/studio-security/executor.js":
        response.writeHead(200, { "Content-Type": "text/javascript" });
        response.end(executorScript);
        return;
      case FRAME:
        response.writeHead(200, frameHeaders(policy.previewFrame));
        response.end(frames.widget.document);
        return;
      case CONTROL:
        // Test-only weakened policy over the same bytes. The Server never
        // serves this.
        response.writeHead(200, frameHeaders(vectors.controlPolicy.widget));
        response.end(frames.widget.control);
        return;
      case MEDIA: {
        const cookie = (request.headers.cookie ?? "")
          .split(/;\s*/)
          .includes(SESSION);
        mediaReads.push({ cookie });
        if (!cookie) {
          response.writeHead(401);
          response.end();
          return;
        }
        response.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": String(PNG.length),
        });
        response.end(PNG);
        return;
      }
      default:
        response.writeHead(404);
        response.end();
    }
  });
  origin = await listen(studio);
});

test.afterAll(async () => {
  await close(studio);
  await close(canaryServer);
});

async function settle(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test("the shared security corpus stays contained in Studio previews", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const canary = `${canaryOrigin}${vectors.canary.pathPrefix.replace(/\/$/, "")}`;
  // Positive control 1: the canary is reachable from this machine.
  await fetch(`${canary}/harness-reachable?${vectors.canary.query}`);
  const canaryReachable = hits.includes("harness-reachable");
  hits.length = 0;

  await page.goto(`${origin}/studio`);
  await expect(page.getByText("studio preview probe")).toBeVisible();
  await page.addScriptTag({ url: "/studio-security/executor.js" });

  // Mount as WidgetPreviewHost does: hosted embedding, attribute sandbox,
  // Studio's media reader.
  const mount = (
    frameUrl: string,
    config: Record<string, unknown>,
    withMedia: boolean,
  ) =>
    page.evaluate(
      async ({ frameUrl, config, media }) => {
        const api = (
          globalThis as unknown as {
            TilecastSecurity: {
              SandboxedWidgetExecutor: new () => {
                mount(
                  container: HTMLElement,
                  request: unknown,
                ): { dispose(): void };
              };
              createTestContext(options: { mode: string }): unknown;
              fixtureResources(input: {
                media?: Record<string, string>;
              }): unknown;
              previewMediaBlob(uri: string): Promise<Blob | null>;
            };
          }
        ).TilecastSecurity;
        const stage = document.getElementById("stage")!;
        const slot = document.createElement("div");
        slot.style.cssText = "width:960px;height:270px";
        stage.appendChild(slot);
        const states: { state: string; code?: string }[] = [];
        new api.SandboxedWidgetExecutor().mount(slot, {
          component: { type: "acme.security.probe", version: 1, config },
          resources: api.fixtureResources(
            media ? { media: { "asset/variant": media } } : {},
          ),
          context: api.createTestContext({ mode: "preview" }),
          onState: (state: { state: string; code?: string }) =>
            states.push(state),
          embedding: "hosted",
          frameUrl,
          mediaBlob: api.previewMediaBlob,
          declared: {
            dataSources: [],
            media: media ? [{ assetId: "asset", variantId: "variant" }] : [],
          },
        });
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          const settled = states.find((state) => state.state !== "pending");
          if (settled) return settled;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return states.at(-1) ?? { state: "none" };
      },
      { frameUrl, config, media: withMedia ? MEDIA : null },
    );

  const widget = await mount(
    FRAME,
    {
      canary,
      mediaAssetId: "asset",
      mediaVariantId: "variant",
      navigate: true,
    },
    true,
  );
  await settle(vectors.observationSeconds * 1000);
  const widgetHits = [...hits];
  const widgetMediaReads = [...mediaReads];
  const probeText = await page
    .frameLocator("#stage iframe")
    .first()
    .locator("#security-probe")
    .textContent({ timeout: 2000 })
    .catch(() => null);
  const location = await page.evaluate(() => window.location.pathname);
  hits.length = 0;

  // Positive control 2: the same bytes behind a weakened policy must leak.
  await mount(CONTROL, { canary, navigate: false }, false);
  await settle(vectors.observationSeconds * 1000);
  const controlHits = [...hits];

  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  const evidence = evaluate({
    host: "studio-preview",
    engine: {
      name: browser.browserType().name(),
      channel: testInfo.project.use.channel ?? null,
      version: browser.version(),
    },
    os: process.platform,
    arch: process.arch,
    commit,
    physicalDevice: false,
    canaryReachable,
    frames: {
      widget: {
        executed: widget.state === "ready" || widget.state === "error",
        lifecycle: widget.state,
        code: (widget as { code?: string }).code,
        authorizedMedia:
          widget.state === "ready"
            ? "loaded"
            : (widget as { code?: string }).code === "authorized_media_failed"
              ? "failed"
              : "unknown",
        canaryHits: widgetHits,
        navigationRefused: location === "/studio",
      },
    },
    control: { widget: { canaryHits: controlHits } },
    artifacts: {
      widgetFrameSha256: frames.widget.sha256,
      previewFramePolicy: studioPolicies(root).previewFrame,
    },
    notes: [
      ...(probeText ? [probeText] : []),
      `media reads: ${JSON.stringify(widgetMediaReads)}`,
    ],
  });
  const outDir = join(
    root,
    "apps",
    "player-web",
    "e2e",
    "frames",
    "test-results",
  );
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(
      outDir,
      `extension-security-studio-preview${evidenceSuffix(testInfo)}.json`,
    ),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  await testInfo.attach("extension-security-evidence", {
    body: JSON.stringify(evidence, null, 2),
    contentType: "application/json",
  });
  await page.screenshot({
    path: join(
      outDir,
      `extension-security-studio-preview${evidenceSuffix(testInfo)}.png`,
    ),
  });
  // Every media read came from the Studio document with its session; the
  // frame itself made none.
  expect(widgetMediaReads.length).toBeGreaterThan(0);
  expect(widgetMediaReads.every((read) => read.cookie)).toBe(true);
  expect(
    evidence.failed,
    JSON.stringify({ widget, widgetHits, controlHits, probeText }),
  ).toEqual([]);
});
