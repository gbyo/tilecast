import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { csrfToken } from "../support/demo";

// The test acts as a Player only for the pairing protocol. No renderer
// runs here, so the guide must never report confirmed playback.
test("fresh Container installation through assignment and manifest delivery", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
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
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(audit.violations.map((item) => item.id)).toEqual([]);
  await page.getByRole("button", { name: "Create installation" }).click();
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByText("Database")).toBeVisible();
  await expect(page.getByText("Tilecast Supervisor")).toHaveCount(0);
  const next = page.getByRole("button", { name: "Continue", exact: true });
  await next.click();
  await expect(
    page.getByText(/This address works only on the server/),
  ).toBeVisible();
  await next.click();
  await page.reload();
  await expect(page.getByRole("radio", { name: /Android TV/ })).toBeVisible();
  await page.getByRole("button", { name: "Finish later" }).click();
  await page.getByRole("button", { name: "Continue setup" }).click();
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
  await expect(
    page.getByText("Awaiting player", { exact: true }),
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
  await expect(page.getByText("Awaiting player", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Open screen" })).toBeVisible();
  await next.click();
  await page.getByRole("button", { name: "Open Tilecast Studio" }).click();
  await expect(page.getByText("2 of 4 steps complete")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Open media library" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Open screen" })).toBeVisible();
  await expect(page.getByText("4 of 4 steps complete")).toHaveCount(0);

  await page.getByRole("link", { name: "Open media library" }).click();
  await page
    .getByLabel("Choose media files")
    .setInputFiles(
      join(__dirname, "../../apps/dashboard/public/apple-touch-icon.png"),
    );
  await expect
    .poll(
      async () => {
        const assets = await page.request.get("/api/v1/assets?status=ready");
        return (await assets.json()).data.total;
      },
      { timeout: 30_000 },
    )
    .toBe(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await expect(page.getByText("3 of 4 steps complete")).toBeVisible();
  await page.goto("/playlists?create=1");
  const create = page.getByRole("dialog", {
    name: "Create playlist",
    exact: true,
  });
  await create.getByLabel("Name", { exact: true }).fill("First display");
  await create
    .getByRole("button", { name: "Create playlist", exact: true })
    .click();
  await expect(page).toHaveURL(/\/playlists\/[0-9a-f-]+$/);
  const playlistId = new URL(page.url()).pathname.split("/").at(-1);
  await page.getByRole("button", { name: "Add content", exact: true }).click();
  const picker = page.getByRole("dialog", {
    name: "Choose content",
    exact: true,
  });
  await picker.getByRole("checkbox", { name: /apple-touch-icon/ }).check();
  await picker.getByRole("button", { name: "Add to playlist (1)" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Published", { exact: true })).toBeVisible();

  const { screenId, deviceCredential } = (await enrolled.json()).data;
  const assigned = await page.request.put(
    `/api/v1/screens/${screenId}/playlist-assignment`,
    {
      headers: { "X-CSRF-Token": await csrfToken(page.request) },
      data: { playlistId },
    },
  );
  expect(assigned.ok()).toBe(true);
  const manifest = await request.get("/api/v1/player/manifest", {
    headers: { Authorization: "Bearer " + deviceCredential },
  });
  expect(manifest.ok()).toBe(true);
  const { directFallbackPlaylist, assets } = (await manifest.json()).data;
  expect(directFallbackPlaylist?.id).toBe(playlistId);
  expect(directFallbackPlaylist.items).toHaveLength(1);
  expect(assets).toHaveLength(1);
  await page.goto("/");
  await expect(page.getByText("3 of 4 steps complete")).toBeVisible();
  await expect(page.getByText("4 of 4 steps complete")).toHaveCount(0);
});
