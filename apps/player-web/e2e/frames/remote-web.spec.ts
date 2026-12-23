// Browser Player remote web surfaces in a real engine.
//
// Production path: the built service worker serves each single-use
// container with its own policy, the production container script builds the
// page or YouTube frame, and the production Runtime surface and port drive
// the production Browser provider. The probe page runs under the production
// shell policy from player.go.
//
// Remote sites are routed by Playwright at their own HTTPS origins, so the
// engine applies its real frame-src, sandbox, Referer and cross-origin rules
// to them. The YouTube embed is a protocol fixture at the real embed origin;
// it refuses an embed without a Referer the way YouTube does (error 153).
// Real YouTube playback is a separate, network-dependent check.
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page, type Route } from "@playwright/test";
import { playerShellPolicy } from "./shell-policy";

const framesDir = fileURLToPath(new URL(".", import.meta.url));
const root = join(framesDir, "..", "..", "..", "..");
const dist = join(root, "apps", "player-web", "dist");
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

let server: Server;
let origin: string;
let entryScript: string;
/** Every request a routed remote site received, as `host path`. */
const remoteHits: string[] = [];
/** What remote fixture pages reported about their own attempts. */
const reports: Record<string, string> = {};
let consumedToken = "";

test.beforeAll(async () => {
  const shellCSP = playerShellPolicy(root);
  const out = mkdtempSync(join(tmpdir(), "tilecast-remote-web-e2e-"));
  execFileSync(
    join(root, "node_modules", ".bin", "esbuild"),
    [
      join(framesDir, "remote-web-entry.ts"),
      "--bundle",
      "--format=iife",
      "--global-name=TilecastRemoteWeb",
      `--outfile=${join(out, "entry.js")}`,
      "--log-level=error",
    ],
    { stdio: "inherit" },
  );
  entryScript = readFileSync(join(out, "entry.js"), "utf8");
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/player/probe") {
      response.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Security-Policy": shellCSP(request.headers.host ?? ""),
      });
      response.end(
        `<!DOCTYPE html><html><head><meta charset="utf-8"><title>remote web probe</title></head><body style="margin:0;background:#000"><div id="probe">remote web probe</div>` +
          `<div id="a" style="position:absolute;left:0;top:40px;width:480px;height:270px;overflow:hidden"></div>` +
          `<div id="b" style="position:absolute;left:600px;top:40px;width:270px;height:480px;overflow:hidden"><div id="b-inner" style="width:480px;height:270px;transform-origin:0 0;transform:translate(270px,0) rotate(90deg)"></div></div>` +
          `<div id="c" style="position:absolute;left:0;top:400px;width:480px;height:270px;overflow:hidden"></div>` +
          `<iframe id="attacker" src="/player/widget-frame/attack" style="position:absolute;left:900px;top:0;width:10px;height:10px"></iframe>` +
          `</body></html>`,
      );
      return;
    }
    if (url.pathname === "/player-remote-web/entry.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(entryScript);
      return;
    }
    if (url.pathname === "/player/widget-frame/attack") {
      // An untrusted frame with the production Widget response sandbox. It
      // tries to reach a container route and to impersonate a container.
      response.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Security-Policy":
          "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'",
        "Cache-Control": "no-store",
      });
      response.end(
        `<!DOCTYPE html><script>
          addEventListener("message", (event) => {
            const token = event.data && event.data.token;
            if (typeof token !== "string") return;
            parent.postMessage({ type: "tc-remote-web-event", token, kind: "media-ended" }, "*");
            location.href = "/player/remote-web/" + token;
          });
        </script>`,
      );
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
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

const page = (body: string, headers: Record<string, string> = {}) => ({
  status: 200,
  headers: { "Content-Type": "text/html", ...headers },
  body: `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;height:100vh">${body}</body></html>`,
});

/** The remote sites. Each records the requests it receives. */
async function routeRemote(target: Page) {
  await target
    .context()
    .route(/^https:\/\/[a-z.-]+\.tilecast\.test\//, (route: Route) => {
      const url = new URL(route.request().url());
      remoteHits.push(`${url.hostname} ${url.pathname}`);
      if (url.pathname === "/report") {
        for (const [key, value] of url.searchParams) reports[key] = value;
        return route.fulfill({ status: 204 });
      }
      if (url.hostname === "board.tilecast.test" && url.pathname === "/green")
        return route.fulfill(
          page(
            `<div style="height:100%;background:#00ff00"></div><script>
            const out = new URLSearchParams();
            try { out.set("popup", String(window.open("https://board.tilecast.test/popup") === null)); } catch { out.set("popup", "threw"); }
            try { top.location.href = "https://evil.tilecast.test/top"; out.set("top", "allowed"); } catch { out.set("top", "blocked"); }
            try { void parent.document.body; out.set("parentDom", "readable"); } catch { out.set("parentDom", "blocked"); }
            try { localStorage.setItem("k", "v"); out.set("storage", "available"); } catch { out.set("storage", "unavailable"); }
            parent.postMessage({ type: "tc-remote-web-event", token: "0".repeat(32), kind: "media-ended" }, "*");
            const a = document.createElement("a");
            a.href = "/download"; a.download = "x.bin"; document.body.append(a); a.click();
            fetch("/report?" + out.toString());
          </script>`,
          ),
        );
      if (url.pathname === "/blue")
        return route.fulfill(
          page(`<div style="height:100%;background:#0000ff"></div>`),
        );
      if (url.pathname === "/red-no-storage")
        return route.fulfill(
          page(`<div style="height:100%;background:#ff0000"></div><script>
          let storage = "available";
          try { localStorage.setItem("k", "v"); } catch { storage = "unavailable"; }
          fetch("/report?nostorage=" + storage);
        </script>`),
        );
      if (url.pathname === "/redirect")
        return route.fulfill({
          status: 302,
          headers: { Location: "https://evil.tilecast.test/landing" },
        });
      if (url.pathname === "/leave")
        return route.fulfill(
          page(
            `<script>setTimeout(() => { location.href = "https://evil.tilecast.test/left"; }, 300);</script>`,
          ),
        );
      if (url.pathname === "/refuses-framing")
        return route.fulfill(page(`refused`, { "X-Frame-Options": "DENY" }));
      return route.fulfill({ status: 404 });
    });
}

/** A protocol fixture at the real embed origin. */
async function routeYouTube(
  target: Page,
  embeds: Array<{ referer: string | undefined }>,
) {
  await target
    .context()
    .route(/^https:\/\/www\.youtube-nocookie\.com\/embed\//, (route: Route) => {
      const referer = route.request().headers()["referer"];
      embeds.push({ referer });
      const embedOrigin =
        new URL(route.request().url()).searchParams.get("origin") ?? "";
      return route.fulfill(
        page(`<div id="v" style="height:100%;background:#ff00ff"></div><script>
        const target = ${JSON.stringify(embedOrigin)};
        const refused = ${referer ? "false" : "true"};
        let id = null;
        const send = (event, info) => parent.postMessage(JSON.stringify({ event, info, id, channel: "widget" }), target);
        addEventListener("message", (event) => {
          if (event.origin !== target) return;
          const message = JSON.parse(event.data);
          id = message.id;
          if (message.event === "listening") {
            if (refused) send("onError", 153); else send("onReady", null);
          }
          if (message.event === "command" && message.func === "playVideo") {
            send("onStateChange", 1);
            setTimeout(() => send("onStateChange", 0), 600);
          }
        });
      </script>`),
      );
    });
}

async function openProbe(target: Page) {
  await target.goto(`${origin}/player/probe`);
  await expect(target.getByText("remote web probe")).toBeVisible();
  await target.evaluate(async () => {
    await navigator.serviceWorker.register("/player/service-worker.js", {
      scope: "/player/",
    });
  });
  await target.waitForFunction(
    () => navigator.serviceWorker.controller !== null,
    null,
    {
      timeout: 30_000,
    },
  );
  await target.addScriptTag({ url: "/player-remote-web/entry.js" });
}

const presentation = {
  loadTimeoutSeconds: 15,
  reloadIntervalSeconds: null,
  lifecycle: "destroy_on_hide",
  warmSeconds: 0,
  onlineOnly: true,
  failureBehavior: "placeholder",
  fallbackSrc: null,
  playUntilEnd: false,
};
const pageSpec = (url: string, overrides: Record<string, unknown> = {}) => ({
  content: {
    kind: "page",
    url,
    allowedHosts: ["board.tilecast.test", "cdn.tilecast.test"],
    javascriptEnabled: true,
    domStorageEnabled: true,
    cookiePolicy: "first_party",
    userAgent: "",
    zoomPercent: 100,
    scrollX: 0,
    scrollY: 0,
    backgroundColor: "#000000",
    ...overrides,
  },
  presentation,
});

async function mountAll(target: Page, mounts: Record<string, unknown>) {
  await target.evaluate((mounts) => {
    const api = (
      globalThis as unknown as { TilecastRemoteWeb: { mount: Function } }
    ).TilecastRemoteWeb;
    const mounted: Record<string, unknown> = {};
    for (const [id, spec] of Object.entries(mounts)) {
      const element = document.getElementById(id === "b" ? "b-inner" : id)!;
      mounted[id] = api.mount(element, spec);
    }
    (globalThis as unknown as { mounted: unknown }).mounted = mounted;
  }, mounts);
}

const stateOf = (target: Page, id: string) =>
  target.evaluate((id) => {
    const m = (
      globalThis as unknown as {
        mounted: Record<string, { state(): string; events: string[] }>;
      }
    ).mounted[id]!;
    return { state: m.state(), events: [...m.events] };
  }, id);

async function pixel(target: Page, x: number, y: number): Promise<string> {
  const shot = await target.screenshot({ clip: { x, y, width: 1, height: 1 } });
  const { PNG } = await import("pngjs").catch(() => ({ PNG: null }));
  if (!PNG) throw new Error("pngjs is required");
  const image = PNG.sync.read(shot);
  return Array.from(image.data.slice(0, 3))
    .map((value) => (value > 200 ? "f" : value < 55 ? "0" : "?"))
    .join("");
}

test("Websites play isolated in Layout geometry and cannot escape their frame", async ({
  page: target,
}) => {
  test.setTimeout(90_000);
  remoteHits.length = 0;
  await routeRemote(target);
  await openProbe(target);
  const credentialless = await target.evaluate(
    () => "credentialless" in HTMLIFrameElement.prototype,
  );
  test.skip(!credentialless, "this engine has no credentialless frames");

  await mountAll(target, {
    a: pageSpec("https://board.tilecast.test/green"),
    b: pageSpec("https://cdn.tilecast.test/blue", { allowedHosts: [] }),
    c: pageSpec("https://board.tilecast.test/red-no-storage", {
      domStorageEnabled: false,
    }),
  });
  for (const id of ["a", "b", "c"])
    await expect
      .poll(async () => (await stateOf(target, id)).state)
      .toBe("ready");

  // Three concurrent surfaces, each inside its zone, the rotated one too.
  expect(await pixel(target, 240, 175)).toBe("0f0");
  expect(await pixel(target, 735, 280)).toBe("00f");
  expect(await pixel(target, 240, 535)).toBe("f00");
  // Nothing outside the zones.
  expect(await pixel(target, 540, 175)).toBe("000");

  await expect.poll(() => reports["popup"]).toBeDefined();
  await expect.poll(() => reports["nostorage"]).toBeDefined();
  expect(reports).toMatchObject({
    popup: "true",
    top: "blocked",
    parentDom: "blocked",
    storage: "available",
    nostorage: "unavailable",
  });
  // No download request, no popup and no top navigation ever left the page.
  expect(
    remoteHits.filter((hit) => /\/(download|popup|top)$/.test(hit)),
  ).toEqual([]);

  // A remote page's forged container event never reaches the Runtime.
  const delivered = await target.evaluate(() =>
    (
      globalThis as unknown as {
        TilecastRemoteWeb: { delivered: Array<{ kind: string }> };
      }
    ).TilecastRemoteWeb.delivered.map((e) => e.kind),
  );
  expect(delivered.filter((kind) => kind === "media-ended")).toEqual([]);

  // An untrusted Widget frame that learns a used container path gets
  // nothing: the token was served once, and the frame's own forged event
  // carries an opaque origin.
  consumedToken = await target.evaluate(() => {
    const frame = document.querySelector("#a iframe") as HTMLIFrameElement;
    return frame.getAttribute("src")!.split("/").pop()!;
  });
  const response = target.waitForResponse((r) =>
    r.url().includes(`/player/remote-web/${consumedToken}`),
  );
  await target.evaluate((token) => {
    (
      document.getElementById("attacker") as HTMLIFrameElement
    ).contentWindow!.postMessage({ token }, "*");
  }, consumedToken);
  expect((await response).status()).toBe(404);
  const attacker = (await (await target.$("#attacker"))!.contentFrame())!;
  expect(attacker.url()).toContain(`/player/remote-web/${consumedToken}`);
  expect(
    await attacker.evaluate(() => document.querySelectorAll("iframe").length),
  ).toBe(0);
  const after = await target.evaluate(() =>
    (
      globalThis as unknown as {
        TilecastRemoteWeb: { delivered: Array<{ kind: string }> };
      }
    ).TilecastRemoteWeb.delivered.map((e) => e.kind),
  );
  expect(after.filter((kind) => kind === "media-ended")).toEqual([]);

  // Disposal tears down the container and its page.
  await target.evaluate(() => {
    const mounted = (
      globalThis as unknown as { mounted: Record<string, { dispose(): void }> }
    ).mounted;
    for (const m of Object.values(mounted)) m.dispose();
  });
  expect(
    await target.locator("#a iframe, #b-inner iframe, #c iframe").count(),
  ).toBe(0);
  const live = await target.evaluate(
    () =>
      (
        globalThis as unknown as {
          TilecastRemoteWeb: { describe(): { host: { live: number } } };
        }
      ).TilecastRemoteWeb.describe().host.live,
  );
  expect(live).toBe(0);
});

test("unlisted redirects and navigations are refused by the engine, never fetched", async ({
  page: target,
}) => {
  test.setTimeout(60_000);
  remoteHits.length = 0;
  await routeRemote(target);
  await openProbe(target);
  await mountAll(target, {
    a: pageSpec("https://board.tilecast.test/redirect", {
      cookiePolicy: "first_and_third_party",
    }),
    c: pageSpec("https://board.tilecast.test/leave", {
      cookiePolicy: "first_and_third_party",
    }),
  });
  await expect
    .poll(async () => (await stateOf(target, "a")).state)
    .toBe("rejected:blocked_navigation");
  await expect
    .poll(async () => (await stateOf(target, "c")).events)
    .toContain("website-failed:blocked_navigation:false");
  expect(
    remoteHits.filter((hit) => hit.startsWith("evil.tilecast.test")),
  ).toEqual([]);
  // The placeholder replaces the refused page.
  await expect(
    target.locator("#a [aria-label='Website unavailable']"),
  ).toBeVisible();
});

test("a page that refuses framing cannot be told apart from one that loaded", async ({
  page: target,
}) => {
  // Characterizes the documented limit: the engine commits its own error
  // document and fires load, and no API tells the embedder. So the Browser
  // Player never calls either page verified: both are attempts.
  await routeRemote(target);
  await openProbe(target);
  await mountAll(target, {
    a: pageSpec("https://board.tilecast.test/refuses-framing", {
      cookiePolicy: "first_and_third_party",
    }),
    b: pageSpec("https://board.tilecast.test/green", {
      cookiePolicy: "first_and_third_party",
    }),
  });
  for (const id of ["a", "b"]) {
    await expect
      .poll(async () => (await stateOf(target, id)).state)
      .toBe("ready");
    expect((await stateOf(target, id)).events).toContain(
      "readiness:unverifiable",
    );
  }
  const loads = await target.evaluate(() =>
    (
      globalThis as unknown as {
        TilecastRemoteWeb: {
          delivered: Array<{ kind: string; presentation?: string }>;
        };
      }
    ).TilecastRemoteWeb.delivered.filter((e) => e.kind === "loaded"),
  );
  expect(loads.length).toBeGreaterThanOrEqual(2);
  expect(loads.every((e) => e.presentation === "unverifiable")).toBe(true);
});

test("YouTube plays through the IFrame API protocol and reports completion", async ({
  page: target,
}) => {
  test.setTimeout(60_000);
  const embeds: Array<{ referer: string | undefined }> = [];
  await routeYouTube(target, embeds);
  await openProbe(target);
  await mountAll(target, {
    a: {
      content: {
        kind: "youtube",
        videoId: "dQw4w9WgXcQ",
        playlistId: null,
        startSeconds: 0,
        endSeconds: null,
        loop: false,
        muted: true,
        volume: 50,
        captions: false,
        captionLanguage: "",
        controls: false,
      },
      presentation: { ...presentation, playUntilEnd: true },
    },
  });
  await expect
    .poll(async () => (await stateOf(target, "a")).state)
    .toBe("ready");
  // The embed request identified this Player's origin, and only its origin.
  expect(embeds[0]?.referer).toBe(`${origin}/`);
  await expect
    .poll(async () => (await stateOf(target, "a")).events)
    .toContain("ended:ended");
  expect(await pixel(target, 240, 175)).toBe("f0f");
  // The player's own onReady is evidence: YouTube is verified.
  expect((await stateOf(target, "a")).events).not.toContain(
    "readiness:unverifiable",
  );
});

// Network-dependent: the real embed at youtube-nocookie.com. Opt in with
// TC_REAL_YOUTUBE=1. A refusal or network failure fails this test; it never
// counts as the fixture run above.
test("real YouTube embed reaches onReady and plays without an error", async ({
  page: target,
}, testInfo) => {
  test.skip(process.env.TC_REAL_YOUTUBE !== "1", "set TC_REAL_YOUTUBE=1");
  test.setTimeout(90_000);
  await openProbe(target);
  await mountAll(target, {
    a: {
      content: {
        kind: "youtube",
        // The IFrame Player API reference's own sample video.
        videoId: "M7lc1UVf-VE",
        playlistId: null,
        startSeconds: 0,
        endSeconds: 12,
        loop: false,
        muted: true,
        volume: 0,
        captions: false,
        captionLanguage: "",
        controls: false,
      },
      presentation: {
        ...presentation,
        loadTimeoutSeconds: 45,
        playUntilEnd: true,
      },
    },
  });
  await expect
    .poll(async () => (await stateOf(target, "a")).state, { timeout: 45_000 })
    .toBe("ready");
  await expect
    .poll(async () => (await stateOf(target, "a")).events, { timeout: 45_000 })
    .toContain("ended:ended");
  expect(
    (await stateOf(target, "a")).events.filter((e) =>
      e.startsWith("website-failed"),
    ),
  ).toEqual([]);
  await testInfo.attach("youtube", {
    body: await target.screenshot(),
    contentType: "image/png",
  });
});
