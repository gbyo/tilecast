import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { capHeightMm } from "./font-size.ts";
import { TOOLS } from "./index.ts";
import {
  aspectLabel,
  buildSummary,
  decodeValues,
  defaults,
  encodeValues,
  fieldsOf,
  formatData,
  formatDuration,
  formatLength,
  isCalculationFragment,
  readValues,
  screenGeometry,
  type Result,
  type Tool,
  type Values,
} from "./model.ts";
import { renderResult } from "./render.ts";

const tools = Object.values(TOOLS);
const tool = (id: string) => TOOLS[id]!;
const calculate = (id: string, changes: Values = {}) =>
  tool(id).calculate({ ...defaults(tool(id)), ...changes });
const headline = (result: Result, label: string) =>
  result.headline.find((item) => item.label === label)?.value;
const metric = (result: Result, label: string) =>
  result.sections
    .flatMap((section) => section.metrics ?? [])
    .find((item) => item.label === label)?.value;

function allText(result: Result) {
  return JSON.stringify(result);
}

test("every calculator has a page", () => {
  const pages = new URL("../content/docs/tools/", import.meta.url);
  const used = readdirSync(pages)
    .map((name) => readFileSync(new URL(name, pages), "utf8"))
    .flatMap((source) =>
      [...source.matchAll(/<Calculator tool="([^"]+)"/g)].map(
        (match) => match[1],
      ),
    );
  assert.deepEqual([...used].sort(), Object.keys(TOOLS).sort());
});

test("defaults are valid and every field has a unique id", () => {
  for (const item of tools) {
    const ids = fieldsOf(item).map((field) => field.id);
    assert.equal(new Set(ids).size, ids.length, item.id);
    const raw = Object.fromEntries(
      Object.entries(defaults(item)).map(([key, value]) => [
        key,
        String(value),
      ]),
    );
    assert.deepEqual(readValues(item, raw).errors, {}, item.id);
    for (const field of fieldsOf(item)) {
      if (field.kind === "number") {
        assert.ok(
          field.min <= field.default && field.default <= field.max,
          `${item.id}.${field.id}`,
        );
      } else {
        assert.ok(
          field.options.some((option) => option.value === field.default),
          `${item.id}.${field.id}`,
        );
      }
    }
  }
});

test("results stay finite at the limits of every field", () => {
  const check = (item: Tool, values: Values, context: string) => {
    const text = allText(item.calculate(values));
    assert.doesNotMatch(text, /NaN|Infinity|undefined/, context);
  };
  for (const item of tools) {
    for (const field of fieldsOf(item)) {
      if (field.kind === "number") {
        for (const value of [field.min, field.max]) {
          check(
            item,
            { ...defaults(item), [field.id]: value },
            `${item.id}.${field.id}=${value}`,
          );
        }
      } else {
        for (const option of field.options) {
          check(
            item,
            { ...defaults(item), [field.id]: option.value },
            `${item.id}.${field.id}=${option.value}`,
          );
        }
      }
    }
    const lowest = Object.fromEntries(
      fieldsOf(item).map((field) => [
        field.id,
        field.kind === "number" ? field.min : field.default,
      ]),
    );
    check(item, lowest, `${item.id} at every minimum`);
  }
});

test("invalid numbers are reported and hidden fields are ignored", () => {
  const bandwidth = tool("bandwidth");
  const raw = (changes: Record<string, string>) => ({
    ...Object.fromEntries(
      Object.entries(defaults(bandwidth)).map(([key, value]) => [
        key,
        String(value),
      ]),
    ),
    ...changes,
  });
  assert.match(
    readValues(bandwidth, raw({ screens: "" })).errors.screens!,
    /whole number from 1 to 100,000/,
  );
  assert.ok(readValues(bandwidth, raw({ screens: "2.5" })).errors.screens);
  assert.ok(readValues(bandwidth, raw({ share: "101" })).errors.share);
  // The stream bitrate is hidden while no screen streams.
  assert.deepEqual(
    readValues(bandwidth, raw({ streams: "0", bitrate: "" })).errors,
    {},
  );
  assert.ok(
    readValues(bandwidth, raw({ streams: "2", bitrate: "" })).errors.bitrate,
  );
  // An unknown choice keeps the default.
  const screen = tool("screen-size");
  assert.equal(
    readValues(screen, { ...raw({}), resolution: "nope", diagonal: "55" })
      .values.resolution,
    "1920x1080",
  );
});

test("the URL fragment keeps only changed values and drops bad ones", () => {
  const wall = tool("video-wall");
  const values = { ...defaults(wall), columns: 3, compensation: "off" };
  const fragment = encodeValues(wall, values);
  assert.equal(fragment, "columns=3&compensation=off");
  assert.deepEqual(decodeValues(wall, `#${fragment}`), values);
  assert.deepEqual(
    decodeValues(wall, "#columns=99&rows=x&gap=-1&other=1"),
    defaults(wall),
  );
  // Custom pixel fields are only kept while the custom resolution is chosen.
  assert.equal(encodeValues(wall, { ...defaults(wall), pixelsWide: 1000 }), "");
});

test("screen geometry follows the diagonal, resolution and orientation", () => {
  const landscape = screenGeometry(defaults(tool("screen-size")));
  assert.equal(Math.round(landscape.widthMm), 1218);
  assert.equal(Math.round(landscape.heightMm), 685);
  assert.equal(Math.round(landscape.pixelsPerInch), 40);
  const portrait = screenGeometry({
    ...defaults(tool("screen-size")),
    orientation: "portrait",
  });
  assert.equal(portrait.pixelsWide, 1080);
  assert.equal(Math.round(portrait.heightMm), 1218);
  const custom = screenGeometry({
    ...defaults(tool("screen-size")),
    resolution: "custom",
    pixelsWide: 1080,
    pixelsHigh: 1920,
  });
  assert.equal(
    custom.pixelsWide,
    1920,
    "the custom size is read as landscape before rotation",
  );
});

test("the video wall adds the gaps to the size and, with compensation, to the canvas", () => {
  const compensated = calculate("video-wall");
  // 3.5 mm gap / 0.634 mm pitch = 5.5, so 6 hidden pixels per seam.
  assert.equal(headline(compensated, "Content canvas"), "3,846 × 2,166 px");
  assert.equal(headline(compensated, "Picture span width"), "2.44 m (8 ft)");
  const plain = calculate("video-wall", { compensation: "off" });
  assert.equal(headline(plain, "Content canvas"), "3,840 × 2,160 px");
  const wide = calculate("video-wall", { columns: 4, resolution: "3840x2160" });
  assert.ok(wide.notes.some((note) => note.tone === "warning"));
});

test("body text follows the rule of about 1 inch for every 10 feet", () => {
  assert.equal(Math.round(capHeightMm(3048, 30) * 10) / 10, 26.6);
  const result = calculate("font-size", { distance: 10, distanceUnit: "ft" });
  const body = result.sections[0]!.table!.rows.find(
    (row) => row[0] === "Body text",
  )!;
  assert.equal(body[2], "27 mm (1 in)");
  // 26.6 mm / 0.634 mm pitch / 0.7 cap height = 60 px.
  assert.equal(headline(result, "Body text"), "60 px");
  const far = calculate("font-size", { distance: 40 });
  assert.ok(far.notes.some((note) => note.tone === "warning"));
});

test("bandwidth divides the transfer by the usable connection", () => {
  const result = calculate("bandwidth");
  // 20 screens × 200 MB = 4 GB = 32,000 Mbit at 25 Mbit/s.
  assert.equal(
    headline(result, "One update reaches every screen in"),
    "21 minutes",
  );
  assert.equal(headline(result, "Data per month"), "52 GB");
  const streaming = calculate("bandwidth", { streams: 10, bitrate: 6 });
  assert.equal(headline(streaming, "Bandwidth for streams"), "60 Mbit/s");
  assert.ok(streaming.notes.some((note) => note.tone === "warning"));
});

test("decimal streams at exactly full capacity leave no bandwidth", () => {
  const result = calculate("bandwidth", {
    link: 0.9,
    share: 100,
    streams: 3,
    bitrate: 0.3,
  });
  assert.equal(
    metric(result, "Update time while streams play"),
    "No bandwidth left for downloads",
  );
  assert.ok(
    !result.notes.some((note) => note.text.includes("Streams will stall")),
  );
  const reverse = calculate("bandwidth", {
    link: 0.3,
    share: 100,
    streams: 3,
    bitrate: 0.1,
  });
  assert.equal(
    metric(reverse, "Update time while streams play"),
    "No bandwidth left for downloads",
  );
  assert.ok(
    !reverse.notes.some((note) => note.text.includes("Streams will stall")),
  );
});

test("streaming shifts increase monthly data but not peak bandwidth", () => {
  const first = calculate("bandwidth", { streams: 3 });
  const shifts = calculate("bandwidth", { streams: 3, additionalStreams: 3 });
  assert.equal(
    headline(first, "Bandwidth for streams"),
    headline(shifts, "Bandwidth for streams"),
  );
  assert.equal(
    metric(shifts, "Update time while streams play"),
    formatDuration(32000 / 7),
  );
  assert.equal(
    metric(
      calculate("bandwidth", { streams: 10 }),
      "Update time while streams play",
    ),
    "No bandwidth left for downloads",
  );
  const row = (result: Result) =>
    result.sections[0]!.table!.rows.find((row) => row[0] === "Live streams")!;
  assert.notEqual(row(first)[1], row(shifts)[1]);
  assert.equal(row(first)[2], row(shifts)[2]);
});

test("calculation links are distinct from heading anchors and copied inputs preserve precision", () => {
  assert.ok(isCalculationFragment(tool("video-wall"), "#columns=4"));
  assert.equal(
    isCalculationFragment(tool("video-wall"), "#how-the-calculator-works"),
    false,
  );
  const cost = tool("cost");
  assert.match(
    buildSummary(
      cost,
      { ...defaults(cost), price: 0.145 },
      "https://tilecast.org/",
    ),
    /Electricity price per kWh: 0\.145/,
  );
});

test("storage counts copies, growth, backups and free space", () => {
  const result = calculate("storage", {
    images: 0,
    videos: 10,
    videoMinutes: 1,
    videoBitrate: 8,
    converted: "all",
    growth: 0,
    backups: 1,
    system: 0,
    freeSpace: 50,
  });
  // 10 one-minute videos at 8 Mbit/s are 600 MB; a copy and a backup make
  // 2.4 GB, and 50% free space doubles it.
  assert.equal(headline(result, "Media library today"), "600 MB");
  assert.equal(headline(result, "Server disk to plan for"), "4.8 GB");
  // The busiest Player holds half the library, twice over during an update.
  assert.equal(headline(result, "Free space on the busiest Player"), "600 MB");
});

test("cost includes electricity for always-on Players", () => {
  const result = calculate("cost", {
    screens: 1,
    years: 1,
    display: 0,
    player: 0,
    mount: 0,
    install: 0,
    server: 0,
    displayWatts: 100,
    standbyWatts: 0,
    playerWatts: 10,
    serverWatts: 0,
    hoursPerDay: 10,
    daysPerWeek: 7,
    price: 1,
    adminHours: 0,
    replacement: 0,
  });
  // 100 W × 3,650 h + 10 W × 8,760 h = 452.6 kWh.
  assert.equal(metric(result, "Each screen and Player"), "453 kWh per year");
  assert.equal(headline(result, "Total over 1 year"), "453");
  assert.equal(headline(result, "Per screen per month"), "37.72");
});

test("formatters", () => {
  assert.equal(formatDuration(30), "Under 1 minute");
  assert.equal(formatDuration(3600 * 2 + 60 * 5), "2 hours 5 minutes");
  assert.equal(formatDuration(3600 * 25), "1 day 1 hour");
  assert.equal(aspectLabel(1920, 1080), "16:9");
  assert.equal(aspectLabel(1366, 768), "about 16:9");
  assert.equal(aspectLabel(2560, 1080), "about 21:9");
  assert.equal(formatLength(25.4), "25 mm (1 in)");
  assert.equal(formatLength(3048), "3.05 m (10 ft)");
  assert.equal(formatData(1500), "1.5 GB");
});

test("rendered results escape text and the summary lists inputs", () => {
  const html = renderResult({
    headline: [{ label: "<b>", value: "1 & 2" }],
    sections: [],
    notes: [{ tone: "warning", text: '"quoted"' }],
  });
  assert.match(html, /&lt;b&gt;/);
  assert.match(html, /1 &amp; 2/);
  assert.match(html, /&quot;quoted&quot;/);
  const summary = buildSummary(
    tool("cost"),
    defaults(tool("cost")),
    "https://tilecast.org/tools/x/",
  );
  assert.match(summary, /- Screens: 10/);
  assert.match(summary, /- Total over 5 years: /);
  assert.match(summary, /Recalculate: https:\/\/tilecast.org\/tools\/x\//);
});
