import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { engineFailure } from "./engine-process.mjs";

test("a missing executable reports the actual process startup error", () => {
  const child = spawnSync(`${process.execPath}.missing-conformance-engine`, []);
  assert.match(engineFailure(child, null), /process startup failed \(ENOENT\)/);
});

test("distinguishes a signal, nonzero exit, missing result and fixture failure", () => {
  assert.equal(
    engineFailure({ signal: "SIGTERM" }, null),
    "process terminated by SIGTERM",
  );
  assert.equal(
    engineFailure({ status: 7 }, null),
    "process exited with code 7",
  );
  assert.equal(engineFailure({ status: 0 }, null), "no result");
  assert.equal(
    engineFailure({ status: 1 }, { failure: "render failed" }),
    "render failed",
  );
  assert.equal(engineFailure({ status: 0 }, {}), null);
});
