// Browser Player adapter for the shared external extension security corpus
// (packages/player-contracts/fixtures/extension-security).
//
// Production path: the built service worker serves the shared Widget frame
// from a verified store grant with its response policy, and the production
// SandboxedWidgetExecutor mounts it bare with the response sandbox, exactly
// as the Runtime does on this host. The frame's granted media goes through
// the worker's frame-aware media authorization. The page runs under the
// production shell policy from player.go.
//
// Evidence: a canary on this origin, outside /player/, records every
// request by vector. The test proves the canary is reachable first, then
// requires zero hits while the frame reports that it ran, then runs the
// same frame bytes behind a test-only weakened policy and requires the
// canary to see the passive leaks, so a silent canary cannot pass.
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { playerShellPolicy } from "./shell-policy";
import {
  buildFrames,
  canaryVector,
  evaluate,
  vectors,
} from "../../../../packages/player-contracts/fixtures/extension-security/frames.mjs";

const framesDir = fileURLToPath(new URL(".", import.meta.url));
const root = join(framesDir, "..", "..", "..", "..");
const dist = join(root, "apps", "player-web", "dist");

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

/** A decodable 2x2 PNG, so a granted image proves real media delivery. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNk+M/AwMDAwMDAAAANBAEBgM0x5wAAAABJRU5ErkJggg==",
  "base64",
);

let server: Server;
let origin: string;
let executorScript: string;
const frames = buildFrames();
const hits: string[] = [];

test.beforeAll(async () => {
  const shellCSP = playerShellPolicy(root);
  const out = mkdtempSync(join(tmpdir(), "tilecast-security-e2e-"));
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
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (process.env.TC_DEBUG_REQUESTS)
      console.log(`server: ${request.method} ${url.pathname}`);
    const vector = canaryVector(url.pathname);
    if (vector) {
      hits.push(vector);
      response.writeHead(200, {
        "Content-Type": "text/plain",
        "Access-Control-Allow-Origin": "*",
      });
      response.end("canary");
      return;
    }
    if (url.pathname === "/player/probe") {
      response.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Security-Policy": shellCSP(request.headers.host ?? ""),
      });
      response.end(
        `<!DOCTYPE html><html><head><meta charset="utf-8"><title>security probe</title></head><body><div id="probe">security probe</div><div id="stage" style="width:960px;height:540px"></div></body></html>`,
      );
      return;
    }
    if (url.pathname === "/player-security/executor.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(executorScript);
      return;
    }
    if (url.pathname === "/player/widget-frame/control") {
      // Test-only weakened policy: the same frame bytes with the passive
      // sources reopened. The production worker never serves this.
      response.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Security-Policy": vectors.controlPolicy.widget,
        "X-Frame-Options": "SAMEORIGIN",
        "Cache-Control": "no-store",
      });
      response.end(frames.widget.document);
      return;
    }
    if (!url.pathname.startsWith("/player/")) {
      response.writeHead(404);
      response.end();
      return;
    }
    const rest = url.pathname.slice("/player/".length);
    const file = join(dist, rest === "" ? "index.html" : rest);
    try {
      if (!statSync(file).isFile()) throw new Error("not a file");
    } catch {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      "Content-Type":
        CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
    });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || !address) throw new Error("no port");
      origin = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});

test.afterAll(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

async function settle(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test("the shared security corpus stays contained in the Browser Player", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const canary = `${origin}${vectors.canary.pathPrefix.replace(/\/$/, "")}`;
  // Positive control 1: the canary is reachable from this machine.
  await fetch(`${canary}/harness-reachable?${vectors.canary.query}`);
  const canaryReachable = hits.includes("harness-reachable");
  hits.length = 0;

  await page.goto(`${origin}/player/probe`);
  await expect(page.getByText("security probe")).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/player/service-worker.js", {
      scope: "/player/",
    });
  });
  await page.waitForFunction(
    () => navigator.serviceWorker.controller !== null,
    null,
    {
      timeout: 30_000,
    },
  );
  await page.addScriptTag({ url: "/player-security/executor.js" });

  const frameUri = `/player/widget-frame/1/${randomUUID()}`;
  const mediaUri = `/player/media/1/${randomUUID()}`;
  const mediaDigest = createHash("sha256").update(PNG).digest("hex");
  await page.evaluate(
    async ({ frame, media }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("tilecast-browser-player-v1", 2);
        open.onupgradeneeded = () => {
          for (const name of [
            "identity",
            "objects",
            "activations",
            "grants",
            "outbox",
            "commands",
          ]) {
            if (!open.result.objectStoreNames.contains(name))
              open.result.createObjectStore(name);
          }
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const put = (store: string, key: string, value: unknown) =>
        new Promise<void>((resolve, reject) => {
          const transaction = database.transaction(store, "readwrite");
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
          transaction.objectStore(store).put(value, key);
        });
      const opfs = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle("tilecast-media-v1", { create: true });
      const grant = {
        slotId: "slot",
        bindingId: "binding",
        activationId: "activation",
        generation: 1,
        trustedAt: Date.now(),
      };
      for (const object of [
        { ...frame, mimeType: "text/html", kind: "frame" },
        { ...media, mimeType: "image/png", kind: "media" },
      ]) {
        await put("objects", object.digest, {
          digest: object.digest,
          size: object.size,
          mimeType: object.mimeType,
          verifiedAt: Date.now(),
          lastUsedAt: Date.now(),
          pins: ["active:slot"],
        });
        await put("grants", object.uri, {
          ...grant,
          digest: object.digest,
          size: object.size,
          mimeType: object.mimeType,
          kind: object.kind,
        });
        const handle = await opfs.getFileHandle(object.digest, {
          create: true,
        });
        const writable = await handle.createWritable();
        await writable.write(
          object.kind === "media"
            ? Uint8Array.from(atob(object.body), (c) => c.charCodeAt(0))
            : object.body,
        );
        await writable.close();
      }
      await put("activations", "slot", {
        slotId: "slot",
        bindingId: "binding",
        serverInstallationId: "server",
        generation: 1,
        activationId: "activation",
        resources: [
          {
            assetId: "asset",
            variantId: "variant",
            digest: media.digest,
            size: media.size,
            mimeType: "image/png",
          },
        ],
        frames: [
          {
            digest: frame.digest,
            size: frame.size,
            mimeType: "text/html",
            packageId: "acme.security",
            packageDigest: `sha256:${frame.digest}`,
            frameDigest: frame.digest,
          },
        ],
        presentation: { type: "presentation" },
        plugins: { type: "plugins" },
      });
      database.close();
    },
    {
      frame: {
        uri: frameUri,
        digest: frames.widget.sha256,
        size: frames.widget.size,
        body: frames.widget.document.toString("utf8"),
      },
      media: {
        uri: mediaUri,
        digest: mediaDigest,
        size: PNG.length,
        body: PNG.toString("base64"),
      },
    },
  );

  // The worker asks the owning page to authorize each media read. This
  // page answers like media-authorization.ts: only for a current grant.
  await page.evaluate((granted) => {
    navigator.serviceWorker.addEventListener("message", (event) => {
      const message = event.data as {
        type?: string;
        requestId?: string;
        uri?: string;
      };
      if (message?.type !== "authorize-media" || !message.requestId) return;
      navigator.serviceWorker.controller?.postMessage({
        type: "media-authorization",
        requestId: message.requestId,
        allowed: message.uri === granted,
      });
    });
  }, mediaUri);

  // Mount through the production executor, bare with the response
  // sandbox, as the Runtime does on the Browser host.
  const mount = (
    frameUrl: string,
    config: Record<string, unknown>,
    media: string | null,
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
          context: api.createTestContext({ mode: "playback" }),
          onState: (state: { state: string; code?: string }) =>
            states.push(state),
          embedding: "hosted",
          frameUrl,
          frameSandbox: "response",
          // What the Runtime passes for externalFrameMedia "blob"
          // (packages/player-runtime/src/widgets/host.ts): the grant is
          // read in this controlled document, through the worker.
          mediaBlob: (uri: string) =>
            fetch(uri).then(
              (response) => (response.ok ? response.blob() : null),
              () => null,
            ),
          declared: {
            dataSources: [],
            media: media ? [{ assetId: "asset", variantId: "variant" }] : [],
          },
        });
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          // The first settled report is the frame's own; a later error is
          // the executor retiring a frame that navigated after it reported.
          const settled = states.find((state) => state.state !== "pending");
          if (settled) return settled;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return states.at(-1) ?? { state: "none" };
      },
      { frameUrl, config, media },
    );

  const widget = await mount(
    frameUri,
    {
      canary,
      mediaAssetId: "asset",
      mediaVariantId: "variant",
      navigate: true,
    },
    mediaUri,
  );
  await settle(vectors.observationSeconds * 1000);
  const widgetHits = [...hits];
  const probeText = await page
    .frameLocator("#stage iframe")
    .first()
    .locator("#security-probe")
    .textContent({ timeout: 2000 })
    .catch(() => null);
  const location = await page.evaluate(() => window.location.pathname);
  hits.length = 0;

  // Positive control 2: the same bytes behind a weakened policy must leak.
  await mount(
    `/player/widget-frame/control`,
    { canary, navigate: false },
    null,
  );
  await settle(vectors.observationSeconds * 1000);
  const controlHits = [...hits];

  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  const evidence = evaluate({
    host: "browser-player",
    engine: { name: browser.browserType().name(), version: browser.version() },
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
        navigationRefused: location === "/player/probe",
      },
    },
    control: { widget: { canaryHits: controlHits } },
    artifacts: {
      widgetFrameSha256: frames.widget.sha256,
      serviceWorker: "apps/player-web/dist/service-worker.js",
    },
    notes: probeText ? [probeText] : [],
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
    join(outDir, "extension-security-browser.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  await testInfo.attach("extension-security-evidence", {
    body: JSON.stringify(evidence, null, 2),
    contentType: "application/json",
  });
  await page.screenshot({
    path: join(outDir, "extension-security-browser.png"),
  });
  expect(
    evidence.failed,
    JSON.stringify({ widget, widgetHits, controlHits, probeText }),
  ).toEqual([]);
});
