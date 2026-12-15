import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { openDatabase } from "./database";
import { loadPlaybackDisabled, savePlaybackDisabled } from "./playback-flag";

describe("operator playback disable", () => {
  it("outlasts a reload for its own binding only", async () => {
    const factory = new IDBFactory();
    const database = await openDatabase(factory);
    expect(await loadPlaybackDisabled(database, "slot", "binding")).toBe(false);
    await savePlaybackDisabled(database, "slot", "binding", true);
    database.close();
    const reopened = await openDatabase(factory);
    expect(await loadPlaybackDisabled(reopened, "slot", "binding")).toBe(true);
    // A different binding on the same slot starts enabled.
    expect(await loadPlaybackDisabled(reopened, "slot", "other")).toBe(false);
    await savePlaybackDisabled(reopened, "slot", "binding", false);
    expect(await loadPlaybackDisabled(reopened, "slot", "binding")).toBe(false);
  });
});
