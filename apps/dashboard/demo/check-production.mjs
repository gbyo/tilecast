import { readFile, readdir } from "node:fs/promises";
import assert from "node:assert/strict";

for (const file of await readdir("dist", { recursive: true })) {
  assert(!file.endsWith("mockServiceWorker.js"));
  if (!/\.(js|html|json)$/.test(file)) continue;
  const source = await readFile("dist/" + file, "utf8");
  assert.doesNotMatch(
    source,
    /mockServiceWorker\.js|setupWorker\(|tilecast\.public-demo\.|de300005-0000-4000-8000-000000000105|screens\/simulated|msw:active-clients|demo_unsupported/,
    file,
  );
}

// The initial link and both color-scheme variants must use emitted assets,
// not the old stable URLs or inline data URLs.
const html = await readFile("dist/index.html", "utf8");
const light = html.match(/href="(\/assets\/favicon-[\w-]+\.png)"/)?.[1];
assert(light, "missing fingerprinted light favicon");
assert.deepEqual(
  await readFile("dist" + light),
  await readFile("icons/favicon.png"),
);
const dark = (await readdir("dist/assets")).find((name) =>
  /^favicon-dark-[\w-]+\.png$/.test(name),
);
assert(dark, "missing fingerprinted dark favicon");
assert.deepEqual(
  await readFile("dist/assets/" + dark),
  await readFile("icons/favicon-dark.png"),
);
