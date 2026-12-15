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
