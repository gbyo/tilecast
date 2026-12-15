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
import { evidenceSuffix, playerShellPolicy } from "./shell-policy";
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
      response.end(frames.widget.control);
      return;
    }
    if (url.pathname === "/player/plugin-frame/control") {
      // Test-only weakened Plugin policy over the same Plugin frame bytes.
      response.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Security-Policy": vectors.controlPolicy.plugin,
        "X-Frame-Options": "SAMEORIGIN",
        "Cache-Control": "no-store",
      });
      response.end(frames.plugin.control);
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

const started = Date.now();
function phase(name: string) {
  if (process.env.TC_DEBUG_REQUESTS)
    console.log(`phase: ${name} at ${Date.now() - started} ms`);
}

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

  if (process.env.TC_DEBUG_REQUESTS) {
    page.on("console", (message) =>
      console.log(`console: ${message.type()} ${message.text()}`),
    );
    page.on("crash", () => console.log("page crashed"));
    page.on("framenavigated", (frame) =>
      console.log(`navigated: ${frame.url()}`),
    );
  }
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
  const pluginFrameUri = `/player/plugin-frame/1/${randomUUID()}`;
  const mediaUri = `/player/media/1/${randomUUID()}`;
  const mediaDigest = createHash("sha256").update(PNG).digest("hex");
  await page.evaluate(
    async ({ frame, plugin, media }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("tilecast-browser-player-v1", 3);
        open.onupgradeneeded = () => {
          for (const name of [
            "identity",
            "objects",
            "activations",
            "grants",
            "outbox",
            "commands",
            "flags",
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
        { ...plugin, mimeType: "text/html", kind: "plugin-frame" },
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
        pluginFrames: [
          {
            digest: plugin.digest,
            size: plugin.size,
            mimeType: "text/html",
            packageId: "acme.security",
            packageDigest: `sha256:${plugin.digest}`,
            frameDigest: plugin.digest,
          },
        ],
        presentation: { type: "presentation" },
        plugins: { type: "plugins" },
      });
      database.close();
    },
    {
      plugin: {
        uri: pluginFrameUri,
        digest: frames.plugin.sha256,
        size: frames.plugin.size,
        body: frames.plugin.document.toString("utf8"),
      },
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

  phase("widget done");
  // Positive control 2: the same bytes behind a weakened policy must leak.
  await mount(
    `/player/widget-frame/control`,
    { canary, navigate: false },
    null,
  );
  phase("widget control mounted");
  await settle(vectors.observationSeconds * 1000);
  const controlHits = [...hits];
  hits.length = 0;

  phase("widget control done");
  // External Plugin surface: the production surface host mounts the frame
  // bare (response sandbox) from its worker-served Plugin frame grant.
  const plugin = await runPluginPhases(page, {
    origin,
    frameUri: pluginFrameUri,
    controlUri: "/player/plugin-frame/control",
    sha256: frames.plugin.sha256,
    canary,
    widgetMedia: `${origin}${mediaUri}`,
  });

  phase("plugin done");
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  const evidence = evaluate({
    host: "browser-player",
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
        navigationRefused: location === "/player/probe",
      },
      plugin: {
        executed: plugin.claimed,
        claimed: plugin.claimed,
        canaryHits: plugin.hits,
        navigationRefused: plugin.navigationRefused,
        sameFrameUpdate: plugin.sameFrameUpdate,
      },
    },
    control: {
      widget: { canaryHits: controlHits },
      plugin: { canaryHits: plugin.controlHits },
    },
    artifacts: {
      widgetFrameSha256: frames.widget.sha256,
      pluginFrameSha256: frames.plugin.sha256,
      serviceWorker: "apps/player-web/dist/service-worker.js",
    },
    notes: [...(probeText ? [probeText] : []), ...plugin.notes],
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
    join(outDir, `extension-security-browser${evidenceSuffix(testInfo)}.json`),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  await testInfo.attach("extension-security-evidence", {
    body: JSON.stringify(evidence, null, 2),
    contentType: "application/json",
  });
  phase("evidence written");
  await page.screenshot({
    path: join(
      outDir,
      `extension-security-browser${evidenceSuffix(testInfo)}.png`,
    ),
  });
  expect(
    evidence.failed,
    JSON.stringify({ widget, widgetHits, controlHits, probeText, plugin }),
  ).toEqual([]);
});

type SecurityPage = import("@playwright/test").Page;

/**
 * Runs the shared Plugin surface through the production RuntimeSurfaceHost
 * in three phases: contained execution and a same-frame state update; a
 * second surface that navigates itself while the first keeps its slot; and
 * the same bytes behind a weakened policy, which must leak.
 */
async function runPluginPhases(
  page: SecurityPage,
  input: {
    origin: string;
    frameUri: string;
    controlUri: string;
    sha256: string;
    canary: string;
    widgetMedia: string;
  },
) {
  const entry = (nested: string, state: Record<string, unknown>) => ({
    id: `acme.security.${nested}`,
    type: "external_plugin",
    version: 1,
    definitionVersion: 1,
    package: {
      packageId: "acme.security",
      packageDigest: `sha256:${input.sha256}`,
      contributionId: `acme.security.${nested}`,
      frame: {
        sha256: input.sha256,
        fileSize: 1,
        downloadPath: `/api/v1/player/packages/acme.security/plugins/${nested}/frame`,
      },
    },
    runtime: { tier: "live", surfaces: ["strip.bottom", "strip.top"] },
    state,
    validUntil: "",
  });
  const binding = (uri: string) => ({
    packageId: "acme.security",
    packageDigest: `sha256:${input.sha256}`,
    frameDigest: input.sha256,
    uri: new URL(uri, input.origin).href,
  });
  // Install one production surface host on the page.
  await page.evaluate(() => {
    const api = (globalThis as unknown as { TilecastSecurity: any })
      .TilecastSecurity;
    const diagnostics: string[] = [];
    const host = new api.RuntimeSurfaceHost({
      clock: api.browserClock(),
      animationScale: 1,
      reducedMotion: () => true,
      mediaUrl: () => "",
      stage: () => null,
      diagnostic: (id: string, message: string) =>
        diagnostics.push(`${id}: ${message}`),
      externalPluginFrames: true,
      externalFrameSandbox: "response",
    });
    document.body.appendChild(host.element);
    (globalThis as any).__surfaces = { host, diagnostics };
  });
  const set = (entries: unknown[], bindings: unknown[]) =>
    page.evaluate(
      ({ entries, bindings }) => {
        const now = Date.now();
        const { host } = (globalThis as any).__surfaces;
        host.setEntries(
          (entries as Record<string, unknown>[]).map((value) => ({
            ...value,
            validUntil: new Date(now + 240_000).toISOString(),
          })),
          0,
          bindings,
        );
      },
      { entries, bindings },
    );
  const holder = (slot: string) =>
    page.evaluate(
      (slot) =>
        (globalThis as any).__surfaces.host.describe().surfaces[slot]?.plugin ??
        null,
      slot,
    );
  const waitClaim = async (slot: string, id: string) => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if ((await holder(slot)) === id) return true;
      await settle(100);
    }
    return false;
  };
  const surfaceFrame = (id: string) =>
    page
      .frameLocator(`[data-plugin="${id}"] iframe`)
      .locator("#security-surface");
  const notes: string[] = [];
  const base = {
    canary: input.canary,
    widgetMedia: input.widgetMedia,
    slot: "strip.bottom",
  };

  // Phase 1: contained execution, then a state change to the same frame.
  const probeId = "acme.security.probe";
  await set(
    [entry("probe", { ...base, label: "first" })],
    [binding(input.frameUri)],
  );
  const claimed = await waitClaim("strip.bottom", probeId);
  await settle(vectors.observationSeconds * 1000);
  const firstId = await surfaceFrame(probeId)
    .getAttribute("data-frame-id", { timeout: 2000 })
    .catch(() => null);
  const element = await page.evaluate(
    (id) => !!document.querySelector(`[data-plugin="${id}"] iframe`),
    probeId,
  );
  await set(
    [entry("probe", { ...base, label: "second" })],
    [binding(input.frameUri)],
  );
  await expectLabel(surfaceFrame(probeId), "second");
  const secondId = await surfaceFrame(probeId)
    .getAttribute("data-frame-id", { timeout: 2000 })
    .catch(() => null);
  const updates = Number(
    await surfaceFrame(probeId)
      .getAttribute("data-updates", { timeout: 2000 })
      .catch(() => "0"),
  );
  const sameFrameUpdate =
    element && firstId !== null && firstId === secondId && updates >= 2;
  notes.push(`plugin frame ${firstId} updates ${updates}`);

  phase("plugin phase 1 done");
  // Phase 2: a second surface navigates itself; the first keeps its slot.
  await set(
    [
      entry("probe", { ...base, label: "second" }),
      entry("navigator", {
        ...base,
        slot: "strip.top",
        label: "navigator",
        navigate: true,
      }),
    ],
    [binding(input.frameUri)],
  );
  await settle(vectors.observationSeconds * 1000);
  const diagnostics: string[] = await page.evaluate(
    () => (globalThis as any).__surfaces.diagnostics,
  );
  const location = await page.evaluate(() => window.location.pathname);
  const probeKept = (await holder("strip.bottom")) === probeId;
  notes.push(...diagnostics.map((line) => `diagnostic: ${line}`));
  const navigationRefused =
    location === "/player/probe" &&
    probeKept &&
    (await holder("strip.top")) !== "acme.security.navigator";
  const pluginHits = [...hits];
  hits.length = 0;

  phase("plugin phase 2 done");
  // Phase 3: positive control behind the weakened Plugin policy.
  await set([], []);
  await set(
    [entry("control", { ...base, label: "control" })],
    [binding(input.controlUri)],
  );
  await settle(vectors.observationSeconds * 1000);
  const controlHits = [...hits];
  hits.length = 0;
  await set([], []);
  return {
    claimed,
    sameFrameUpdate,
    navigationRefused,
    hits: pluginHits,
    controlHits,
    notes,
  };
}

async function expectLabel(
  locator: import("@playwright/test").Locator,
  label: string,
) {
  await expect(locator).toHaveAttribute("data-label", label, {
    timeout: 10_000,
  });
}
