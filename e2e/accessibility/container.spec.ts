import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

// A fresh Container installation, set up through guided setup in Studio up to
// confirmed playback. No Player Runtime runs here. The test speaks the Player
// protocol itself: it pairs, enrolls, downloads the manifest, and posts
// heartbeats and Activity events with its device credential. That evidence
// is SIMULATED. It shows how Studio and the Server judge Player reports, not
// that a Player shows anything on a display.

const WCAG = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

async function audit(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(result.violations.map((item) => item.id)).toEqual([]);
}

/** The simulated Player. It keeps the device credential only in memory. */
class SimulatedPlayer {
  private sequence = 0;
  constructor(
    private readonly request: APIRequestContext,
    private readonly credential: string,
  ) {}

  private get headers() {
    return { Authorization: "Bearer " + this.credential };
  }

  async manifest() {
    const response = await this.request.get("/api/v1/player/manifest", {
      headers: this.headers,
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).data as { manifestVersion: number };
  }

  async heartbeat(status: Record<string, unknown>) {
    const response = await this.request.post("/api/v1/player/heartbeat", {
      headers: this.headers,
      data: {
        screenWidth: 1920,
        screenHeight: 1080,
        playerVersion: "1.0.0",
        ...status,
      },
    });
    expect(response.ok()).toBe(true);
  }

  async presentation(
    eventType: "presentation.started" | "presentation.stopped",
    session: string,
    presentationId: string,
    manifestVersion: number,
  ) {
    this.sequence += 1;
    const started = eventType === "presentation.started";
    const response = await this.request.post("/api/v1/player/activity-events", {
      headers: this.headers,
      data: {
        events: [
          {
            id: randomUUID(),
            sequence: this.sequence,
            eventType,
            occurredAt: new Date().toISOString(),
            playerTimezone: "America/Chicago",
            sessionType: "presentation",
            presentationType: "playlist",
            presentationId,
            activitySessionId: session,
            manifestVersion,
            ...(started
              ? { trigger: "direct", result: "playing" }
              : {
                  terminalReason: "direct_assignment_change",
                  result: "partial",
                }),
          },
        ],
      },
    });
    expect(response.status()).toBe(202);
  }
}

async function createInstallation(page: Page) {
  await page.goto("/");
  await page.getByLabel("Organization name").fill("Community Library");
  await page.keyboard.press("Enter");
  await page.getByLabel("Your name").fill("Avery Owner");
  await page.getByLabel("Email or username").fill("owner");
  const password = randomUUID();
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Review and create" }),
  ).toBeFocused();
  await audit(page);
  await page.getByRole("button", { name: "Create installation" }).click();
  await expect(page).toHaveURL(/\/welcome$/);
}

async function pairAndEnroll(page: Page, request: APIRequestContext) {
  await page.getByRole("radio", { name: /Android TV/ }).check();
  await page.getByRole("button", { name: "I have a pairing code" }).click();
  const identity = (await (await request.get("/api/v1/system/identity")).json())
    .data;
  const sessions = "/api/v1/player/pairing-sessions";
  const created = await request.post(sessions, {
    data: {
      installationId: identity.installationId,
      metadata: {
        playerInstallationId: randomUUID(),
        platform: "android-tv",
        manufacturer: "Test",
        model: "Display",
        androidVersion: "11",
        playerVersion: "1.0.0",
        screenWidth: 1920,
        screenHeight: 1080,
        density: 1,
        locale: "en-US",
        timezone: "America/Chicago",
      },
    },
  });
  expect(created.status()).toBe(201);
  const pairing = (await created.json()).data;
  await page.getByRole("textbox", { name: "Pairing code" }).fill(pairing.code);
  await page.getByRole("button", { name: "Find player" }).click();
  await page.getByRole("button", { name: "Approve and pair" }).click();
  await expect(page.getByRole("heading", { name: /approved/ })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  // Approved but not enrolled: the step says so and keeps the screen.
  await expect(
    page.getByText(/Approved\. Waiting for the Player to finish connecting/),
  ).toBeVisible();

  const claim = await request.get(sessions + "/" + pairing.id, {
    headers: { Authorization: "Pairing " + pairing.pollSecret },
  });
  expect(claim.status()).toBe(200);
  const enrolled = await request.post("/api/v1/player/enroll", {
    data: {
      pairingSessionId: pairing.id,
      enrollmentToken: (await claim.json()).data.enrollmentToken,
    },
  });
  expect(enrolled.status()).toBe(201);
  return (await enrolled.json()).data as {
    screenId: string;
    deviceCredential: string;
  };
}

const stage = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Playback stages" })
    .getByRole("listitem")
    .filter({ hasText: name });

async function settingValues(page: Page) {
  const data = (await (await page.request.get("/api/v1/settings")).json()).data;
  return (data.values ?? data) as Record<string, unknown>;
}

async function assignedPlaylist(page: Page, screenId: string) {
  const response = await page.request.get(
    `/api/v1/screens/${screenId}/playlist-assignment`,
  );
  return (await response.json()).data as {
    playlistId: string;
    manifestVersion: number;
  };
}

test("fresh Container installation through confirmed playback", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await createInstallation(page);

  await expect(page.getByText("Database")).toBeVisible();
  await expect(page.getByText("Tilecast Supervisor")).toHaveCount(0);
  const next = page.getByRole("button", { name: "Continue", exact: true });
  await next.click();
  await expect(
    page.getByText(/This address works only on the server/),
  ).toBeVisible();
  await next.click();

  // Reloading resumes at the screen step.
  await page.reload();
  await expect(page.getByRole("radio", { name: /Android TV/ })).toBeVisible();
  const { screenId, deviceCredential } = await pairAndEnroll(page, request);
  const player = new SimulatedPlayer(request, deviceCredential);
  await player.heartbeat({ playbackState: "idle" });
  await expect(page.getByText("The Player is connected.")).toBeVisible({
    timeout: 20_000,
  });
  const screen = (
    await (await page.request.get(`/api/v1/screens/${screenId}`)).json()
  ).data as { name: string };
  await audit(page);
  await next.click();

  // Content: upload a photo, name the playlist, publish and assign it.
  await expect(
    page.getByRole("heading", { name: "Choose what to show" }),
  ).toBeVisible();
  await expect(page.getByText(screen.name).first()).toBeVisible();
  await page.getByRole("radio", { name: /Upload photos or videos/ }).check();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(
      join(__dirname, "../../apps/dashboard/public/apple-touch-icon.png"),
    );
  const publish = page.getByRole("button", {
    name: `Publish and show on ${screen.name}`,
  });
  await expect(publish).toBeEnabled({ timeout: 30_000 });
  await page.getByLabel("Playlist name").fill("First display");
  await audit(page);
  await publish.click();
  await expect(
    page.getByRole("heading", { name: "Check playback" }),
  ).toBeVisible();

  const assignment = await assignedPlaylist(page, screenId);
  expect(assignment.playlistId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(stage(page, "Content set for this screen")).toContainText(
    "complete",
  );

  // Downloading the manifest is not synchronization.
  const manifest = await player.manifest();
  expect(manifest.manifestVersion).toBeGreaterThanOrEqual(
    assignment.manifestVersion,
  );
  await expect(stage(page, "Content received by the Player")).not.toContainText(
    "complete",
  );

  // Activation without a playback report is not playback.
  await player.heartbeat({
    activeManifestVersion: manifest.manifestVersion,
    playbackState: "playing",
  });
  await expect(stage(page, "Content activated")).toContainText("complete", {
    timeout: 20_000,
  });
  await expect(page.getByText("Playback confirmed")).toHaveCount(0);

  // A report for other content is not playback of this playlist.
  const other = randomUUID();
  await player.presentation(
    "presentation.started",
    "root-other",
    other,
    manifest.manifestVersion,
  );
  await expect(
    page.getByText(
      "The Player reports different content. Waiting for it to switch.",
    ),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Playback confirmed")).toHaveCount(0);

  await player.presentation(
    "presentation.stopped",
    "root-other",
    other,
    manifest.manifestVersion,
  );
  await player.presentation(
    "presentation.started",
    "root-first",
    assignment.playlistId,
    manifest.manifestVersion,
  );
  await expect(
    page.getByRole("alert").filter({ hasText: "Playback confirmed" }),
  ).toBeVisible({ timeout: 20_000 });
  await audit(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await audit(page);
  await page.emulateMedia({ colorScheme: "light" });

  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page).toHaveURL(/\/$/);
  const values = await settingValues(page);
  expect(values["onboarding.state"]).toBe("completed");
  expect(values["onboarding.screen_id"]).toBe(screenId);
  expect(values["onboarding.first_playback"]).toBe("reported");
  await expect(page.getByText(/of 4 steps complete/)).toHaveCount(0);

  // The display test uses Quick Present and leaves the assignment alone.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/welcome?step=content");
  await page.getByRole("radio", { name: /Test the display/ }).check();
  const start = page.getByRole("button", {
    name: `Show test image on ${screen.name}`,
  });
  await start.click();
  await expect(page.getByText(/The test image is showing until/)).toBeVisible({
    timeout: 30_000,
  });
  expect((await assignedPlaylist(page, screenId)).playlistId).toBe(
    assignment.playlistId,
  );
  // The playback step shows the running test and stops it.
  await expect(
    page.getByRole("heading", { name: "Check playback" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Stop test" }).click();
  await expect(page.getByRole("button", { name: "Stop test" })).toHaveCount(0);
  await page.goto("/welcome?step=content");
  await page.getByRole("radio", { name: /Test the display/ }).check();
  await expect(start).toBeVisible();
  // Opening setup again does not reset the finished record.
  expect((await settingValues(page))["onboarding.first_playback"]).toBe(
    "reported",
  );
});
