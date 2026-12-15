// Browser Player capture through the production Browser Companion, against the
// real server. The extension is the built MV3 package. Two test-only changes
// stand in for what a person does at the player:
//
// - the copy's manifest grants the test origin at install time, because a
//   headless browser cannot answer Chrome's host permission prompt; the popup
//   still runs its normal connect path;
// - `--allowlisted-extension-id` stands in for the click on the toolbar
//   icon, which Chrome requires before tabCapture. A separate test proves
//   that without it Chrome refuses a programmatically opened popup.
//
// The browser is Playwright's bundled Chromium, headless: its headless shell
// has no extension support.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Worker,
} from "@playwright/test";
import sharp from "sharp";
import {
  freshLimits,
  imagePlaylist,
  launch,
  origin,
  Studio,
  type Launch,
} from "./support";

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

const root = fileURLToPath(new URL("../../../", import.meta.url));
const DEBUG_PORT = 18984;

interface Preview {
  status: string;
  imageAvailable: boolean;
  captureFailureStatus?: string;
  capturedAt?: string;
  width?: number;
  height?: number;
}

let studio: Studio;
let directory: string;
let extension: string;

/** Chrome's ID for an unpacked extension: its path, hashed and mapped to a-p. */
const extensionId = (path: string) =>
  [...createHash("sha256").update(path).digest("hex").slice(0, 32)]
    .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    .join("");

test.beforeAll(async () => {
  await freshLimits();
  studio = await Studio.connect();
  execFileSync("node", ["apps/browser-companion/scripts/build.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
  // Chrome derives an unpacked extension's ID from its resolved path.
  directory = realpathSync(mkdtempSync(join(tmpdir(), "tilecast-companion-")));
  extension = join(directory, "extension");
  cpSync(join(root, "apps/browser-companion/dist"), extension, {
    recursive: true,
  });
  const manifest = JSON.parse(
    readFileSync(join(extension, "manifest.json"), "utf8"),
  ) as Record<string, unknown>;
  manifest.host_permissions = [`${origin}/*`];
  writeFileSync(join(extension, "manifest.json"), JSON.stringify(manifest));
});

test.afterAll(async () => {
  await studio.dispose();
  rmSync(directory, { recursive: true, force: true });
});

interface Rig {
  context: BrowserContext;
  remote: Browser | undefined;
  popup: Page | undefined;
  worker: Worker;
  player: Page;
}

async function rig(invocationStandIn: boolean): Promise<Rig> {
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    baseURL: origin,
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 720 },
    args: [
      "--ignore-certificate-errors",
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      ...(invocationStandIn
        ? [`--allowlisted-extension-id=${extensionId(extension)}`]
        : []),
    ],
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  expect(new URL(worker.url()).host).toBe(extensionId(extension));
  const player = context.pages()[0] ?? (await context.newPage());
  return { context, remote: undefined, popup: undefined, worker, player };
}

async function dispose(rig: Rig) {
  await rig.remote?.close();
  await rig.context.close();
}

/**
 * Opens the real Companion popup over the player tab. Extension popups are
 * not pages of a persistent context; a DevTools client that connects after
 * the popup opened sees it.
 */
async function popup(rig: Rig): Promise<Page> {
  // Chrome shows one popup at a time.
  await rig.popup?.close();
  await rig.player.bringToFront();
  await rig.worker.evaluate(() =>
    (
      globalThis as unknown as {
        chrome: { action: { openPopup(): Promise<void> } };
      }
    ).chrome.action.openPopup(),
  );
  for (let attempt = 0; attempt < 20; attempt++) {
    await rig.remote?.close();
    rig.remote = await chromium.connectOverCDP(
      `http://127.0.0.1:${DEBUG_PORT}`,
    );
    const opened = rig.remote
      .contexts()
      .flatMap((context) => context.pages())
      .find((page) => page.url().endsWith("/popup.html"));
    if (opened) {
      await opened.waitForLoadState();
      rig.popup = opened;
      return opened;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The Companion popup did not open");
}

async function preview(screenId: string): Promise<Preview> {
  return studio.call<Preview>("get", `/api/v1/screens/${screenId}/preview`);
}

/** Starts Studio's lease and asks for a capture now, as the detail page does. */
async function requestCapture(screenId: string) {
  await studio.call("post", `/api/v1/screens/${screenId}/preview-session`, {
    forceCapture: true,
  });
}

async function centerOfPreview(screenId: string) {
  const response = await studio.api.get(
    `/api/v1/screens/${screenId}/preview/image`,
  );
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const image = sharp(await response.body());
  const { width, height } = await image.metadata();
  const { data } = await image
    .extract({
      left: Math.floor(width! / 2),
      top: Math.floor(height! / 2),
      width: 1,
      height: 1,
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: width!, height: height!, rgb: [...data.subarray(0, 3)] };
}

const near = (actual: number[], expected: number[], tolerance = 24) =>
  actual.every(
    (value, index) => Math.abs(value - expected[index]!) <= tolerance,
  );

/**
 * Waits for the popup's capture line to contain `text`. Chrome closes a
 * popup that loses focus, which can happen as the player tab starts its
 * capture, so a closed popup is opened again.
 */
async function expectCapture(rig: Rig, text: string) {
  await expect
    .poll(
      async () => {
        const open =
          rig.popup && !rig.popup.isClosed() ? rig.popup : await popup(rig);
        return (
          (await open
            .locator("#capture-status")
            .textContent({ timeout: 2_000 })
            .catch(() => "")) ?? ""
        );
      },
      { timeout: 20_000 },
    )
    .toContain(text);
}

/** Reloads the player page and waits for the Companion handshake. */
async function reloadConnected(rig: Rig) {
  const before = await connections(rig);
  await rig.player.reload();
  await expect(rig.player.locator("tc-player")).toBeVisible();
  await expect
    .poll(async () =>
      (await connections(rig)).find((id) => !before.includes(id)),
    )
    .toBeTruthy();
}

function connections(rig: Rig): Promise<string[]> {
  return rig.worker.evaluate(async () => {
    const stored = await (
      globalThis as unknown as {
        chrome: {
          storage: {
            local: {
              get(key: string): Promise<{
                connections?: { connectionId: string }[];
              }>;
            };
          };
        };
      }
    ).chrome.storage.local.get("connections");
    return (stored.connections ?? []).map((entry) => entry.connectionId);
  });
}

async function connectedPlayer(rig: Rig): Promise<Launch> {
  const slot = await studio.createSlot("Companion capture");
  await launch(rig.player, slot);
  const { playlist } = await imagePlaylist(
    studio,
    "capture-red",
    ["FF0000"],
    30,
  );
  await studio.assign(slot.screenId, { playlistId: playlist });
  const connect = await popup(rig);
  await expect(connect.locator("#status")).toContainText("This player runs at");
  await connect.click("#action");
  await expect(connect.locator("#status")).toContainText(
    "Reload the player page",
  );
  await reloadConnected(rig);
  return slot;
}

test("captures only after capture is turned on, and stops when it is turned off", async () => {
  const setup = await rig(true);
  try {
    const slot = await connectedPlayer(setup);

    // Connected but not capturing: Studio is told why, and sees no image.
    await requestCapture(slot.screenId);
    await expect
      .poll(async () => (await preview(slot.screenId)).captureFailureStatus, {
        timeout: 30_000,
      })
      .toBe("capture_not_authorized");
    expect((await preview(slot.screenId)).imageAvailable).toBe(false);

    const control = await popup(setup);
    await expect(control.locator("#capture-status")).toHaveText(
      "Capture is off.",
    );
    await control.click("#capture-action");
    await expectCapture(setup, "Capture is on for this player tab.");

    await requestCapture(slot.screenId);
    await expect
      .poll(async () => (await preview(slot.screenId)).imageAvailable, {
        timeout: 30_000,
      })
      .toBe(true);
    const captured = await preview(slot.screenId);
    expect(captured.captureFailureStatus ?? "").toBe("");
    expect(Date.now() - Date.parse(captured.capturedAt!)).toBeLessThan(60_000);
    const center = await centerOfPreview(slot.screenId);
    expect(center.width).toBeLessThanOrEqual(960);
    expect(center.height).toBeLessThanOrEqual(540);
    expect(center.width / center.height).toBeCloseTo(1280 / 720, 1);
    // The presented pixels: the red image the Runtime shows, after video
    // encoding and JPEG compression, which move a channel by a few dozen.
    expect(near(center.rgb, [255, 0, 0], 48), String(center.rgb)).toBe(true);

    // The identify overlay is protected: no pixels leave while it shows.
    await studio.command(slot.screenId, "identify_screen", {
      durationSeconds: 30,
    });
    await requestCapture(slot.screenId);
    await expect
      .poll(async () => (await preview(slot.screenId)).captureFailureStatus, {
        timeout: 40_000,
      })
      .toBe("protected_state");
    expect((await preview(slot.screenId)).imageAvailable).toBe(false);

    const afterIdentify = await popup(setup);
    await expect(afterIdentify.locator("#capture-status")).toHaveText(
      "Capture is on for this player tab.",
    );

    // Turning capture off withdraws it from the page at once.
    await afterIdentify.click("#capture-action");
    await expectCapture(setup, "Capture was turned off.");
    await expect
      .poll(
        async () => {
          await requestCapture(slot.screenId);
          return (await preview(slot.screenId)).captureFailureStatus;
        },
        { timeout: 60_000, intervals: [5_000] },
      )
      .toBe("capture_not_authorized");
  } finally {
    await dispose(setup);
  }
});

interface LiveSession {
  id: string;
  profile?: string;
  transport: string;
  frameSequence: number;
}

test("streams Watch Live as H.264 from the captured tab, and holds it while protected", async () => {
  const setup = await rig(true);
  try {
    const slot = await connectedPlayer(setup);
    const status = async () =>
      (
        await studio.call<{ status: string }>(
          "get",
          `/api/v1/screens/${slot.screenId}`,
        )
      ).status;
    // The Host owns the Player socket: the Screen is online before capture.
    await expect.poll(status, { timeout: 30_000 }).toBe("online");

    const control = await popup(setup);
    await control.click("#capture-action");
    await expectCapture(setup, "Capture is on for this player tab.");

    const started = await studio.call<LiveSession>(
      "post",
      `/api/v1/screens/${slot.screenId}/live-stream`,
      {
        acceptProfiles: [
          "h264-720p30",
          "h264-720p15",
          "h264-540p15",
          "h264-540p10",
          "mjpeg-540p10",
          "mjpeg-360p8",
        ],
      },
    );
    const renew = () =>
      studio.call<LiveSession>(
        "post",
        `/api/v1/screens/${slot.screenId}/live-stream/${started.id}/renew`,
      );
    // The server counts only units its Annex B scan accepted.
    await expect
      .poll(async () => (await renew()).frameSequence, { timeout: 45_000 })
      .toBeGreaterThan(15);
    const live = await renew();
    expect(live.transport).toBe("h264");
    // Never 720p30; 720p15 only from a qualifying hardware encoder.
    expect(live.profile).toMatch(/^h264-(720p15|540p15|540p10)$/);

    // No frame leaves while the identify overlay shows.
    await studio.command(slot.screenId, "identify_screen", {
      durationSeconds: 15,
    });
    await setup.player.waitForTimeout(3_000);
    const held = (await renew()).frameSequence;
    await setup.player.waitForTimeout(4_000);
    expect((await renew()).frameSequence).toBe(held);
    // It resumes on a keyframe after the overlay ends.
    await expect
      .poll(async () => (await renew()).frameSequence, { timeout: 30_000 })
      .toBeGreaterThan(held);

    // Turning capture off ends the stream; the Screen stays online.
    const off = await popup(setup);
    await off.click("#capture-action");
    await expectCapture(setup, "Capture is off.");
    await setup.player.waitForTimeout(3_000);
    const stopped = (await renew()).frameSequence;
    await setup.player.waitForTimeout(3_000);
    expect((await renew()).frameSequence).toBe(stopped);
    expect(await status()).toBe("online");
  } finally {
    await dispose(setup);
  }
});

test("a reload ends capture, and capture needs the user again", async () => {
  const setup = await rig(true);
  try {
    const slot = await connectedPlayer(setup);
    const control = await popup(setup);
    await control.click("#capture-action");
    await expectCapture(setup, "Capture is on for this player tab.");
    await reloadConnected(setup);
    const after = await popup(setup);
    await expect(after.locator("#capture-status")).toHaveText(
      "Capture stopped because the player page reloaded or navigated. Capture is off.",
    );
    await requestCapture(slot.screenId);
    await expect
      .poll(async () => (await preview(slot.screenId)).captureFailureStatus, {
        timeout: 40_000,
      })
      .toBe("capture_not_authorized");
  } finally {
    await dispose(setup);
  }
});

test("Chrome refuses capture from a popup that no person opened", async () => {
  const setup = await rig(false);
  try {
    await connectedPlayer(setup);
    const control = await popup(setup);
    await control.click("#capture-action");
    await expect(control.locator("#capture-status")).toHaveText(
      "The browser refused to capture this tab.",
    );
  } finally {
    await dispose(setup);
  }
});
