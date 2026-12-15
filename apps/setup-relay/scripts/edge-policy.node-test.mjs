import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { edgePolicy } from "./edge-policy.mjs";

test("edge rules cover every Worker route and only exempt exact static assets", () => {
  const directory = mkdtempSync(join(tmpdir(), "tilecast-edge-policy-"));
  try {
    mkdirSync(join(directory, "fonts"));
    for (const name of [
      "index.html",
      "setup.js",
      "_headers",
      "fonts/geist.css",
    ]) {
      writeFileSync(join(directory, name), "");
    }
    const { customRule, rateLimitRule } = edgePolicy(directory);
    const paths = '{"/" "/fonts/geist.css" "/index.html" "/setup.js"}';
    const workerPaths = '{"/v2/rendezvous" "/healthz"}';
    assert.equal(
      customRule.expression,
      `(http.host eq "setup.tilecast.org" and not ((http.request.method in {"GET" "HEAD"} and http.request.uri.path in ${paths} and raw.http.request.uri.path in ${paths}) or (http.request.uri.path in ${workerPaths} and raw.http.request.uri.path in ${workerPaths})))`,
    );
    assert.equal(customRule.action, "block");
    assert.equal(
      rateLimitRule.expression,
      `(http.request.uri.path in ${workerPaths})`,
    );
    assert.equal(rateLimitRule.ratelimit.requests_per_period, 10);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
