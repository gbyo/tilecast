// Writes apps/docs/public/product-tour/manifest.json from the recordings,
// removes assets no recording references, and checks that every recording is
// self-contained. Run after record.spec.ts; `make record-product-tour` does.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(here, "../../apps/docs/public/product-tour");
const chapters = ["overview", "create", "schedule", "manage"];
const themes = ["light", "dark"];

const referenced = new Set();
const manifest = {
  schemaVersion: 1,
  // What the recordings show, so a reader knows when they are out of date.
  capturedAt: new Date().toISOString(),
  scenario: "ninety-six",
  studioCommit: execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  viewport: { width: 1440, height: 900 },
  chapters: [],
};
for (const id of chapters) {
  const chapter = { id, recordings: {}, durations: {} };
  for (const theme of themes) {
    const file = `${id}.${theme}.json`;
    const text = readFileSync(join(output, file), "utf8");
    if (/https?:\/\/(localhost|127\.0\.0\.1)/.test(text))
      throw new Error(`${file} still references the recording server.`);
    if (/tc_device_|Bearer\s/.test(text))
      throw new Error(`${file} contains a credential.`);
    for (const [, asset] of text.matchAll(
      /\/product-tour\/assets\/([0-9a-f]{20}\.[a-z0-9]+)/g,
    ))
      referenced.add(asset);
    const events = JSON.parse(text);
    if (events[0]?.type !== 4 || events[1]?.type !== 2)
      throw new Error(`${file} does not start with a full snapshot.`);
    const timestamps = events.map((event) => event.timestamp);
    chapter.recordings[theme] = file;
    chapter.durations[theme] =
      Math.max(...timestamps) - Math.min(...timestamps);
  }
  manifest.chapters.push(chapter);
}
const assets = readdirSync(join(output, "assets"));
for (const asset of referenced) {
  if (!assets.includes(asset))
    throw new Error(`Missing packaged asset ${asset}.`);
}
let removed = 0;
for (const asset of assets) {
  if (!referenced.has(asset)) {
    rmSync(join(output, "assets", asset));
    removed++;
  }
}
writeFileSync(
  join(output, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
console.log(
  `manifest.json: ${manifest.chapters.length} chapters, ${referenced.size} assets, ${removed} unused assets removed`,
);
