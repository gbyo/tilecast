import { api } from "../api/client";
import { ApiError } from "../api/errors";
import type { Asset, Playlist } from "../api/types";
import { playlistAuthoringDefaults } from "../components/playlist-editor/playlistEditorModel";
import { newUuid } from "../lib/uuid";
import {
  readPublishProgress,
  savePublishProgress,
  type PublishProgress,
} from "./setupIntent";

export type PublishOutcome =
  | { state: "published"; playlistId: string; name: string }
  | { state: "inReview"; playlistId: string; name: string };

/**
 * A request that failed without a Server answer may still have taken effect.
 * Only these failures make a retry look for the playlist it may have created.
 */
function ambiguous(error: unknown) {
  return !(error instanceof ApiError);
}

async function findCreated(progress: PublishProgress) {
  const page = await api.playlists(progress.name);
  const since = Date.parse(progress.startedAt) - 60_000;
  return page.items.find(
    (item) =>
      item.name === progress.name &&
      Date.parse(item.createdAt) >= since &&
      item.itemCount <= progress.assetIds.length,
  );
}

async function ensurePlaylist(
  screenId: string,
  progress: PublishProgress,
  csrfToken: string,
): Promise<string> {
  if (progress.playlistId) return progress.playlistId;
  let playlist: Pick<Playlist, "id"> | undefined;
  try {
    playlist = await api.createPlaylist(
      { name: progress.name, description: "", sourceType: "static" },
      csrfToken,
    );
  } catch (error) {
    if (!ambiguous(error)) throw error;
    playlist = await findCreated(progress);
    if (!playlist) throw error;
  }
  progress.playlistId = playlist.id;
  savePublishProgress(screenId, progress);
  return playlist.id;
}

async function ensureItems(
  playlistId: string,
  assets: readonly Asset[],
  csrfToken: string,
) {
  // A request that failed on the way back may still have added an item, so
  // the draft is read again and only missing media is added, in order.
  let playlist = await api.playlist(playlistId);
  for (const asset of assets) {
    if (playlist.items.some((item) => item.assetId === asset.id)) continue;
    const authoring = playlistAuthoringDefaults(playlist.items, asset.type);
    playlist = await api.addPlaylistItem(
      playlistId,
      {
        assetId: asset.id,
        durationMs: asset.type === "image" ? authoring.durationMs : undefined,
        fitMode: "contain",
        transition: authoring.transition,
        audioEnabled: true,
        volume: 1,
        deliveryPolicy: "download",
        usePlayerDefaults: authoring.usePlayerDefaults,
      },
      csrfToken,
    );
  }
  const order = assets.map((asset) => asset.id);
  const current = playlist.items.map((item) => item.assetId);
  if (current.join() !== order.join()) {
    const byAsset = new Map(playlist.items.map((item) => [item.assetId, item]));
    const ids = order.flatMap((id) => {
      const item = byAsset.get(id);
      return item ? [item.id] : [];
    });
    playlist = await api.reorderPlaylist(playlistId, ids, csrfToken);
  }
  return playlist;
}

/**
 * Creates a normal static playlist from ready media, then publishes it, or
 * submits it for review when the account cannot publish. Progress is saved
 * per screen, so a retry after a failure or a reload continues the same
 * playlist instead of creating another one.
 */
export async function publishFromAssets({
  screenId,
  name,
  assets,
  canPublish,
  csrfToken,
}: {
  screenId: string;
  name: string;
  assets: readonly Asset[];
  canPublish: boolean;
  csrfToken: string;
}): Promise<PublishOutcome> {
  const ids = assets.map((asset) => asset.id);
  const saved = readPublishProgress(screenId);
  const progress: PublishProgress =
    saved && saved.name === name
      ? { ...saved, assetIds: ids }
      : {
          attempt: newUuid(),
          startedAt: new Date().toISOString(),
          name,
          assetIds: ids,
        };
  savePublishProgress(screenId, progress);
  const playlistId = await ensurePlaylist(screenId, progress, csrfToken);
  if (progress.published)
    return { state: "published", playlistId, name: progress.name };
  if (progress.submissionId)
    return { state: "inReview", playlistId, name: progress.name };
  const playlist = await ensureItems(playlistId, assets, csrfToken);
  const revision = playlist.draftRevision ?? 0;
  const result = canPublish
    ? await api.publishPlaylist(playlistId, revision, csrfToken)
    : await api.submitContent(
        "playlist",
        playlistId,
        csrfToken,
        undefined,
        revision,
      );
  const submission = "submission" in result ? result.submission : result;
  if (submission.status === "published") progress.published = true;
  else progress.submissionId = submission.id;
  savePublishProgress(screenId, progress);
  return {
    state: progress.published ? "published" : "inReview",
    playlistId,
    name: progress.name,
  };
}

/** Called once the playlist is assigned, so a new publish starts fresh. */
export function finishPublish(screenId: string) {
  savePublishProgress(screenId, undefined);
}
