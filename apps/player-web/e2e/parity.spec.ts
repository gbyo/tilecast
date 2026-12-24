// Representative presentations through the real server, the Browser Host and the
// one production Runtime. Colors, text and timing are asserted from what is
// actually on screen, so a host that altered Runtime output would fail here.
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  colorImage,
  colorVideo,
  freshLimits,
  expectPixel,
  hex,
  launch,
  nudge,
  pixel,
  spanVideo,
  storage,
  Studio,
  type RGB,
} from "./support";
import { SYNC_IGNORE_DRIFT_MS } from "../../../packages/player-runtime/src/engine/playback-policy.ts";

test.describe.configure({ mode: "serial" });
let studio: Studio;
test.beforeAll(async () => {
  await freshLimits();
  studio = await Studio.connect();
});
test.afterAll(async () => {
  await studio.dispose();
});

const CENTER: [number, number] = [640, 360];
const RED = hex("FF0000");
const GREEN = hex("00FF00");
const BLUE = hex("0000FF");

/** A Screen that has reported capabilities, so the server accepts content for it. */
async function screen(page: Page) {
  const slot = await studio.createSlot();
  await launch(page, slot);
  return slot;
}
const image = (name: string, color: string) =>
  studio.uploadAsset(colorImage(name, color), "image/png");

const near = (a: RGB, b: RGB, tolerance = 14) =>
  a.every((value, index) => Math.abs(value - b[index]!) <= tolerance);

test("idle and status surface use the accepted configuration, not host copy", async ({
  page,
}) => {
  await screen(page);
  // The Server's configured wording and the shared Runtime surface.
  await expect(
    page.getByText("No content assigned", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("This screen is ready for content."),
  ).toBeVisible();
  await expectPixel(page, [20, 20], hex("0E141B"), { tolerance: 6 });
});

test("an image fills the stage", async ({ page }) => {
  const slot = await screen(page);
  const asset = await image("parity-red", "FF0000");
  await studio.assign(slot.screenId, {
    playlistId: await studio.playlist("Image", [
      { assetId: asset, durationMs: 4_000 },
    ]),
  });
  await expectPixel(page, CENTER, RED);
  await expectPixel(page, [5, 5], RED);
  await expectPixel(page, [1274, 714], RED);
});

test("playlist items change on their authored durations", async ({ page }) => {
  test.setTimeout(120_000);
  const slot = await screen(page);
  const red = await image("parity-red", "FF0000");
  const green = await image("parity-green", "00FF00");
  await studio.assign(slot.screenId, {
    playlistId: await studio.playlist("Rotation", [
      { assetId: red, durationMs: 2_500 },
      { assetId: green, durationMs: 2_500 },
    ]),
  });
  await expectPixel(page, CENTER, RED);
  // Sample the screen and measure how long each item stays up.
  const timeline: { color: "red" | "green" | "other"; at: number }[] = [];
  const started = Date.now();
  while (Date.now() - started < 11_000) {
    const sample = await pixel(page, ...CENTER);
    const color = near(sample, RED)
      ? "red"
      : near(sample, GREEN)
        ? "green"
        : "other";
    if (timeline.at(-1)?.color !== color)
      timeline.push({ color, at: Date.now() });
    await page.waitForTimeout(80);
  }
  const solid = timeline.filter((entry) => entry.color !== "other");
  expect(solid.map((entry) => entry.color).slice(0, 3)).toEqual(
    solid[0]!.color === "red"
      ? ["red", "green", "red"]
      : ["green", "red", "green"],
  );
  // The first segment began before sampling did. Every later complete segment
  // lasts the authored duration, within sampling tolerance.
  const durations = solid
    .slice(0, -1)
    .map((entry, index) => solid[index + 1]!.at - entry.at);
  expect(durations.length).toBeGreaterThanOrEqual(3);
  for (const duration of durations.slice(1, 3)) {
    expect(duration).toBeGreaterThan(1_900);
    expect(duration).toBeLessThan(3_300);
  }
});

test("a video plays from the verified local copy", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("about:blank");
  const h264 = await page.evaluate(
    () =>
      document
        .createElement("video")
        .canPlayType('video/mp4; codecs="avc1.42E01E"') !== "",
  );
  test.skip(!h264, "This Chromium build cannot decode H.264");
  const slot = await screen(page);
  const video = await studio.uploadAsset(
    colorVideo("parity-blue", "0000FF", 8),
    "video/mp4",
  );
  await studio.assign(slot.screenId, {
    playlistId: await studio.playlist("Video", [
      { assetId: video, durationMs: 20_000 },
    ]),
  });
  await expectPixel(page, CENTER, BLUE, { tolerance: 40 });
  const element = page.locator("video").first();
  await expect(element).toHaveCount(1);
  const first = await element.evaluate(
    (node: HTMLVideoElement) => node.currentTime,
  );
  await page.waitForTimeout(1_500);
  const second = await element.evaluate(
    (node: HTMLVideoElement) => node.currentTime,
  );
  expect(second).toBeGreaterThan(first);
  // It plays the activation-bound local object, never the network.
  expect(
    await element.evaluate((node: HTMLVideoElement) => node.currentSrc),
  ).toMatch(/\/player\/media\/\d+\/[a-f0-9-]{36}$/);
});

test(
  "installing, revising and removing an overlay keeps the playing video",
  { tag: "@continuity" },
  async ({ page }) => {
    test.setTimeout(150_000);
    const slot = await screen(page);
    const video = await studio.uploadAsset(
      colorVideo("parity-continuity", "0000FF", 120),
      "video/mp4",
    );
    await studio.assign(slot.screenId, {
      playlistId: await studio.playlist("Continuous video", [
        { assetId: video, durationMs: 120_000 },
      ]),
    });
    await expectPixel(page, CENTER, BLUE, { tolerance: 40 });
    const element = await page.locator("video").first().elementHandle();
    const playback = () =>
      element.evaluate((node: HTMLVideoElement) => ({
        connected: node.isConnected,
        time: node.currentTime,
        source: node.currentSrc,
        playing: !node.paused && !node.ended,
      }));
    const initial = await playback();
    const [activation] = (await storage(page)).activations;
    expect(activation?.activationId).toBeTruthy();
    let previous = initial.time;
    const expectContinuity = async () => {
      await expect
        .poll(async () => (await playback()).time)
        .toBeGreaterThan(previous);
      const current = await playback();
      expect(current).toMatchObject({
        connected: true,
        source: initial.source,
        playing: true,
      });
      previous = current.time;
      expect((await storage(page)).activations[0]).toMatchObject({
        activationId: activation!.activationId,
        generation: activation!.generation,
      });
      await expectPixel(page, CENTER, BLUE, { tolerance: 40 });
    };

    await studio.call("post", "/api/v1/plugins/countdown_bar/install");
    const path = "/api/v1/plugins/countdown-bar/instances";
    const document = {
      name: "Video overlay",
      message: "Doors open in",
      scheduleType: "one_time",
      oneTimeAt: new Date(Date.now() + 600_000).toISOString(),
      timezone: "UTC",
      leadTimeSeconds: 900,
      displayMode: "overlay",
      targetScope: "screens",
      targetIds: [slot.screenId],
    };
    const instance = await studio.call<{ id: string; revision: number }>(
      "post",
      path,
      document,
    );
    await nudge(page);
    await expect(
      page.getByText(document.message, { exact: true }),
    ).toBeVisible();
    await expectContinuity();

    // Step only the device wall clock. The Server and monotonic clock
    // continue normally, and no presentation or plugin revision changes.
    const jumpMs = 3_600_000;
    await page.evaluate((jump) => {
      const now = Date.now;
      Date.now = () => now() + jump;
    }, jumpMs);
    await nudge(page);
    await expect
      .poll(async () => {
        const [current] = (await storage(page)).activations;
        return Math.abs((current?.policy?.clockOffsetMs ?? 0) + jumpMs);
      })
      .toBeLessThan(5_000);
    await expect(
      page.getByText(document.message, { exact: true }),
    ).toBeVisible();
    await expectContinuity();

    const message = "Program starts in";
    await studio.call("put", `${path}/${instance.id}`, {
      ...document,
      expectedRevision: instance.revision,
      message,
    });
    await nudge(page);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(page.getByText(document.message, { exact: true })).toHaveCount(
      0,
    );
    await expectContinuity();

    await studio.call("delete", `${path}/${instance.id}`);
    await studio.call("delete", "/api/v1/plugins/countdown_bar/installation");
    await nudge(page);
    await expect(page.getByText(message, { exact: true })).toHaveCount(0);
    await expectContinuity();
  },
);

test(
  "a late panel joins the Server-prepared Span video at group time",
  { tag: "@continuity" },
  async ({ page, browser }) => {
    test.setTimeout(180_000);
    const second = await browser.newPage({
      baseURL: "https://localhost:18981",
      ignoreHTTPSErrors: true,
    });
    try {
      const left = await screen(page);
      const right = await screen(second);
      const screenIds = [left.screenId, right.screenId];
      const group = await studio.call<{ id: string }>(
        "post",
        "/api/v1/screen-groups",
        { name: "Browser video wall", screenIds },
      );
      const path = `/api/v1/screen-groups/${group.id}`;
      await studio.call("put", path + "/span", {
        displayMode: "span",
        canvas: { width: 640, height: 360 },
        panels: screenIds.map((screenId, order) => ({
          screenId,
          order,
          x: order * 320,
          y: 0,
          width: 320,
          height: 360,
          rotation: 0,
        })),
      });
      const assetId = await studio.uploadAsset(spanVideo(), "video/mp4");
      const playlistId = await studio.playlist("Two panels", [
        { assetId, durationMs: 30_000 },
      ]);
      await studio.call("put", path + "/playlist-assignment", { playlistId });
      await nudge(page);
      await expectPixel(page, CENTER, RED, { tolerance: 40, timeout: 80_000 });
      // A restarted panel must seek to the current group phase, even if
      // its local copy finished preparation later than its neighbor.
      await second.goto("about:blank");
      await page.waitForTimeout(2500);
      await second.goto(`/player/${right.id}`);
      await expectPixel(second, CENTER, BLUE, {
        tolerance: 40,
        timeout: 60_000,
      });
      await expectPixel(page, CENTER, RED, { tolerance: 40 });
      const frame = (target: Page) =>
        target
          .locator("video")
          .first()
          .evaluate(
            (video: HTMLVideoElement) =>
              new Promise<number>((resolve) =>
                video.requestVideoFrameCallback((_time, metadata) =>
                  resolve(metadata.mediaTime * 1000),
                ),
              ),
          );
      const skew = async () => {
        const [a, b] = await Promise.all([frame(page), frame(second)]);
        const delta = Math.abs(a - b);
        return Math.min(delta, Math.abs(30_000 - delta));
      };
      // Each panel is left alone while it is within the Runtime's ignore band
      // of the shared timeline, so two settled panels can be twice that apart.
      // Media time is read per frame, which adds up to one frame at 24 fps.
      const settledSkewMs = 2 * SYNC_IGNORE_DRIFT_MS + 1_000 / 24;
      await expect
        .poll(skew, { timeout: 10_000 })
        .toBeLessThanOrEqual(settledSkewMs);
      const samples = [];
      for (let i = 0; i < 24; i++) samples.push(await skew());
      samples.sort((a, b) => a - b);
      console.log("Span video frame skew (ms)", {
        p95: samples[22],
        maximum: samples[23],
      });
      expect(samples[22]).toBeLessThanOrEqual(settledSkewMs);
      const skip = await studio.command(left.screenId, "skip_current_item");
      await expect
        .poll(async () => {
          await nudge(page);
          return (await studio.commands(left.screenId)).items.find(
            (item) => item.id === skip.id,
          );
        })
        .toMatchObject({ state: "failed", resultCode: "unsupported_command" });
      await expectPixel(page, CENTER, RED, { tolerance: 40 });
    } finally {
      await second.close();
    }
  },
);

test("a Layout composes an asset zone and a native text element", async ({
  page,
}) => {
  const slot = await screen(page);
  const green = await image("parity-green", "00FF00");
  const layout = await studio.layout(
    "Split",
    { width: 1280, height: 720, backgroundColor: "#000000" },
    [
      {
        id: randomUUID(),
        type: "asset",
        name: "Panel",
        x: 0,
        y: 0,
        width: 640,
        height: 720,
        layer: 1,
        opacity: 1,
        visible: true,
        locked: false,
        assetId: green,
      },
      {
        id: randomUUID(),
        type: "primitive",
        name: "Banner",
        x: 640,
        y: 0,
        width: 640,
        height: 720,
        layer: 2,
        opacity: 1,
        visible: true,
        locked: false,
        primitive: {
          kind: "text",
          text: "Go Falcons",
          fontSize: 64,
          fontWeight: 700,
          textAlign: "center",
          verticalAlign: "center",
          color: "#FFFFFF",
          backgroundColor: "#6B1E2E",
        },
      },
    ],
  );
  await studio.assign(slot.screenId, { layoutId: layout });
  await expectPixel(page, [320, 360], GREEN);
  // The text box fills its zone, with the text in the middle.
  await expectPixel(page, [1200, 30], hex("6B1E2E"), { tolerance: 8 });
  await expectPixel(page, [900, 650], hex("6B1E2E"), { tolerance: 8 });
  await expect(page.getByText("Go Falcons")).toBeVisible();
});

test("component Widgets render with the accepted configuration", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const slot = await screen(page);
  const text = await studio.widget("text", "Announcement", {
    heading: "Welcome",
    body: "Browser Player",
    style: "standard",
    align: "center",
    backgroundColor: "#6B1E2E",
    foregroundColor: "#FFFFFF",
  });
  const clock = await studio.widget("clock", "Clock", {
    mode: "time",
    timezone: "UTC",
    zones: [],
    dateFormat: "locale",
    format: "locale",
    showSeconds: false,
    style: "standard",
    showDate: false,
    backgroundColor: "#1E3A5F",
    foregroundColor: "#FFFFFF",
  });
  await studio.assign(slot.screenId, {
    playlistId: await studio.playlist("Widgets", [
      { assetId: text, durationMs: 5_000 },
      { assetId: clock, durationMs: 5_000 },
    ]),
  });
  await expectPixel(page, [10, 10], hex("6B1E2E"), { tolerance: 8 });
  await expect(page.getByText("Welcome")).toBeVisible();
  // The second Widget follows on its own duration.
  await expectPixel(page, [10, 10], hex("1E3A5F"), {
    tolerance: 8,
    timeout: 20_000,
  });
  await expect(page.getByText(/\d{1,2}:\d{2}/).first()).toBeVisible();
});

test("a mixed Layout zone rotates media and Widgets, refreshes edited content, and preserves its neighbor", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const slot = await screen(page);
  const red = await image("mixed-red", "FF0000");
  const green = await image("mixed-neighbor", "00FF00");
  const video = await studio.uploadAsset(
    colorVideo("mixed-blue", "0000FF", 3),
    "video/mp4",
  );
  const textConfig = (heading: string, backgroundColor: string) => ({
    heading,
    body: "Zone content",
    style: "standard",
    align: "center",
    backgroundColor: `#${backgroundColor}`,
    foregroundColor: "#FFFFFF",
  });
  const first = await studio.widget(
    "text",
    "First zone Widget",
    textConfig("First Widget", "6B1E2E"),
  );
  const second = await studio.widget(
    "text",
    "Second zone Widget",
    textConfig("Second Widget", "1E3A5F"),
  );
  const playlistId = await studio.playlist("Mixed Layout rotation", [
    { assetId: red, durationMs: 2500 },
    { assetId: first, durationMs: 2500 },
    { assetId: video, durationMs: 3000 },
    { assetId: second, durationMs: 2500 },
  ]);
  const zoneId = randomUUID();
  const layoutId = await studio.layout(
    "Mixed Layout",
    { width: 1280, height: 720, backgroundColor: "#000000" },
    [
      {
        id: zoneId,
        type: "playlistZone",
        name: "Mixed",
        playlistId,
        x: 0,
        y: 0,
        width: 640,
        height: 720,
        layer: 0,
        opacity: 1,
        visible: true,
        locked: false,
        playback: {
          loop: true,
          muted: true,
          fit: "cover",
          fallback: "background",
        },
      },
      {
        id: randomUUID(),
        type: "asset",
        name: "Neighbor",
        assetId: green,
        x: 640,
        y: 0,
        width: 640,
        height: 720,
        layer: 0,
        opacity: 1,
        visible: true,
        locked: false,
      },
    ],
  );
  await studio.assign(slot.screenId, { layoutId });
  const neighbor = () => expectPixel(page, [960, 360], GREEN);
  await expectPixel(page, [320, 360], RED);
  await neighbor();
  await expect(page.getByText("First Widget", { exact: true })).toBeVisible();
  await neighbor();
  const current = page.locator(`[data-tilecast-zone="${zoneId}"]`);
  await expect(current.locator("video")).toHaveCount(1);
  await expectPixel(page, [320, 360], BLUE, { tolerance: 40 });
  await neighbor();
  await expect(page.getByText("Second Widget", { exact: true })).toBeVisible();
  await expect(current.locator("video")).toHaveCount(0);
  await neighbor();
  await studio.call("patch", `/api/v1/widgets/${second}`, {
    provider: "text",
    name: "Second zone Widget",
    description: "",
    configuration: textConfig("Updated Widget", "1E3A5F"),
  });
  await expect(page.getByText("Updated Widget", { exact: true })).toBeVisible({
    timeout: 45000,
  });
  await expect(page.getByText("Second Widget", { exact: true })).toHaveCount(0);
  await neighbor();
});

test("expiring content ends in the branded unavailable surface at its boundary", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const slot = await screen(page);
  const red = await image("parity-red", "FF0000");
  await studio.assign(slot.screenId, {
    playlistId: await studio.playlist("Expiring", [
      { assetId: red, durationMs: 4_000 },
    ]),
  });
  await expectPixel(page, CENTER, RED);
  // The asset's availability window closes shortly. The Host planned against
  // the boundary the resolver reported, not against a timer of its own.
  await studio.call("patch", `/api/v1/assets/${red}`, {
    availabilitySet: true,
    expiresAt: new Date(Date.now() + 15_000).toISOString(),
  });
  await expect(
    page.getByText("Content unavailable", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  await expectPixel(page, [20, 20], hex("0E141B"), { tolerance: 6 });
});

test("an emergency takeover replaces the schedule and ends when cancelled", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const slot = await screen(page);
  const base = await image("parity-red", "FF0000");
  const urgent = await image("parity-blue", "0000FF");
  await studio.assign(slot.screenId, {
    playlistId: await studio.playlist("Everyday", [
      { assetId: base, durationMs: 5_000 },
    ]),
  });
  await expectPixel(page, CENTER, RED);
  const takeover = await studio.takeover(
    slot.screenId,
    await studio.playlist("Urgent", [{ assetId: urgent, durationMs: 5_000 }]),
  );
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await expectPixel(page, CENTER, BLUE, { timeout: 45_000 });
  await studio.call(
    "post",
    `/api/v1/takeovers/${takeover.id}/cancel`,
    {},
    [200, 204],
  );
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await expectPixel(page, CENTER, RED, { timeout: 45_000 });
});
