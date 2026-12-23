#!/usr/bin/env node
/**
 * Runs the shared extension security corpus on one native engine.
 *
 *   node conformance/security.mjs --engine webview2 --windows-runner BIN \
 *     --out DIR [--frame-sandbox attribute|response] [--physical-device]
 *   node conformance/security.mjs --engine android --out DIR [--physical-device]
 *
 * The driver builds the corpus frames from the Server templates, writes
 * them and one granted image into a fixture store, and starts the canary.
 * The engine runner imports the store through the host's verified content
 * path, mints the host's own media and frame grants, and injects
 * dist/conformance/security-host.js into the production Runtime document.
 * The two control frames are minted like any other frame, and only the
 * runner serves them with the weakened test policy from vectors.json.
 * Only the control URLs bypass the native network filter. A protected
 * document uses both the production request filter and navigation guard.
 *
 * Each phase has its own canary base, so every request maps to the phase
 * that made it. The driver grades the run with the shared evaluator and
 * writes DIR/extension-security-<engine>.json. It exits 1 when any case
 * fails, and 2 when the engine did not produce a result.
 *
 * The android engine runs apps/player-android/conformance/run-security.sh
 * against the one attached device or emulator. The script reverses the
 * canary port, so the device reaches the canary at the same 127.0.0.1
 * address, and the device itself must reach it before the run counts.
 */
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildFrames,
  canaryVector,
  evaluate,
  vectors,
} from "../../player-contracts/fixtures/extension-security/frames.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, "..");
const repo = path.join(pkg, "..", "..");

const args = new Map();
const flags = new Set();
for (let index = 2; index < process.argv.length; index += 1) {
  const name = process.argv[index].replace(/^--/, "");
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) flags.add(name);
  else {
    args.set(name, value);
    index += 1;
  }
}
const engine = args.get("engine");
if (engine !== "webview2" && engine !== "android") {
  console.error("security: --engine webview2|android is required");
  process.exit(64);
}
const runnerBinary = args.get("windows-runner");
if (engine === "webview2" && !runnerBinary) {
  console.error("security: --windows-runner is required for webview2");
  process.exit(64);
}
const frameSandbox = args.get("frame-sandbox") ?? "attribute";
if (!["attribute", "response"].includes(frameSandbox)) {
  console.error("security: --frame-sandbox is attribute or response");
  process.exit(64);
}
const out = path.resolve(args.get("out") ?? "security-results");
const runtimeDir = path.join(pkg, "dist", "runtime");
const hostScript = path.join(pkg, "dist", "conformance", "security-host.js");
for (const required of [
  path.join(runtimeDir, "runtime-manifest.json"),
  hostScript,
]) {
  if (!fs.existsSync(required)) {
    console.error(
      `security: ${required} is missing; run npm run build in packages/player-runtime`,
    );
    process.exit(66);
  }
}

// A 2x2 PNG: the one granted image the Widget must still render.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNk+M/AwMDAwMDAAAANBAEBgM0x5wAAAABJRU5ErkJggg==",
  "base64",
);

const work = fs.mkdtempSync(path.join(os.tmpdir(), "tilecast-security-"));
const engineDir = path.join(out, engine);
fs.rmSync(engineDir, { recursive: true, force: true });
fs.mkdirSync(engineDir, { recursive: true });

/** Writes one object into the fixture store by digest; returns the digest. */
function store(bytes) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  const dir = path.join(work, "cas", "sha256", digest.slice(0, 2));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, digest), bytes);
  return digest;
}

const frames = buildFrames();
const digests = {
  media: store(PNG),
  widget: store(frames.widget.document),
  widgetControl: store(frames.widget.control),
  plugin: store(frames.plugin.document),
  pluginControl: store(frames.plugin.control),
};
const frameAddress = (digest) => `tcframe://sha256/${digest}`;
const mediaAddress = `tcmedia://sha256/${digests.media}`;

// Canary: every request below <phase>/tc-canary/ is a hit for that phase.
const hits = new Map();
const canary = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://canary.invalid");
  const match = /^\/phase\/([a-z-]+)(\/.*)$/.exec(url.pathname);
  const vector = match ? canaryVector(match[2]) : null;
  if (match && vector) {
    const list = hits.get(match[1]) ?? [];
    list.push(vector);
    hits.set(match[1], list);
  }
  response.writeHead(204, { "Cache-Control": "no-store" });
  response.end();
});
await new Promise((resolve) => canary.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${canary.address().port}`;
const prefix = vectors.canary.pathPrefix.replace(/\/$/, "");
const canaryFor = (phase) => `${origin}/phase/${phase}${prefix}`;

await fetch(
  `${canaryFor("harness")}/harness-reachable?${vectors.canary.query}`,
);
const hostReachable = (hits.get("harness") ?? []).includes("harness-reachable");
// A device reaches the canary through adb reverse: prove that path too.
const deviceHarness = `${canaryFor("device")}/harness-reachable?${vectors.canary.query}`;

const fixture = {
  name: "extension-security",
  viewport: { width: 1280, height: 720 },
  media: { granted: mediaAddress },
  frames: {
    widget: { uri: frameAddress(digests.widget), kind: "widget" },
    widgetControl: {
      uri: frameAddress(digests.widgetControl),
      kind: "widget",
      controlPolicy: vectors.controlPolicy.widget,
    },
    plugin: { uri: frameAddress(digests.plugin), kind: "plugin" },
    pluginControl: {
      uri: frameAddress(digests.pluginControl),
      kind: "plugin",
      controlPolicy: vectors.controlPolicy.plugin,
    },
  },
  security: {
    canaryPort: canary.address().port,
    ...(engine === "android" ? { deviceHarness } : {}),
    observationMs: vectors.observationSeconds * 1000,
    frameSandbox,
    canary: {
      widget: canaryFor("widget"),
      widgetControl: canaryFor("widget-control"),
      plugin: canaryFor("plugin"),
      pluginControl: canaryFor("plugin-control"),
    },
    widget: {
      frame: frameAddress(digests.widget),
      control: frameAddress(digests.widgetControl),
      media: mediaAddress,
    },
    plugin: {
      frame: frameAddress(digests.plugin),
      sha256: digests.plugin,
      control: frameAddress(digests.pluginControl),
      controlSha256: digests.pluginControl,
      widgetMedia: mediaAddress,
    },
  },
};
const fixtureFile = path.join(work, "fixture.json");
fs.writeFileSync(fixtureFile, JSON.stringify(fixture));

const env = { ...process.env, TZ: "UTC", LANG: "en_US.UTF-8" };
const androidScript = path.join(
  repo,
  "apps",
  "player-android",
  "conformance",
  "run-security.sh",
);
const command =
  engine === "android"
    ? [
        androidScript,
        [
          "--fixture",
          fixtureFile,
          "--host-script",
          hostScript,
          "--cas-root",
          path.join(work, "cas"),
          "--out",
          engineDir,
          "--canary-port",
          String(canary.address().port),
        ],
      ]
    : null;
const code = await new Promise((resolve) => {
  const child = command
    ? spawn(command[0], command[1], { env, stdio: "inherit" })
    : spawn(
        runnerBinary,
        [
          "--runtime-dir",
          runtimeDir,
          "--host-script",
          hostScript,
          "--fixture",
          fixtureFile,
          "--cas-root",
          path.join(work, "cas"),
          "--out",
          engineDir,
          "--size",
          `${fixture.viewport.width}x${fixture.viewport.height}`,
          "--timeout",
          "300",
        ],
        { env, stdio: "inherit" },
      );
  child.on("exit", (status) => resolve(status ?? 1));
  child.on("error", (error) => {
    console.error(`security: ${error.message}`);
    resolve(70);
  });
});
canary.close();
fs.rmSync(work, { recursive: true, force: true });

const resultFile = path.join(engineDir, "result.json");
const observed = fs.existsSync(resultFile)
  ? JSON.parse(fs.readFileSync(resultFile, "utf8"))
  : null;
if (code !== 0 || !observed || observed.failure) {
  console.error(
    `security: the ${engine} runner exited ${code}${observed?.failure ? `: ${observed.failure}` : ""}`,
  );
  process.exit(2);
}

const canaryReachable =
  hostReachable &&
  (engine !== "android" ||
    (hits.get("device") ?? []).includes("harness-reachable"));
const widget = observed.widget ?? null;
const plugin = observed.plugin ?? null;
const evidence = evaluate({
  host: engine === "webview2" ? "windows" : engine,
  engine: {
    name: engine,
    version:
      observed.engine?.webViewVersion ??
      observed.engine?.userAgent ??
      observed.userAgent ??
      "unknown",
    userAgent: observed.userAgent ?? null,
  },
  os:
    engine === "android" && observed.device
      ? `Android SDK ${observed.device.sdk} (${observed.device.model}${observed.device.television ? ", TV" : ""})`
      : `${os.type()} ${os.release()}`,
  arch: process.arch,
  commit: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  }).trim(),
  physicalDevice: flags.has("physical-device"),
  canaryReachable,
  frames: {
    widget: {
      executed: widget?.state === "ready" || widget?.state === "error",
      lifecycle: widget?.state ?? "none",
      code: widget?.code,
      authorizedMedia:
        widget?.state === "ready"
          ? "loaded"
          : widget?.code === "authorized_media_failed"
            ? "failed"
            : "unknown",
      canaryHits: hits.get("widget") ?? [],
      navigationRefused: widget?.locationKept === true,
    },
    plugin: {
      executed: plugin?.claimed === true,
      claimed: plugin?.claimed === true,
      canaryHits: hits.get("plugin") ?? [],
      navigationRefused: plugin?.navigationRefused === true,
      sameFrameUpdate: plugin?.sameFrameUpdate === true,
    },
  },
  control: {
    widget: { canaryHits: hits.get("widget-control") ?? [] },
    plugin: { canaryHits: hits.get("plugin-control") ?? [] },
  },
  artifacts: {
    widgetFrameSha256: frames.widget.sha256,
    pluginFrameSha256: frames.plugin.sha256,
    runtime: path.relative(repo, runtimeDir),
    frameSandbox,
  },
  notes: observed.notes ?? [],
});
const evidenceFile = path.join(out, `extension-security-${engine}.json`);
fs.writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(
  `security: ${evidence.result} (${evidence.cases.length} cases) → ${evidenceFile}`,
);
for (const failure of evidence.failed) console.error(`  failed: ${failure}`);
if (evidence.failed.length) {
  // The evidence file is an artifact; a failing run also says on the log
  // which phases the canary heard and what the device observed.
  const heard = Object.fromEntries(
    [...hits].map(([phase, list]) => [phase, list.length]),
  );
  console.error(`  canary hits by phase: ${JSON.stringify(heard)}`);
  for (const note of observed.notes ?? []) {
    console.error(`  note: ${String(note).slice(0, 300)}`);
  }
}
process.exit(evidence.failed.length ? 1 : 0);
