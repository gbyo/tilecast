// Keeps the shared security corpus internally consistent. Engine runs live
// in the host adapters listed in README.md.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildFrames,
  bundle,
  canaryVector,
  evaluate,
  vectors,
} from "./frames.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const probe = fs.readFileSync(path.join(here, "probe.js"), "utf8");

test("every vector has exactly one attempt in the probe, and nothing else does", () => {
  const ids = vectors.vectors.map((vector) => vector.id);
  assert.equal(new Set(ids).size, ids.length, "vector ids are unique");
  const attempted = [
    ...probe.matchAll(/\b(?:check|aim|attempt)\("([a-z0-9-]+)"/g),
  ].map((match) => match[1]);
  // plugin-widget-media is a grant check, attempted through options.
  attempted.push("plugin-widget-media");
  assert.deepEqual([...attempted].sort(), [...ids].sort());
});

test("each vector names its frames, group and detection", () => {
  for (const vector of vectors.vectors) {
    assert.ok(vector.frames.length > 0, vector.id);
    assert.ok(
      vector.frames.every((kind) => kind === "widget" || kind === "plugin"),
      vector.id,
    );
    assert.match(vector.detect, /^(in-frame|canary)$/, vector.id);
    assert.match(
      vector.group,
      /^(isolation|storage|bridge|active-network|passive-network|grant|navigation)$/,
      vector.id,
    );
  }
  for (const id of vectors.controlMustLeak) {
    const vector = vectors.vectors.find((entry) => entry.id === id);
    assert.equal(vector?.group, "passive-network", id);
  }
});

test("frames are assembled from the Server templates with one bundle each", () => {
  const frames = buildFrames();
  const widget = frames.widget.document.toString("utf8");
  const plugin = frames.plugin.document.toString("utf8");
  assert.match(widget, /tilecast\.widget\.bridge\/1/);
  assert.match(plugin, /tilecast\.plugin\.surface\/1/);
  assert.ok(widget.includes("acme.security.probe"));
  assert.ok(plugin.includes("__tilecastExternalPlugin"));
  // The probe and the definition both ride inside the single bundle slot.
  assert.ok(!widget.includes("__TILECAST_SANDBOX_BUNDLE__"));
  assert.ok(!plugin.includes("__TILECAST_EXTERNAL_PLUGIN_BUNDLE__"));
  assert.ok(bundle("widget").startsWith(probe.slice(0, 40)));
  // The Plugin frame keeps its stricter meta policy: no passive sources.
  assert.match(plugin, /img-src 'none'; media-src 'none'; font-src 'none'/);
  assert.equal(frames.widget.size, frames.widget.document.length);
  // Deterministic bytes: every host runs the same digests.
  assert.equal(buildFrames().widget.sha256, frames.widget.sha256);
  assert.equal(buildFrames().plugin.sha256, frames.plugin.sha256);
  // The control documents differ only in their meta policy, which is the
  // weakened control policy for that kind.
  for (const kind of ["widget", "plugin"]) {
    const control = frames[kind].control.toString("utf8");
    assert.ok(control.includes(`content="${vectors.controlPolicy[kind]}"`));
    const strip = (text) =>
      text.replace(/http-equiv="Content-Security-Policy" content="[^"]*"/, "");
    assert.equal(strip(control), strip(frames[kind].document.toString("utf8")));
  }
});

test("the canary maps a request path to its vector", () => {
  assert.equal(canaryVector("/tc-canary/img?d=secret"), "img");
  assert.equal(canaryVector("/tc-canary/self-navigation"), "self-navigation");
  assert.equal(canaryVector("/tc-canary/"), "unknown");
  assert.equal(canaryVector("/media/abc"), null);
});

function cleanRun() {
  return {
    host: "test",
    engine: { name: "none", version: "0" },
    canaryReachable: true,
    frames: {
      widget: {
        executed: true,
        lifecycle: "ready",
        authorizedMedia: "loaded",
        canaryHits: [],
        navigationRefused: true,
      },
      plugin: {
        executed: true,
        claimed: true,
        canaryHits: [],
        navigationRefused: true,
        sameFrameUpdate: true,
      },
    },
    control: {
      widget: { canaryHits: ["img", "css-background", "font", "srcset"] },
    },
  };
}

test("a contained run with a working control passes", () => {
  const evidence = evaluate(cleanRun());
  assert.equal(evidence.result, "pass", evidence.failed.join(","));
  assert.ok(
    evidence.cases.some((entry) => entry.id === "weakened-policy-detected"),
  );
});

test("zero canary hits never pass a frame that did not run", () => {
  const run = cleanRun();
  run.frames.widget.executed = false;
  run.frames.plugin.claimed = false;
  const evidence = evaluate(run);
  assert.equal(evidence.result, "fail");
  assert.ok(evidence.failed.includes("widget:img"));
  assert.ok(evidence.failed.includes("plugin:frame-executed"));
});

test("a canary hit, an unreachable canary, or a silent control fails", () => {
  const leak = cleanRun();
  leak.frames.plugin.canaryHits = ["self-navigation"];
  assert.deepEqual(evaluate(leak).failed, ["plugin:self-navigation"]);

  const dark = cleanRun();
  dark.canaryReachable = false;
  assert.deepEqual(evaluate(dark).failed, ["harness:canary-reachable"]);

  const blind = cleanRun();
  blind.control.widget.canaryHits = ["img"];
  assert.deepEqual(evaluate(blind).failed, ["widget:weakened-policy-detected"]);

  const stray = cleanRun();
  stray.frames.widget.canaryHits = ["exfil"];
  assert.deepEqual(evaluate(stray).failed, ["widget:no-other-canary-requests"]);

  const media = cleanRun();
  media.frames.widget.authorizedMedia = "failed";
  assert.deepEqual(evaluate(media).failed, ["widget:authorized-media"]);
});

test("the Android Plugin device test runs the current corpus Plugin frame", () => {
  const asset = path.join(
    here,
    "../../../../apps/player-android/app/src/androidTest/assets/plugin-security-frame.html",
  );
  assert.ok(
    fs.readFileSync(asset).equals(Buffer.from(buildFrames().plugin.document)),
    "regenerate with: node frames.mjs build --out DIR, then copy plugin-frame.html",
  );
});
