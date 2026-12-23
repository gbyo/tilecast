import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type { Playlist } from "../../api/types";
import { playlistKeys, playlistQueries } from "../../data/playlists";
import { apiErrorMessage } from "../../i18n";
import { toast } from "../ui/toast";

/** The editor and native details sheet share the same independent drafts and
 * save operations. A dirty draft never follows a background query refresh. */
export function usePlaylistDetailsDraft({
  id,
  csrf,
  playlist,
  onError,
}: {
  id: string;
  csrf: string;
  playlist?: Playlist;
  onError?: (message: string) => void;
}) {
  const { t } = useTranslation("playlists");
  const client = useQueryClient();
  const [name, setName] = useState(playlist?.name ?? "");
  const [description, setDescription] = useState(playlist?.description ?? "");
  const [metadataDirty, setMetadataDirty] = useState(false);
  const [tagRuleDirty, setTagRuleDirty] = useState(false);
  const [sourceType, setSourceType] = useState<"static" | "tag">(
    playlist?.sourceType ?? "static",
  );
  const [tagMatch, setTagMatch] = useState<"any" | "all">(
    playlist?.tagRule?.match ?? "any",
  );
  const [tagIds, setTagIds] = useState<string[]>(
    playlist?.tagRule?.tags.map((tag) => tag.id) ?? [],
  );
  const [tagImageSeconds, setTagImageSeconds] = useState(
    (playlist?.tagRule?.imageDurationMs ?? 10000) / 1000,
  );

  useEffect(() => {
    if (!playlist) return;
    if (!metadataDirty) {
      setName(playlist.name);
      setDescription(playlist.description);
    }
    if (!tagRuleDirty) {
      setSourceType(playlist.sourceType ?? "static");
      setTagMatch(playlist.tagRule?.match ?? "any");
      setTagIds(playlist.tagRule?.tags.map((tag) => tag.id) ?? []);
      setTagImageSeconds((playlist.tagRule?.imageDurationMs ?? 10000) / 1000);
    }
  }, [metadataDirty, playlist, tagRuleDirty]);

  const update = (saved: Playlist) =>
    client.setQueryData(playlistQueries.detail(id).queryKey, saved);

  const save = useMutation({
    mutationFn: () => api.updatePlaylist(id, { name, description }, csrf),
    onSuccess: (playlist) => {
      toast.add({ title: t("editor.toasts.detailsSaved"), type: "success" });
      update(playlist);
      // The library lists show the name and description.
      void client.invalidateQueries({ queryKey: playlistKeys.libraries() });
      void client.invalidateQueries({ queryKey: playlistKeys.lists() });
      setMetadataDirty(false);
      onError?.("");
    },
    onError: (error) => onError?.(apiErrorMessage(error)),
  });

  const saveTagRule = useMutation({
    mutationFn: () =>
      api.setPlaylistTagRule(
        id,
        {
          enabled: sourceType === "tag",
          match: tagMatch,
          imageDurationMs: Math.round(tagImageSeconds * 1000),
          tagIds,
        },
        csrf,
      ),
    onSuccess: (playlist) => {
      toast.add({ title: t("editor.toasts.sourceSaved"), type: "success" });
      update(playlist);
      setTagRuleDirty(false);
      onError?.("");
    },
    onError: (error) => onError?.(apiErrorMessage(error)),
  });

  const saveInteraction = useMutation({
    mutationFn: (startLayoutId: string | null) =>
      api.setPlaylistInteraction(id, startLayoutId, csrf),
    onSuccess: (playlist) => {
      update(playlist);
      onError?.("");
    },
    // The details can be closed before the save fails.
    onError: (error) => onError?.(apiErrorMessage(error)),
  });

  return {
    name,
    description,
    metadataDirty,
    tagRuleDirty,
    sourceType,
    tagMatch,
    tagIds,
    tagImageSeconds,
    setName,
    setDescription,
    setMetadataDirty,
    setTagRuleDirty,
    setSourceType,
    setTagMatch,
    setTagIds,
    setTagImageSeconds,
    save,
    saveTagRule,
    saveInteraction,
  };
}
