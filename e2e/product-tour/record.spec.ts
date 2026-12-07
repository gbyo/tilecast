import { expect, test, type Page } from "@playwright/test";
import { csrfToken, players, resetDemo } from "../support/demo";
import { settle } from "../support/settle";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Director } from "./director";
import {
  hideDemoChrome,
  installRecorder,
  packageRecording,
  startRecording,
  stopRecording,
} from "./recorder";

// What a chapter starts from: a demo scenario and the Layouts to open once
// before recording. The IDs are fixed in apps/server/internal/demo.
const ninetySix = {
  scenario: "ninety-six",
  mainHallway: "de300003-0000-4000-8000-000000000003",
  layouts: [
    "de300006-0000-4000-8000-000000000001",
    "de300006-0000-4000-8000-000000000101",
    "de300006-0000-4000-8000-000000000102",
  ],
};
const northward = {
  scenario: "northward",
  noSparePlanet: "de300006-0000-4000-8000-000000000201",
  layouts: [],
};

// Every chapter starts from a fresh scenario whose players have connected and
// reported their history, so Studio shows an established, healthy fleet.
async function prepare(
  page: Page,
  path: string,
  start: { scenario: string; layouts: string[] } = ninetySix,
) {
  await installRecorder(page);
  await resetDemo(page.request, start.scenario);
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
  for (const layout of start.layouts) {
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

// Shows Avery Brooks as the signed-in account in the sidebar. Studio accounts
// have no pictures, so the portrait exists only in the recording. Packaging
// stores the inline JPEG as an asset.
async function signedInAsAvery(page: Page) {
  const portrait = await readFile(resolve(__dirname, "avery-brooks.jpg"));
  await page
    .locator('[data-slot="sidebar-footer"] button')
    .filter({ has: page.locator('[data-slot="avatar"]') })
    .evaluate(
      (account, src) => {
        account.removeAttribute("aria-label");
        account.querySelector(".font-medium")!.textContent = "Avery Brooks";
        const image = document.createElement("img");
        image.src = src;
        image.alt = "";
        image.style.cssText =
          "width: 100%; height: 100%; border-radius: 9999px; object-fit: cover;";
        account.querySelector('[data-slot="avatar"]')!.replaceChildren(image);
        return image.decode();
      },
      `data:image/jpeg;base64,${portrait.toString("base64")}`,
    );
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

// Finishes the "No Spare Planet" Layout by hand: correct the headline, place
// the artwork, flood the canvas green, add the QR Code, publish.
test("create", async ({ page }, info) => {
  await prepare(page, `/layouts/${northward.noSparePlanet}`, northward);
  const canvas = page.locator(".layout-canvas");
  await expect(canvas.getByText("NO OTHER")).toBeVisible();
  // Give the artwork the room: no sidebar, no safe-area outline.
  await page.getByRole("button", { name: "Toggle navigation" }).first().click();
  await page.getByRole("button", { name: /^Safe area/ }).click();
  await page
    .getByRole("button", { name: "Fit canvas to view" })
    .first()
    .click();
  const inspector = page.getByRole("complementary", {
    name: "Layer inspector",
  });
  // A point on the 1920 by 1080 canvas, as it is on screen now.
  const at = async (x: number, y: number) => {
    const box = await canvas.boundingBox();
    if (!box) throw new Error("The canvas is not visible.");
    return {
      x: box.x + (box.width * x) / 1920,
      y: box.y + (box.height * y) / 1080,
    };
  };
  // The selected layer's position and size in canvas pixels.
  const selected = async () => {
    const box = await canvas.boundingBox();
    const area = await page.locator(".layout-selection-outline").boundingBox();
    if (!box || !area) throw new Error("Nothing is selected.");
    const scale = 1920 / box.width;
    return {
      x: (area.x - box.x) * scale,
      y: (area.y - box.y) * scale,
      width: area.width * scale,
      height: area.height * scale,
    };
  };
  // The editor stops a layer at the canvas edge and moves it on a 10 px
  // grid. A target past the edge or between grid lines would leave the
  // pointer off the layer it holds, so every target is one the layer reaches.
  const fits = (x: number, y: number, width: number, height: number) =>
    expect(
      x >= 0 && y >= 0 && x + width <= 1920 && y + height <= 1080,
      `${width}x${height} at ${x},${y} fits the canvas`,
    ).toBe(true);
  // Drags the selected layer's corner until it has this size.
  const resize = async (width: number, height: number) => {
    const area = await selected();
    fits(Math.round(area.x), Math.round(area.y), width, height);
    await director.drag(
      await at(area.x + area.width, area.y + area.height),
      await at(area.x + width, area.y + height),
    );
  };
  // Drags the selected layer by its middle until its corner is at x, y.
  const place = async (x: number, y: number) => {
    const area = await selected();
    fits(x, y, area.width, area.height);
    expect(x % 10 === 0 && y % 10 === 0, `${x},${y} is on the grid`).toBe(true);
    await director.drag(
      await at(area.x + area.width / 2, area.y + area.height / 2),
      await at(x + area.width / 2, y + area.height / 2),
    );
  };

  // Pinches where the pointer is and pans until the canvas is large and
  // centered, clear of the dock, for the chapter's first frame.
  const reveal = async () => {
    const width = 1180;
    await page.keyboard.down("Control");
    while (((await canvas.boundingBox())?.width ?? width) < width) {
      await page.mouse.wheel(0, -4);
      await director.pause(16);
    }
    await page.keyboard.up("Control");
    const box = await canvas.boundingBox();
    if (!box) throw new Error("The canvas is not visible.");
    await director.pan(
      box.x - (1440 + 44 - box.width) / 2,
      box.y - (76 + 764 - box.height) / 2,
    );
  };

  const director = new Director(page, 0.7);
  await director.start({ x: 100, y: 800 });
  await reveal();
  // Reaching the zoom bar scrolled the page.
  await page.evaluate(() => window.scrollTo(0, 0));
  await director.start({ x: 1010, y: 720 });
  await settle(page);
  await begin(page, "create", info.project.name);

  await director.pause(500);
  await director.click(canvas.getByText("NO OTHER"));
  await expect(inspector).toBeVisible();
  await director.pause(250);
  // A point, not the inspector: the panel runs below the fold, and bringing
  // it into view would pan the canvas.
  await director.moveTo({ x: 1280, y: 440 }, { duration: 450 });
  const headline = inspector.locator("#text-static");
  await director.doubleClick(headline, { x: 62, y: 18 });
  await director.pause(250);
  await director.type("SPARE", 110);
  await expect(canvas.getByText("NO SPARE")).toBeVisible();
  await director.pause(500);

  const add = page.getByRole("button", { name: /^Add/ }).first();
  await director.click(add);
  await director.pause(300);
  await director.click(page.getByRole("option", { name: /^Media/ }).first());
  const picker = page.getByRole("dialog", { name: "Choose media" });
  const artwork = picker.getByText("Spare button", { exact: true });
  await expect(artwork).toBeVisible();
  await director.pause(450);
  await director.click(artwork);
  await director.pause(200);
  await director.click(picker.getByRole("button", { name: "Add to canvas" }));
  await expect(picker).toBeHidden();
  // Back to the whole canvas, clear of the inspector.
  await page.keyboard.press("ControlOrMeta+0");
  await director.pause(700);
  // Up into the top right, then grown to the bottom of the green field and
  // the right edge of the canvas.
  await place(1020, 0);
  await director.pause(300);
  await resize(900, 850);
  await director.pause(350);

  // The green field grows to the right edge, under the artwork.
  await director.click(await at(940, 760));
  await director.pause(250);
  await resize(1920, 850);
  await director.pause(300);
  // Collapsed, the inspector leaves the QR Code's corner clear. It stays
  // collapsed for the next selection.
  await director.click(
    page.getByRole("button", { name: /Collapse inspector/ }),
  );
  await director.pause(150);

  await director.click(add);
  await director.pause(350);
  await director.click(page.getByRole("option", { name: /^Learn more/ }));
  await expect(page.locator(".layout-selection-outline")).toBeVisible();
  await director.pause(350);
  await resize(190, 190);
  await director.pause(200);
  await place(1680, 870);
  await director.pause(300);
  // The empty workspace beside the canvas clears the selection, so the
  // finished poster shows without editor chrome.
  const beside = await at(1920, 965);
  await director.click({ x: beside.x + 60, y: beside.y });
  await director.pause(700);
  const publish = page.getByRole("button", { name: "Publish", exact: true });
  await director.click(publish);
  await expect(page.getByText("9 screens across 3 locations")).toBeVisible();
  await director.pause(2200);
  await finish(page, "create", info.project.name);
});

test("schedule", async ({ page }, info) => {
  await prepare(page, "/schedules/new");
  await signedInAsAvery(page);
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
  await prepare(page, `/screens/${ninetySix.mainHallway}`);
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
  await expect(page).toHaveURL(new RegExp(ninetySix.mainHallway));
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
