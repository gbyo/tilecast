// Writes apps/docs/public/product-tour/manifest.json from the recordings,
// removes assets no recording references, and checks that every recording is
// self-contained. Run after record.spec.ts; `make record-product-tour` does.
// Name the chapters you recorded to keep the provenance of the others.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(here, "../../apps/docs/public/product-tour");
// Each chapter and the demo scenario it records.
const chapters = {
  overview: "ninety-six",
  create: "northward",
  schedule: "ninety-six",
  manage: "ninety-six",
};
const themes = ["light", "dark"];

const recorded = process.argv.slice(2);
for (const id of recorded)
  if (!(id in chapters)) throw new Error(`There is no ${id} chapter.`);
const previous = JSON.parse(
  readFileSync(join(output, "manifest.json"), "utf8"),
);

const referenced = new Set();
const manifest = {
  schemaVersion: 2,
  viewport: { width: 1440, height: 900 },
  chapters: [],
};
for (const [id, scenario] of Object.entries(chapters)) {
  // What the recording shows, so a reader knows when it is out of date.
  const provenance =
    recorded.length && !recorded.includes(id)
      ? previous.chapters.find((chapter) => chapter.id === id)
      : {
          scenario,
          capturedAt: new Date().toISOString(),
          studioCommit: execFileSync("git", ["rev-parse", "--short", "HEAD"], {
            encoding: "utf8",
          }).trim(),
        };
  const chapter = {
    id,
    scenario: provenance.scenario,
    capturedAt: provenance.capturedAt,
    studioCommit: provenance.studioCommit,
    recordings: {},
    durations: {},
  };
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
