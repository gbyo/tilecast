// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { ApiError } from "../api/errors";
import type { Asset } from "../api/types";
import { finishPublish, publishFromAssets } from "./publishFromAssets";
import { readPublishProgress } from "./setupIntent";

const SCREEN = "11111111-1111-4111-8111-111111111111";
const PLAYLIST = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const asset = (id: string) =>
  ({ id, name: id, type: "image", processingStatus: "ready" }) as Asset;

type Item = { id: string; assetId?: string };
let items: Item[];

function draft() {
  return { id: PLAYLIST, name: "Lobby playlist", items, draftRevision: 2 };
}

beforeEach(() => {
  localStorage.clear();
  items = [];
  vi.spyOn(api, "playlist").mockImplementation(() =>
    Promise.resolve(draft() as never),
  );
  vi.spyOn(api, "addPlaylistItem").mockImplementation((_id, input) => {
    items = [...items, { id: `item-${input.assetId}`, assetId: input.assetId }];
    return Promise.resolve(draft() as never);
  });
  vi.spyOn(api, "reorderPlaylist").mockImplementation((_id, ids) => {
    items = ids.map((id) => items.find((item) => item.id === id) as Item);
    return Promise.resolve(draft() as never);
  });
  vi.spyOn(api, "publishPlaylist").mockResolvedValue({
    submission: { id: "sub-1", status: "published" },
  } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const run = (canPublish = true) =>
  publishFromAssets({
    screenId: SCREEN,
    name: "Lobby playlist",
    assets: [asset(A), asset(B)],
    canPublish,
    csrfToken: "csrf",
  });

describe("guided publish", () => {
  it("creates, fills in order and publishes one playlist", async () => {
    vi.spyOn(api, "createPlaylist").mockResolvedValue({
      id: PLAYLIST,
    } as never);
    await expect(run()).resolves.toEqual({
      state: "published",
      playlistId: PLAYLIST,
      name: "Lobby playlist",
    });
    expect(items.map((item) => item.assetId)).toEqual([A, B]);
    expect(api.publishPlaylist).toHaveBeenCalledWith(PLAYLIST, 2, "csrf");
  });

  it("retries a failed item without creating a second playlist", async () => {
    const create = vi
      .spyOn(api, "createPlaylist")
      .mockResolvedValue({ id: PLAYLIST } as never);
    vi.mocked(api.addPlaylistItem).mockImplementationOnce(() => {
      items = [{ id: `item-${A}`, assetId: A }];
      return Promise.reject(new TypeError("network"));
    });
    await expect(run()).rejects.toThrow("network");
    await run();
    expect(create).toHaveBeenCalledTimes(1);
    expect(items.map((item) => item.assetId)).toEqual([A, B]);
  });

  it("finds the playlist an unanswered create made instead of making another", async () => {
    const create = vi
      .spyOn(api, "createPlaylist")
      .mockRejectedValue(new TypeError("network"));
    vi.spyOn(api, "playlists").mockResolvedValue({
      items: [
        {
          id: PLAYLIST,
          name: "Lobby playlist",
          createdAt: new Date().toISOString(),
          itemCount: 0,
        },
      ],
      total: 1,
    } as never);
    await run();
    expect(create).toHaveBeenCalledTimes(1);
    expect(readPublishProgress(SCREEN)?.playlistId).toBe(PLAYLIST);
  });

  it("does not search after a refused create", async () => {
    vi.spyOn(api, "createPlaylist").mockRejectedValue(
      new ApiError("No", 403, "forbidden"),
    );
    const search = vi.spyOn(api, "playlists");
    await expect(run()).rejects.toThrow("No");
    expect(search).not.toHaveBeenCalled();
  });

  it("submits for review without publishing when the account cannot publish", async () => {
    vi.spyOn(api, "createPlaylist").mockResolvedValue({
      id: PLAYLIST,
    } as never);
    vi.spyOn(api, "submitContent").mockResolvedValue({
      id: "sub-2",
      status: "pending",
    } as never);
    await expect(run(false)).resolves.toMatchObject({ state: "inReview" });
    expect(api.publishPlaylist).not.toHaveBeenCalled();
    // A second run reports the same submission instead of submitting again.
    await run(false);
    expect(api.submitContent).toHaveBeenCalledTimes(1);
    finishPublish(SCREEN);
    expect(readPublishProgress(SCREEN)).toBeUndefined();
  });
});
