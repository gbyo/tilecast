import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api } from "../api/client";
import { hasNextPage } from "../api/pagination";
import type { LayoutSummary } from "../api/types";

/**
 * A screen can show the published revision by itself. Only a selected item
 * opens a details page. The draft can already be something else.
 */
export const playsAlone = (layout: LayoutSummary): boolean =>
  Boolean(layout.publishedRevision) && !layout.publishedDetailsPage;

export const layoutKeys = {
  all: ["layouts"] as const,
  list: (search = "") => [...layoutKeys.all, "list", { search }] as const,
  pages: (search = "") => [...layoutKeys.all, "library", search] as const,
  templates: ["layouts", "templates"] as const,
  detail: (id: string) => [...layoutKeys.all, "detail", id] as const,
  pageMap: (id: string) => [...layoutKeys.detail(id), "page-map"] as const,
  revisions: (id: string) => [...layoutKeys.detail(id), "revisions"] as const,
  history: (id: string) => [...layoutKeys.detail(id), "history"] as const,
};

export const layoutQueries = {
  list: (search = "") =>
    queryOptions({
      queryKey: layoutKeys.list(search),
      queryFn: () => api.layouts(search),
    }),
  pages: (search = "") =>
    infiniteQueryOptions({
      queryKey: layoutKeys.pages(search),
      initialPageParam: 1,
      queryFn: ({ pageParam }) => api.layoutPage(search, pageParam),
      getNextPageParam: (page) =>
        hasNextPage(page) ? page.page + 1 : undefined,
    }),
  templates: () =>
    queryOptions({
      queryKey: layoutKeys.templates,
      queryFn: () => api.layoutTemplates(),
    }),
  detail: (id: string) =>
    queryOptions({
      queryKey: layoutKeys.detail(id),
      queryFn: () => api.layout(id),
      enabled: Boolean(id),
    }),
  pageMap: (id: string) =>
    queryOptions({
      queryKey: layoutKeys.pageMap(id),
      queryFn: () => api.layoutPageMap(id),
      // Other people edit the linked pages, so each opening reads them again.
      staleTime: 0,
    }),
  /** A page at a time, because each revision carries its whole document. */
  history: (id: string) =>
    infiniteQueryOptions({
      queryKey: layoutKeys.history(id),
      initialPageParam: 1,
      queryFn: ({ pageParam }) => api.layoutRevisions(id, pageParam, 12),
      getNextPageParam: (page) =>
        hasNextPage(page) ? page.page + 1 : undefined,
    }),
  revisions: (id: string) =>
    queryOptions({
      queryKey: layoutKeys.revisions(id),
      queryFn: () => api.layoutRevisions(id),
      enabled: Boolean(id),
    }),
};
