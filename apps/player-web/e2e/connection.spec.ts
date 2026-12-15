import { expect, test, type Page, type WebSocket } from "@playwright/test";
import {
  Studio,
  backend,
  freshLimits,
  launch,
  sessionOf,
  type Launch,
} from "./support";

let studio: Studio;
test.beforeEach(async () => {
  await freshLimits();
  studio = await Studio.connect();
});
test.afterEach(async () => {
  await studio.dispose();
});

/** Every Player socket the page opens, and whether each is still open. */
function sockets(page: Page) {
  const opened: WebSocket[] = [];
  const closed = new Set<WebSocket>();
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.endsWith("/api/v1/player/socket"))
      return;
    opened.push(socket);
    socket.on("close", () => closed.add(socket));
  });
  return {
    get count() {
      return opened.length;
    },
    get open() {
      return opened.filter((socket) => !closed.has(socket)).length;
    },
  };
}

const status = async (screenId: string) =>
  (await studio.call<{ status: string }>("get", `/api/v1/screens/${screenId}`))
    .status;

async function disconnected(page: Page): Promise<void> {
  await expect(
    page.getByText("Browser Player disconnected", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
}

test("the Host's own socket keeps the Screen online, without the Companion, across a Server restart", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const watched = sockets(page);
  const slot: Launch = await studio.createSlot();
  await launch(page, slot);
  // No Companion and no capture: the Host connects for its binding.
  await expect
    .poll(() => status(slot.screenId), { timeout: 30_000 })
    .toBe("online");
  expect(watched.open).toBe(1);

  await backend("stop");
  await expect.poll(() => watched.open, { timeout: 15_000 }).toBe(0);
  await page.waitForTimeout(8_000);
  const duringOutage = watched.count;
  await backend("start");
  await studio.dispose();
  studio = await Studio.connect();
  // The socket comes back by itself, with bounded attempts in between.
  await expect
    .poll(() => status(slot.screenId), { timeout: 60_000 })
    .toBe("online");
  expect(watched.open).toBe(1);
  expect(duringOutage).toBeLessThanOrEqual(6);
});

test("a revoked Screen's socket closes and is not retried", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const watched = sockets(page);
  const slot: Launch = await studio.createSlot();
  await launch(page, slot);
  await expect
    .poll(() => status(slot.screenId), { timeout: 30_000 })
    .toBe("online");

  await studio.revoke(slot.screenId);
  // The Server closes the socket; the Host learns why over HTTP and stops,
  // without a reload.
  await disconnected(page);
  await expect.poll(() => watched.open, { timeout: 15_000 }).toBe(0);
  const settled = watched.count;
  await page.waitForTimeout(20_000);
  expect(watched.count).toBe(settled);
  expect(await status(slot.screenId)).not.toBe("online");
});

test("a replaced binding leaves the old browser's socket and keeps the new one online", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const watchedOld = sockets(page);
  const slot: Launch = await studio.createSlot();
  await launch(page, slot);
  await expect
    .poll(() => status(slot.screenId), { timeout: 30_000 })
    .toBe("online");

  const regenerated = await studio.call<Launch>(
    "put",
    `/api/v1/screens/${slot.screenId}/browser/recovery`,
    { enabled: true },
  );
  const other = await browser.newContext({ ignoreHTTPSErrors: true });
  const second = await other.newPage();
  const watchedNew = sockets(second);
  await launch(second, { ...slot, recoverySecret: regenerated.recoverySecret });
  expect((await sessionOf(second, slot.id)).status).toBe(200);

  // The old page finds its session refused on its next poll and closes its
  // socket; it does not keep a presence for a binding it lost.
  await disconnected(page);
  await expect.poll(() => watchedOld.open, { timeout: 15_000 }).toBe(0);
  const settled = watchedOld.count;

  await expect.poll(() => watchedNew.open, { timeout: 30_000 }).toBe(1);
  await expect
    .poll(() => status(slot.screenId), { timeout: 30_000 })
    .toBe("online");
  await page.waitForTimeout(12_000);
  expect(watchedOld.count).toBe(settled);
  expect(await status(slot.screenId)).toBe("online");
  await other.close();
});
