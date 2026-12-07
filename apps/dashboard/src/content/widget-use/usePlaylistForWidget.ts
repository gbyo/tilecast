import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import { playlistKeys } from "@/data/playlists";

export type PreparedPlaylist = {
  readonly id: string;
  readonly name: string;
  /** Live now, or waiting for a reviewer. */
  readonly state: "published" | "inReview";
};

/**
 * Creates the playlist a Widget plays in, adds the Widget, and publishes it
 * or submits it for review. Each step runs once: a retry after a failure
 * continues with the playlist that already exists.
 */
export function usePlaylistForWidget({
  widgetId,
  csrfToken,
  canPublish,
}: {
  widgetId: string;
  csrfToken: string;
  canPublish: boolean;
}) {
  const client = useQueryClient();
  const [created, setCreated] = useState<{ id: string; name: string }>();
  const progress = useRef<{
    id?: string;
    name?: string;
    draftRevision?: number;
    prepared?: PreparedPlaylist;
  }>({});

  const prepare = async (name: string): Promise<PreparedPlaylist> => {
    const step = progress.current;
    if (!step.id) {
      const playlist = await api.createPlaylist(
        { name, description: "", sourceType: "static" },
        csrfToken,
      );
      step.id = playlist.id;
      step.name = playlist.name;
      setCreated({ id: playlist.id, name: playlist.name });
    }
    const { id, name: savedName = name } = step;
    try {
      if (!step.prepared && step.draftRevision === undefined) {
        // A request that failed on the way back may still have added it.
        const current = await api.playlist(id);
        const playlist = current.items.some((item) => item.assetId === widgetId)
          ? current
          : await api.addPlaylistItem(
              id,
              {
                assetId: widgetId,
                durationMs: 30000,
                fitMode: "contain",
                transition: "none",
                audioEnabled: false,
                volume: 0,
                deliveryPolicy: "stream",
                usePlayerDefaults: false,
              },
              csrfToken,
            );
        step.draftRevision = playlist.draftRevision ?? 0;
      }
      if (!step.prepared) {
        const revision = step.draftRevision ?? 0;
        // The draft may have changed since, so a retry reads it again.
        step.draftRevision = undefined;
        const result = canPublish
          ? await api.publishPlaylist(id, revision, csrfToken)
          : await api.submitContent(
              "playlist",
              id,
              csrfToken,
              undefined,
              revision,
            );
        const submission = "submission" in result ? result.submission : result;
        step.prepared = {
          id,
          name: savedName,
          state: submission.status === "published" ? "published" : "inReview",
        };
      }
      return step.prepared;
    } finally {
      void client.invalidateQueries({ queryKey: playlistKeys.all });
      void client.invalidateQueries({ queryKey: ["content-submissions"] });
    }
  };

  return { prepare, created };
}
