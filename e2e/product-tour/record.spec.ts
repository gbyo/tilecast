import { expect, test, type Page } from "@playwright/test";
import { csrfToken, players, resetDemo } from "../support/demo";
import { settle } from "../support/settle";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Director } from "./director";
import {
  hideDemoChrome,
  installRecorder,
  packageRecording,
  startRecording,
  stopRecording,
} from "./recorder";

// Fixed identities from apps/server/internal/demo (showcase_media.go, ids.go).
const showcase = {
  gameNight: "de300006-0000-4000-8000-000000000102",
  mainHallway: "de300003-0000-4000-8000-000000000003",
  layouts: [
    "de300006-0000-4000-8000-000000000001",
    "de300006-0000-4000-8000-000000000101",
    "de300006-0000-4000-8000-000000000102",
  ],
};

// Every chapter starts from a fresh showcase whose players have connected and
// reported their history, so Studio shows an established, healthy fleet.
async function prepare(page: Page, path: string) {
  await installRecorder(page);
  await resetDemo(page.request, "ninety-six");
  await expect
    .poll(
      async () =>
        (await players(page.request)).every(
          (player) => player.connected && player.historyReported,
        ),
      { timeout: 120_000 },
    )
    .toBe(true);
  // Studio renders a Layout's preview with the shared Player Runtime when an
  // editor opens it. Opening each showcase Layout once gives the pickers and
  // lists the previews an installation in use already has.
  for (const layout of showcase.layouts) {
    await page.goto(`/layouts/${layout}`);
    await expect
      .poll(
        async () =>
          (await page.request.get(`/api/v1/layouts/${layout}`))
            .json()
            .then((body) => body.data.previewImageUrl),
        { timeout: 30_000 },
      )
      .toBeTruthy();
  }
  await page.goto(path);
  await hideDemoChrome(page);
  await settle(page);
}

const posters = resolve(__dirname, "../../apps/docs/src/assets/product-tour");

// Keeps the chapter's first frame as the homepage poster (the still shown
// before the replay runs and without JavaScript), then starts the chapter.
async function begin(page: Page, name: string, theme: string) {
  // The poster is taken first: the page is still, so it is the recording's
  // first frame, and the replay does not open on the screenshot's pause.
  await mkdir(posters, { recursive: true });
  await page.screenshot({
    path: `${posters}/${name}-${theme}.png`,
    animations: "disabled",
    caret: "hide",
  });
  await startRecording(page);
}

async function finish(page: Page, name: string, theme: string) {
  const events = await stopRecording(page);
  const cookies = (await page.context().cookies()).map(
    (cookie) => cookie.value,
  );
  const packaged = await packageRecording(page, `${name}.${theme}`, events, [
    await csrfToken(page.request),
    ...cookies,
  ]);
  console.log(
    `${packaged.file}: ${(packaged.duration / 1000).toFixed(1)} s, ${Math.round(packaged.bytes / 1024)} KB, ${packaged.assets.length} assets`,
  );
}

// One Fleet health report: the chart spans the first bucket's start to the
// report's end, and the worst bucket is where the tour shows the tooltip.
type UptimeReport = {
  range: { to: string };
  bucketSeconds: number;
  buckets: { start: string; downPercent: number; impairedPercent: number }[];
};

async function uptime(page: Page, window: "24h" | "7d" | "30d") {
  const response = await page.request.get(
    `/api/v1/activity/uptime?window=${window}`,
  );
  expect(response.ok()).toBe(true);
  const report: UptimeReport = (await response.json()).data;
  const first = Date.parse(report.buckets[0].start);
  const last = Date.parse(report.range.to);
  const worst = report.buckets.reduce((a, b) =>
    b.downPercent + b.impairedPercent > a.downPercent + a.impairedPercent
      ? b
      : a,
  );
  expect(
    worst.downPercent + worst.impairedPercent,
    `the showcase ${window} has visible downtime`,
  ).toBeGreaterThan(0);
  const at = Date.parse(worst.start) + (report.bucketSeconds * 1000) / 2;
  return { first, last, worst: at };
}

test("overview", async ({ page }, info) => {
  await prepare(page, "/");
  await expect(page.getByText(/All 9 screens are online/)).toBeVisible();
  const day = await uptime(page, "24h");
  const week = await uptime(page, "7d");
  const month = await uptime(page, "30d");

  const health = page.getByRole("region", { name: "Fleet health" });
  await expect(health.locator(".recharts-area").first()).toBeVisible();
  const plot = await health.locator(".recharts-cartesian-grid").boundingBox();
  if (!plot) throw new Error("The uptime chart is not visible.");
  // A point along the chart: the tooltip follows the pointer across it.
  const along = (range: typeof day, at: number) => ({
    x: plot.x + (plot.width * (at - range.first)) / (range.last - range.first),
    y: plot.y + plot.height * 0.55,
  });

  const director = new Director(page);
  await director.start({ x: 1000, y: 330 });
  await begin(page, "overview", info.project.name);
  await director.pause(500);
  await director.moveTo(along(day, day.first + 3_600_000), { duration: 800 });
  await director.moveTo(along(day, day.worst), { duration: 1200 });
  await director.pause(1050);
  for (const [name, range] of [
    ["7 days", week],
    ["30 days", month],
  ] as const) {
    await director.click(health.getByRole("button", { name }));
    await director.pause(500);
    await director.moveTo(along(range, range.worst), { duration: 900 });
    await director.pause(1050);
  }
  await finish(page, "overview", info.project.name);
});

test("create", async ({ page }, info) => {
  await prepare(page, `/layouts/${showcase.gameNight}`);
  await expect(page.getByText("FRIDAY NIGHT LIGHTS").first()).toBeVisible();
  const director = new Director(page);
  await director.start({ x: 760, y: 700 });
  await begin(page, "create", info.project.name);
  await director.pause(700);
  await director.click(page.getByRole("button", { name: /^Add/ }).first());
  await director.pause(500);
  await director.click(page.getByRole("option", { name: /^Media/ }).first());
  const picker = page.getByRole("dialog", { name: "Choose media" });
  await expect(picker).toBeVisible();
  await director.pause(700);
  await director.click(picker.getByText("Bobcat", { exact: true }));
  await director.pause(500);
  await director.click(picker.getByRole("button", { name: "Add to canvas" }));
  const inspector = page.getByRole("complementary", {
    name: "Layer inspector",
  });
  await expect(inspector).toBeVisible();
  await director.pause(700);
  for (const [label, value] of [
    ["X", "1236"],
    ["Y", "150"],
    ["Width", "560"],
    ["Height", "780"],
  ] as const) {
    await director.replaceText(
      inspector.getByRole("spinbutton", { name: label, exact: true }),
      value,
    );
    await page.keyboard.press("Tab");
    await director.pause(110);
  }
  await director.click(inspector.getByRole("combobox", { name: "Fit" }));
  await director.click(page.getByRole("option", { name: "Fill" }));
  await director.replaceText(
    inspector.getByRole("spinbutton", { name: "Corner radius" }),
    "28",
  );
  await page.keyboard.press("Enter");
  await director.pause(600);
  await director.click(
    page.getByRole("button", { name: /Collapse inspector/ }),
  );
  await page.keyboard.press("Escape");
  await director.pause(1200);
  await director.click(
    page.getByRole("button", { name: "Publish", exact: true }),
  );
  await expect(
    page.getByRole("button", { name: "Publish", exact: true }),
  ).toBeDisabled();
  await director.pause(1800);
  await finish(page, "create", info.project.name);
});

test("schedule", async ({ page }, info) => {
  await prepare(page, "/schedules/new");
  const director = new Director(page);
  await director.start({ x: 900, y: 220 });
  await begin(page, "schedule", info.project.name);
  await director.pause(700);
  await director.click(page.getByPlaceholder("Morning announcements"));
  await director.type("Breakfast menu");
  await director.pause(300);
  await director.click(
    page.getByRole("button", { name: "Choose a Playlist or Layout" }),
  );
  const chooser = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "Choose presentation" }),
  });
  await director.click(
    chooser.getByRole("button", { name: /^Cafeteria Menu/ }),
  );
  await director.pause(300);
  await director.click(
    chooser.getByRole("button", { name: "Use this presentation" }),
  );
  await director.pause(500);
  await director.scroll(420);
  // The defaults are 9:00 AM to 5:00 PM.
  await director.typeTime(page.locator("#schedule-daily-start"), [
    ["hour", "7"],
  ]);
  await director.pause(500);
  await director.typeTime(page.locator("#schedule-daily-end"), [
    ["hour", "8"],
    ["minute", "30"],
    ["meridiem", "A"],
  ]);
  await expect(page.locator("#schedule-daily-start")).toHaveValue("07:00");
  await expect(page.locator("#schedule-daily-end")).toHaveValue("08:30");
  await director.pause(600);
  await director.scroll(380);
  await director.click(page.getByRole("combobox", { name: "Add targets" }));
  await director.click(
    page.getByRole("option", { name: /Cafeterias/ }).first(),
  );
  await page.keyboard.press("Escape");
  await director.pause(1200);
  await director.click(
    page.getByRole("button", { name: "Create schedule" }).first(),
  );
  await expect(page).toHaveURL(/\/schedules\/[0-9a-f-]{36}/);
  await director.pause(1600);
  await finish(page, "schedule", info.project.name);
});

test("manage", async ({ page }, info) => {
  // Open the screen once so its preview lease starts and a capture exists,
  // as it does for anyone who has looked at the screen recently.
  await prepare(page, `/screens/${showcase.mainHallway}`);
  await expect(
    page.getByRole("complementary", { name: "Live preview" }).getByRole("img"),
  ).toBeVisible({ timeout: 30_000 });
  await page.goto("/screens");
  await hideDemoChrome(page);
  await settle(page);
  const director = new Director(page);
  await director.start({ x: 1000, y: 160 });
  await begin(page, "manage", info.project.name);
  await director.pause(1200);
  const row = page
    .getByRole("link", { name: "High School — Main Hallway" })
    .first();
  await director.moveTo(row, { duration: 900 });
  await director.pause(500);
  await director.click(row);
  await expect(page).toHaveURL(new RegExp(showcase.mainHallway));
  const preview = page.getByRole("complementary", { name: "Live preview" });
  await expect(preview.getByRole("img")).toBeVisible({ timeout: 20_000 });
  await director.pause(1300);
  await director.click(preview.getByRole("button", { name: "Watch live" }));
  const stream = page.getByRole("dialog");
  await expect(stream.locator("img[data-tour-live-frame]")).toBeVisible({
    timeout: 15_000,
  });
  await director.moveTo({ x: 1240, y: 820 }, { duration: 900 });
  await director.pause(4300);
  await finish(page, "manage", info.project.name);
});
