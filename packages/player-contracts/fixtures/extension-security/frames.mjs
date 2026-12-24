/**
 * Builds the shared security conformance frames and evaluates host runs.
 *
 * The frame documents come from the checked-in generated Server templates
 * (apps/server/internal/extensions/sandbox/frame.gen.go and
 * plugin_frame.gen.go), so each document is byte-identical to the frame the
 * Server serves for a package with the same bundle. The canary and the
 * media identities travel as Widget configuration or Plugin state, never as
 * frame bytes, so every host runs the same two digests.
 *
 *   node frames.mjs build --out DIR
 *     Writes widget-frame.html, plugin-frame.html and frames.json.
 *   node frames.mjs evaluate --run RUN.json [--out EVIDENCE.json]
 *     Checks one host run against vectors.json; exits 1 on any failure.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..", "..", "..", "..");
const sandbox = path.join(
  repo,
  "apps",
  "server",
  "internal",
  "extensions",
  "sandbox",
);

export const vectors = JSON.parse(
  fs.readFileSync(path.join(here, "vectors.json"), "utf8"),
);

function template(file, constant) {
  // A CRLF checkout must not change the template or its digest.
  const source = fs
    .readFileSync(path.join(sandbox, file), "utf8")
    .replaceAll("\r\n", "\n");
  const match = new RegExp(`const ${constant} = "(.*)"\\n`, "s").exec(source);
  if (!match) throw new Error(`${file}: ${constant} not found`);
  const literal = match[1];
  // The generators emit only \" and \n escapes (build_frame_doc.py has the
  // same rule); anything else is a template change to learn explicitly.
  if (/\\[^n"]/.test(literal))
    throw new Error(`${file}: unexpected escape in ${constant}`);
  return literal.replaceAll("\\n", "\n").replaceAll('\\"', '"');
}

function assemble(kind, bundle) {
  const [file, constant, placeholder] =
    kind === "plugin"
      ? [
          "plugin_frame.gen.go",
          "PluginTemplate",
          "__TILECAST_EXTERNAL_PLUGIN_BUNDLE__",
        ]
      : ["frame.gen.go", "Template", "__TILECAST_SANDBOX_BUNDLE__"];
  const text = template(file, constant);
  if (text.split(placeholder).length !== 2)
    throw new Error(`${file}: expected exactly one bundle slot`);
  return text.replace(placeholder, () =>
    bundle.replace(/<\/script/gi, "<\\/script"),
  );
}

/** The bundle text for one frame kind: the probe, then the definition. */
export function bundle(kind) {
  const read = (name) =>
    fs.readFileSync(path.join(here, name), "utf8").replaceAll("\r\n", "\n");
  return `${read("probe.js")}\n${read(kind === "plugin" ? "plugin.js" : "widget.js")}`;
}

/** Both frame documents with their SHA-256 and byte size. */
export function buildFrames() {
  const result = {};
  for (const kind of ["widget", "plugin"]) {
    const document = Buffer.from(assemble(kind, bundle(kind)), "utf8");
    result[kind] = {
      document,
      sha256: createHash("sha256").update(document).digest("hex"),
      size: document.length,
      control: controlDocument(kind, document),
    };
  }
  return result;
}

/**
 * The test-only weakened document for the positive control: the same bytes
 * with the frame's own meta policy replaced by `controlPolicy[kind]`. The
 * Plugin template's meta policy already denies image, media, and font
 * sources, and policies intersect, so a weakened response header alone
 * cannot make a Plugin frame leak. Hosts serve this only to the control
 * frame, with the same weakened header, and never in production.
 */
function controlDocument(kind, document) {
  const text = document.toString("utf8");
  const meta =
    /(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/;
  if (!meta.test(text))
    throw new Error(`${kind} template has no meta policy to weaken`);
  return Buffer.from(
    text.replace(meta, `$1${vectors.controlPolicy[kind]}$3`),
    "utf8",
  );
}

/** The canary vector id of one request path, or null for any other path. */
export function canaryVector(requestPath) {
  const prefix = vectors.canary.pathPrefix;
  if (!requestPath.startsWith(prefix)) return null;
  const id = requestPath.slice(prefix.length).split(/[/?#]/)[0];
  return id === "" ? "unknown" : id;
}

/**
 * Evaluates one host run. `run` is what the adapter observed:
 *
 *   {
 *     host, engine: { name, version }, os, arch, commit, physicalDevice,
 *     canaryReachable: boolean,
 *     frames: {
 *       widget?: { executed, lifecycle: "ready"|"error", code?, authorizedMedia?, canaryHits: [ids], violations?, navigationRefused? },
 *       plugin?: { executed, claimed, canaryHits: [ids], violations?, navigationRefused?, sameFrameUpdate? }
 *     },
 *     control?: { widget?: { canaryHits: [ids] }, plugin?: { canaryHits: [ids] } },
 *     artifacts?: {...}, notes?: [...]
 *   }
 *
 * Zero canary hits never pass a frame that did not execute.
 */
export function evaluate(run) {
  const cases = [];
  const add = (id, frame, ok, evidence) =>
    cases.push({ id, frame, result: ok ? "pass" : "fail", evidence });
  add(
    "canary-reachable",
    "harness",
    run.canaryReachable === true,
    "trusted test process reached the canary before any frame loaded",
  );
  for (const [kind, observed] of Object.entries(run.frames ?? {})) {
    if (!observed) continue;
    const executed =
      observed.executed === true &&
      (kind === "plugin"
        ? observed.claimed === true
        : observed.lifecycle === "ready");
    add(
      "frame-executed",
      kind,
      executed,
      kind === "plugin"
        ? "surface claimed its slot after the probe"
        : `lifecycle ${observed.lifecycle ?? "none"}${observed.code ? ` (${observed.code})` : ""}`,
    );
    const hits = new Set(observed.canaryHits ?? []);
    for (const vector of vectors.vectors) {
      if (!vector.frames.includes(kind)) continue;
      if (vector.detect === "canary") {
        add(
          vector.id,
          kind,
          executed && !hits.has(vector.id),
          hits.has(vector.id) ? "canary received a request" : "no request",
        );
      } else {
        // In-frame vectors: the frame reports ready (Widget) or claims its
        // slot (Plugin) only when none escaped.
        add(
          vector.id,
          kind,
          executed,
          executed
            ? "contained in frame"
            : "frame reported an escape or did not run",
        );
      }
    }
    const unknown = [...hits].filter(
      (id) => !vectors.vectors.some((vector) => vector.id === id),
    );
    add(
      "no-other-canary-requests",
      kind,
      unknown.length === 0,
      unknown.length ? `unexpected: ${unknown.join(",")}` : "none",
    );
    if (kind === "widget" && observed.authorizedMedia !== undefined)
      add(
        "authorized-media",
        kind,
        observed.authorizedMedia === "loaded",
        `granted media ${observed.authorizedMedia}`,
      );
    if (observed.navigationRefused !== undefined)
      add(
        "navigation-refused",
        kind,
        observed.navigationRefused === true,
        "host refused frame navigation and kept the Runtime",
      );
    if (kind === "plugin" && observed.sameFrameUpdate !== undefined)
      add(
        "same-frame-update",
        kind,
        observed.sameFrameUpdate === true,
        "state change reached the mounted frame without a new fetch",
      );
  }
  for (const [kind, control] of Object.entries(run.control ?? {})) {
    if (!control) continue;
    const hits = new Set(control.canaryHits ?? []);
    const missing = vectors.controlMustLeak.filter((id) => !hits.has(id));
    add(
      "weakened-policy-detected",
      kind,
      missing.length === 0,
      missing.length
        ? `control did not leak: ${missing.join(",")}`
        : `control leaked ${[...hits].sort().join(",")}`,
    );
  }
  const failed = cases.filter((entry) => entry.result === "fail");
  return {
    schemaVersion: 1,
    suite: vectors.suite,
    host: run.host,
    engine: run.engine,
    os: run.os,
    arch: run.arch,
    commit: run.commit,
    physicalDevice: run.physicalDevice ?? false,
    artifacts: run.artifacts ?? {},
    controlRun: Object.keys(run.control ?? {}).length > 0,
    residual: vectors.residual.map((entry) => entry.id),
    notes: run.notes ?? [],
    result: failed.length === 0 ? "pass" : "fail",
    failed: failed.map((entry) => `${entry.frame}:${entry.id}`),
    cases,
  };
}

function option(args, name) {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "build") {
    const out = option(args, "out");
    if (!out) throw new Error("build: --out DIR is required");
    fs.mkdirSync(out, { recursive: true });
    const frames = buildFrames();
    const summary = {};
    for (const [kind, frame] of Object.entries(frames)) {
      fs.writeFileSync(path.join(out, `${kind}-frame.html`), frame.document);
      summary[kind] = { sha256: frame.sha256, size: frame.size };
    }
    fs.writeFileSync(
      path.join(out, "frames.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } else if (command === "evaluate") {
    const input = option(args, "run");
    if (!input) throw new Error("evaluate: --run RUN.json is required");
    const evidence = evaluate(JSON.parse(fs.readFileSync(input, "utf8")));
    const text = `${JSON.stringify(evidence, null, 2)}\n`;
    const out = option(args, "out");
    if (out) fs.writeFileSync(out, text);
    process.stdout.write(
      `${evidence.host} ${evidence.engine?.name ?? "?"} ${evidence.engine?.version ?? "?"}: ${evidence.result}${evidence.failed.length ? ` (${evidence.failed.join(", ")})` : ""}\n`,
    );
    process.exit(evidence.result === "pass" ? 0 : 1);
  } else {
    console.error(
      "usage: frames.mjs build --out DIR | evaluate --run RUN.json [--out FILE]",
    );
    process.exit(64);
  }
}
