import { expect, test, type Page } from "@playwright/test";
import {
  Studio,
  eventually,
  expectPixel,
  freshLimits,
  hex,
  imagePlaylist,
  launch,
  nudge,
  type ListedCommand,
} from "./support";

/**
 * Operator commands that the Browser Player runs through the Server's
 * command queue, read back as Studio sees them.
 */
let studio: Studio;
test.beforeEach(async () => {
  await freshLimits();
  studio = await Studio.connect();
});
test.afterEach(async () => {
  await studio.dispose();
});

const CENTER: [number, number] = [640, 360];
const RED = hex("FF0000");

async function settled(
  page: Page,
  screenId: string,
  id: string,
): Promise<ListedCommand> {
  return eventually(async () => {
    await nudge(page);
    return (await studio.commands(screenId)).items.find(
      (command) =>
        command.id === id &&
        (command.state === "succeeded" || command.state === "failed"),
    );
  }, `command ${id} to settle`);
}

test("runs the self-test, clears unpinned media and restarts the page", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const slot = await studio.createSlot();
  const { playlist } = await imagePlaylist(studio, "commands", ["FF0000"], 30);
  await launch(page, slot);
  await studio.assign(slot.screenId, { playlistId: playlist });
  await expectPixel(page, CENTER, RED, { timeout: 40_000 });
  await expect
    .poll(
      async () =>
        (
          await studio.call<{ status: string }>(
            "get",
            `/api/v1/screens/${slot.screenId}`,
          )
        ).status,
      { timeout: 30_000 },
    )
    .toBe("online");

  const probe = await studio.command(slot.screenId, "run_player_self_test");
  const selfTest = await settled(page, slot.screenId, probe.id);
  expect(selfTest).toMatchObject({
    state: "succeeded",
    resultCode: "self_test_passed",
  });
  expect(selfTest.resultMessage).toBe(
    "state:ok cache:ok renderer:ready server:connected config:ok",
  );

  // The playing image is pinned by the activation, so it stays.
  const clear = await studio.command(slot.screenId, "clear_media_cache");
  const cleared = await settled(page, slot.screenId, clear.id);
  expect(cleared).toMatchObject({
    state: "succeeded",
    resultCode: "cache_cleared",
  });
  await expectPixel(page, CENTER, RED);

  const loads: number[] = [];
  page.on("load", () => loads.push(Date.now()));
  const restart = await studio.command(slot.screenId, "restart_player_process");
  const restarted = await settled(page, slot.screenId, restart.id);
  expect(restarted).toMatchObject({
    state: "succeeded",
    resultCode: "restart_initiated",
  });
  await expect.poll(() => loads.length, { timeout: 30_000 }).toBe(1);
  // The reloaded page plays the stored activation and runs nothing twice.
  await expectPixel(page, CENTER, RED, { timeout: 40_000 });
  const after = await studio.commands(slot.screenId);
  expect(
    after.items.filter((command) => command.type === "restart_player_process"),
  ).toHaveLength(1);
  await page.waitForTimeout(5_000);
  expect(loads).toHaveLength(1);
});

test("keeps an operator's disable across a reload until playback is enabled", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const slot = await studio.createSlot();
  const { playlist } = await imagePlaylist(studio, "disable", ["FF0000"], 30);
  await launch(page, slot);
  await studio.assign(slot.screenId, { playlistId: playlist });
  await expectPixel(page, CENTER, RED, { timeout: 40_000 });

  const disable = await studio.command(slot.screenId, "disable_playback");
  expect(await settled(page, slot.screenId, disable.id)).toMatchObject({
    state: "succeeded",
    resultCode: "playback_disabled",
  });
  // The shared disabled surface replaces the content, with its default
  // background, and stays after the page loads again.
  const DISABLED = hex("0E141B");
  await expectPixel(page, [8, 8], DISABLED, { timeout: 20_000 });
  await page.reload();
  await expectPixel(page, [8, 8], DISABLED, { timeout: 40_000 });
  await page.waitForTimeout(3_000);
  await expectPixel(page, [8, 8], DISABLED);

  const enable = await studio.command(slot.screenId, "enable_playback");
  expect(await settled(page, slot.screenId, enable.id)).toMatchObject({
    state: "succeeded",
    resultCode: "playback_enabled",
  });
  await expectPixel(page, CENTER, RED, { timeout: 40_000 });
});
