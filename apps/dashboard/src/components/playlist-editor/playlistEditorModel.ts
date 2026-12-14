import { useCallback } from "react";
import { formatDurationClock } from "../../lib/formatDuration";
import type { TFunction } from "i18next";
import {
  presentationPath,
  useNativePresentationAvailable,
  useOpenNativePresentation,
} from "../../native-presentation/openNativePresentation";
import type {
  AssetStatus,
  PlaylistItem,
  PlaylistItemInput,
  AuthStatus,
} from "../../api/types";
import { hasCapability } from "../../auth/capabilities";

export type PlaylistsT = TFunction<"playlists", undefined>;

export type PlaylistTransition = PlaylistItem["transition"] | "mixed";

export type ImageDurationSummary =
  { kind: "value"; seconds: number } | { kind: "mixed" } | { kind: "player" };

/** The account may create playlists and change their drafts. */
export function canManagePlaylists(status?: AuthStatus) {
  return hasCapability(status, "playlist.edit");
}

export function openPlaylistPreview(id: string) {
  const popup = window.open(
    (__PUBLIC_DEMO__ ? "/demo/#" : "") +
      `/playlists/${encodeURIComponent(id)}/preview`,
    `tilecast-playlist-preview-${id}`,
    "popup=yes,width=1280,height=800,resizable=yes,scrollbars=no",
  );
  if (popup) {
    popup.opener = null;
    popup.focus();
  }
  return popup;
}

/** Presents the preview in a native sheet when the host offers one. */
export function useOpenPlaylistPreview() {
  const nativeAvailable = useNativePresentationAvailable();
  const openNativePresentation = useOpenNativePresentation();
  return useCallback(
    (playlist: { id: string; name: string }) => {
      if (!nativeAvailable) {
        openPlaylistPreview(playlist.id);
        return;
      }
      void openNativePresentation({
        path: presentationPath("playlist-preview", playlist.id),
        title: playlist.name,
        size: "full",
      });
    },
    [nativeAvailable, openNativePresentation],
  );
}

export function playlistDuration(items: PlaylistItem[] | null | undefined) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems.reduce<number | null>((total, item) => {
    const duration =
      item.assetType === "image" ||
      item.assetType === "widget" ||
      item.assetType === "layout"
        ? item.durationMs
        : item.videoEndOffsetMs != null
          ? item.videoEndOffsetMs - (item.videoStartOffsetMs ?? 0)
          : item.assetDurationSeconds != null
            ? Math.round(item.assetDurationSeconds * 1000) -
              (item.videoStartOffsetMs ?? 0)
            : null;
    return total == null || duration == null ? null : total + duration;
  }, 0);
}

export function playlistItemUsesFixedDuration(item: PlaylistItem) {
  return (
    item.assetType === "image" ||
    item.assetType === "layout" ||
    (item.assetType === "widget" && item.widgetProvider !== "youtube")
  );
}

export function formatDuration(ms: number | null, t: PlaylistsT) {
  if (ms == null) return t("model.duration.fullVideo");
  const seconds = Math.round(ms / 1000);
  return formatDurationClock(seconds);
}

export function playlistDurationLabel(
  items: PlaylistItem[] | null | undefined,
  t: PlaylistsT,
) {
  const duration = playlistDuration(items);
  if (duration != null) return formatDuration(duration, t);
  if (
    (Array.isArray(items) ? items : []).some(
      (item) => item.assetType === "image" && item.usePlayerDefaults,
    )
  ) {
    return t("model.duration.usesPlayerDefaults");
  }
  return formatDuration(null, t);
}

export function formatItemDuration(item: PlaylistItem, t: PlaylistsT) {
  if (item.usePlayerDefaults && item.assetType === "image") {
    return t("model.duration.playerDefaultsValue");
  }
  if (item.assetType === "video") {
    if (item.videoEndOffsetMs != null) {
      return formatDuration(
        item.videoEndOffsetMs - (item.videoStartOffsetMs ?? 0),
        t,
      );
    }
    return item.assetDurationSeconds != null
      ? formatDuration(
          Math.round(item.assetDurationSeconds * 1000) -
            (item.videoStartOffsetMs ?? 0),
          t,
        )
      : t("model.duration.fullVideoItem");
  }
  if (item.durationMs != null) return formatDuration(item.durationMs, t);
  return t("model.duration.untilSourceEnds");
}

export function playlistItemTypeLabel(item: PlaylistItem, t: PlaylistsT) {
  if (item.assetType === "widget") {
    return item.widgetProvider === "youtube"
      ? t("model.itemType.youtubeWidget")
      : t("model.itemType.widget");
  }
  if (item.assetType === "video") return t("model.itemType.video");
  if (item.assetType === "layout") return t("model.itemType.layout");
  return t("model.itemType.image");
}

// playlistItemSummary is the single muted metadata line under a timeline row:
// what the item is, how it transitions in, and whether a video plays sound.
export function playlistItemSummary(item: PlaylistItem, t: PlaylistsT) {
  const parts = [
    playlistItemTypeLabel(item, t),
    item.usePlayerDefaults
      ? t("model.duration.playerDefaultsValue")
      : transitionLabel(item.transition, t),
  ];
  if (item.assetType === "video" && !item.usePlayerDefaults) {
    parts.push(
      item.audioEnabled ? t("model.summary.audio") : t("model.summary.muted"),
    );
  }
  return parts.join(" · ");
}

export function assetStatusLabel(status: AssetStatus, t: PlaylistsT) {
  switch (status) {
    case "ready":
      return t("model.assetStatus.ready");
    case "uploading":
      return t("model.assetStatus.uploading");
    case "uploaded":
      return t("model.assetStatus.uploaded");
    case "queued":
      return t("model.assetStatus.queued");
    case "inspecting":
      return t("model.assetStatus.inspecting");
    case "processing":
      return t("model.assetStatus.processing");
    case "failed":
      return t("model.assetStatus.failed");
    case "deleting":
      return t("model.assetStatus.deleting");
    case "deleted":
      return t("model.assetStatus.deleted");
  }
}

export function transitionLabel(transition: PlaylistTransition, t: PlaylistsT) {
  return transition === "mixed"
    ? t("model.transition.mixed")
    : transition === "crossfade"
      ? t("model.transition.crossfade")
      : transition === "fade"
        ? t("model.transition.fade")
        : t("model.transition.none");
}

export function playlistTransition(
  items: PlaylistItem[] | null | undefined,
): PlaylistTransition {
  const values = (Array.isArray(items) ? items : []).map(
    (item) => item.transition,
  );
  if (values.length === 0) return "none";
  return values.every((value) => value === values[0])
    ? (values[0] ?? "none")
    : "mixed";
}

export function playlistImageDuration(
  items: PlaylistItem[] | null | undefined,
): ImageDurationSummary {
  const imageItems = (Array.isArray(items) ? items : []).filter(
    (item) => item.assetType === "image",
  );
  const fixedItems = imageItems.filter(
    (item) => !item.usePlayerDefaults && item.durationMs != null,
  );
  if (fixedItems.length === 0) return { kind: "player" };
  const durations = fixedItems.map((item) => item.durationMs! / 1000);
  return durations.every((seconds) => seconds === durations[0])
    ? { kind: "value", seconds: durations[0]! }
    : { kind: "mixed" };
}

export function playlistAuthoringDefaults(
  items: PlaylistItem[] | null | undefined,
  assetType: PlaylistItem["assetType"],
) {
  const commonTransition = playlistTransition(items);
  const imageDuration = playlistImageDuration(items);
  const transition = commonTransition === "mixed" ? "none" : commonTransition;
  const hasFixedImageDuration =
    assetType === "image" && imageDuration.kind === "value";

  return {
    transition,
    durationMs: hasFixedImageDuration
      ? Math.round(imageDuration.seconds * 1000)
      : undefined,
    usePlayerDefaults:
      (assetType === "image" || assetType === "video") &&
      commonTransition !== "mixed" &&
      transition === "none" &&
      !hasFixedImageDuration,
  };
}

export function itemInput(item: PlaylistItem): PlaylistItemInput {
  return {
    assetId: item.assetId || undefined,
    layoutId: item.layoutId,
    durationMs: item.durationMs,
    fitMode: item.fitMode,
    transition: item.transition,
    audioEnabled: item.audioEnabled,
    volume: item.volume,
    videoStartOffsetMs: item.videoStartOffsetMs,
    videoEndOffsetMs: item.videoEndOffsetMs,
    deliveryPolicy: item.deliveryPolicy,
    usePlayerDefaults: item.usePlayerDefaults ?? false,
  };
}

/**
 * Applies the fields one inspector gesture changed (relative to the item it
 * was rendered from) onto the latest input still waiting to be saved, so a
 * quick second edit cannot restore a stale value from the first.
 */
export function mergeItemEdit(
  rendered: PlaylistItemInput,
  edited: PlaylistItemInput,
  latest: PlaylistItemInput | undefined,
): PlaylistItemInput {
  if (!latest) return edited;
  const merged: PlaylistItemInput = { ...latest };
  for (const key of Object.keys(edited) as (keyof PlaylistItemInput)[]) {
    if (edited[key] !== rendered[key]) {
      (merged as Record<string, unknown>)[key] = edited[key];
    }
  }
  return merged;
}

export function movePlaylistItem(
  items: PlaylistItem[],
  itemId: string,
  offset: -1 | 1,
) {
  const ids = items.map((item) => item.id);
  const from = ids.indexOf(itemId);
  if (from < 0) return ids;
  const to = Math.max(0, Math.min(ids.length - 1, from + offset));
  if (from === to) return ids;
  const [moved] = ids.splice(from, 1);
  if (moved) ids.splice(to, 0, moved);
  return ids;
}

export function movePlaylistItemToEdge(
  items: PlaylistItem[],
  itemId: string,
  edge: "top" | "bottom",
) {
  const ids = items.map((item) => item.id);
  const from = ids.indexOf(itemId);
  if (from < 0) return ids;
  const to = edge === "top" ? 0 : ids.length - 1;
  if (from === to) return ids;
  const [moved] = ids.splice(from, 1);
  if (moved) ids.splice(to, 0, moved);
  return ids;
}

export type PlaylistDropEdge = "before" | "after";

export function reorderPlaylistItems(
  items: PlaylistItem[],
  draggedId: string,
  targetId: string,
  edge: PlaylistDropEdge,
) {
  const ids = items.map((item) => item.id);
  if (draggedId === targetId) return ids;

  const from = ids.indexOf(draggedId);
  if (from < 0 || !ids.includes(targetId)) return ids;

  const [moved] = ids.splice(from, 1);
  if (!moved) return ids;

  // Resolve the target after removing the dragged item. Using the target's
  // original index makes downward drops behave differently from upward drops.
  const target = ids.indexOf(targetId);
  if (target < 0) return items.map((item) => item.id);
  ids.splice(edge === "before" ? target : target + 1, 0, moved);
  return ids;
}

export function playlistItemsWithOrder(
  items: PlaylistItem[],
  itemIds: string[],
) {
  if (items.length !== itemIds.length) return items;

  const byId = new Map(items.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const ordered: PlaylistItem[] = [];
  for (const [position, id] of itemIds.entries()) {
    const item = byId.get(id);
    if (!item || seen.has(id)) return items;
    seen.add(id);
    ordered.push({ ...item, position });
  }
  return ordered;
}

export function itemHasTransitionOverride(
  item: PlaylistItem,
  commonTransition: PlaylistTransition,
) {
  return (
    item.usePlayerDefaults === true ||
    (commonTransition !== "mixed" && item.transition !== commonTransition)
  );
}
