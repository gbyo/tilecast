import type { Playlist, PlaylistPreviewItem } from "../../api/types";
import type { PlaylistsT } from "../playlist-editor/playlistEditorModel";

export type PlaylistLibraryItem = Pick<
  Playlist,
  | "id"
  | "name"
  | "description"
  | "revision"
  | "createdAt"
  | "updatedAt"
  | "itemCount"
  | "sourceType"
  | "hasUnpublishedChanges"
> & {
  previewItems?: PlaylistPreviewItem[];
};

export type PlaylistLibraryFilter = "all" | "standard" | "tag" | "empty";
export type PlaylistLibraryView = "grid" | "list";
export type PlaylistLibrarySort = "updated" | "name" | "items" | "created";

export const playlistFilterOptions: {
  value: PlaylistLibraryFilter;
  labelKey:
    | "library.filters.all"
    | "library.filters.standard"
    | "library.filters.tag"
    | "library.filters.empty";
}[] = [
  { value: "all", labelKey: "library.filters.all" },
  { value: "standard", labelKey: "library.filters.standard" },
  { value: "tag", labelKey: "library.filters.tag" },
  { value: "empty", labelKey: "library.filters.empty" },
];

export const playlistSortOptions: {
  value: PlaylistLibrarySort;
  labelKey:
    | "library.sorts.updated"
    | "library.sorts.name"
    | "library.sorts.items"
    | "library.sorts.created";
}[] = [
  { value: "updated", labelKey: "library.sorts.updated" },
  { value: "name", labelKey: "library.sorts.name" },
  { value: "items", labelKey: "library.sorts.items" },
  { value: "created", labelKey: "library.sorts.created" },
];

export const playlistViewStorageKey = "tilecast.playlist-library.view";

export function playlistNameCollator(locale: string) {
  return new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
}

export function storedPlaylistView(): PlaylistLibraryView {
  if (typeof window === "undefined") return "grid";
  try {
    return window.localStorage.getItem(playlistViewStorageKey) === "list"
      ? "list"
      : "grid";
  } catch {
    return "grid";
  }
}

export function filterAndSortPlaylists(
  playlists: PlaylistLibraryItem[],
  search: string,
  filter: PlaylistLibraryFilter,
  sort: PlaylistLibrarySort,
  locale = "en",
): PlaylistLibraryItem[] {
  const collator = playlistNameCollator(locale);
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filtered = playlists.filter((playlist) => {
    if (filter === "standard" && playlist.sourceType === "tag") return false;
    if (filter === "tag" && playlist.sourceType !== "tag") return false;
    if (filter === "empty" && playlist.itemCount !== 0) return false;
    if (!normalizedSearch) return true;
    const searchable = [
      playlist.name,
      playlist.description,
      ...(playlist.previewItems ?? []).map((item) => item.name),
    ]
      .join(" ")
      .toLocaleLowerCase();
    return searchable.includes(normalizedSearch);
  });

  return [...filtered].sort((left, right) => {
    if (sort === "name") return collator.compare(left.name, right.name);
    if (sort === "items") {
      return (
        right.itemCount - left.itemCount ||
        collator.compare(left.name, right.name)
      );
    }
    if (sort === "created") {
      return (
        Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
        collator.compare(left.name, right.name)
      );
    }
    return (
      Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
      collator.compare(left.name, right.name)
    );
  });
}

export function formatPlaylistUpdatedAt(
  value: string,
  t: PlaylistsT,
  now = Date.now(),
  locale = "en",
): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return t("library.updated.unavailable");
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < 60_000) return t("library.updated.justNow");
  if (elapsed < 3_600_000) {
    const minutes = Math.max(1, Math.floor(elapsed / 60_000));
    return t("library.updated.minutesAgo", { count: minutes });
  }
  if (elapsed < 86_400_000) {
    const hours = Math.max(1, Math.floor(elapsed / 3_600_000));
    return t("library.updated.hoursAgo", { count: hours });
  }
  if (elapsed < 604_800_000) {
    const days = Math.max(1, Math.floor(elapsed / 86_400_000));
    return t("library.updated.daysAgo", { count: days });
  }
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
  };
  if (new Date(timestamp).getFullYear() !== new Date(now).getFullYear()) {
    options.year = "numeric";
  }
  return t("library.updated.onDate", {
    date: new Intl.DateTimeFormat(locale, options).format(timestamp),
  });
}

export function playlistPath(playlist: Pick<PlaylistLibraryItem, "id">) {
  return `/playlists/${playlist.id}`;
}

/** An empty playlist says so in its preview, so a draft badge adds nothing. */
export function showsUnpublished(playlist: PlaylistLibraryItem): boolean {
  return Boolean(playlist.hasUnpublishedChanges) && playlist.itemCount > 0;
}
