import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api } from "../api/client";
import { hasNextPage } from "../api/pagination";

export const playlistKeys = {
  all: ["playlists"] as const,
  /** Every list query, whatever its search. */
  lists: () => [...playlistKeys.all, "list"] as const,
  /** Every library page query, whatever its search. */
  libraries: () => [...playlistKeys.all, "library"] as const,
  list: (search = "") => [...playlistKeys.lists(), { search }] as const,
  pages: (search = "") => [...playlistKeys.libraries(), search] as const,
  detail: (id: string) => [...playlistKeys.all, id] as const,
  revisionLists: ["playlist-revisions"] as const,
  revisions: (id: string) => [...playlistKeys.revisionLists, id] as const,
  packages: () => [...playlistKeys.all, "packages"] as const,
};

export const playlistQueries = {
  list: (search = "") =>
    queryOptions({
      queryKey: playlistKeys.list(search),
      queryFn: () => api.playlists(search),
    }),
  pages: (search = "") =>
    infiniteQueryOptions({
      queryKey: playlistKeys.pages(search),
      initialPageParam: 1,
      queryFn: ({ pageParam }) => api.playlistPage(search, pageParam),
      getNextPageParam: (page) =>
        hasNextPage(page) ? page.page + 1 : undefined,
    }),
  /** Read-only managed presentations from installed packages. */
  packages: () =>
    queryOptions({
      queryKey: playlistKeys.packages(),
      queryFn: () => api.packagePlaylists(),
    }),
  detail: (id: string) =>
    queryOptions({
      queryKey: playlistKeys.detail(id),
      queryFn: () => api.playlist(id),
      enabled: Boolean(id),
    }),
  published: (id: string) =>
    queryOptions({
      queryKey: [...playlistKeys.detail(id), "published"],
      queryFn: () => api.playlist(id, "published"),
      enabled: Boolean(id),
    }),
  revisions: (id: string) =>
    queryOptions({
      queryKey: playlistKeys.revisions(id),
      queryFn: () => api.playlistRevisions(id),
      enabled: Boolean(id),
    }),
};
