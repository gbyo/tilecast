import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { matchRoutes, type RouteObject } from "react-router";
import { api } from "../api/client";
import { layoutKeys } from "../data/layouts";
import { playlistKeys } from "../data/playlists";
import { scheduleKeys } from "../data/schedules";
import { studioRouteHandle, type BreadcrumbResource } from "./studioRoutes";

type Breadcrumb = { label: string; to: string; redirects?: boolean };

function breadcrumbQueryKey(resource?: BreadcrumbResource, id?: string) {
  switch (resource) {
    case "screen":
      return ["screens", id] as const;
    case "screen-group":
      return ["screen-groups", id] as const;
    case "widget":
      return ["assets", id] as const;
    case "data-source":
      return ["data-source", id] as const;
    case "playlist":
      return playlistKeys.detail(id ?? "");
    case "layout":
      return layoutKeys.detail(id ?? "");
    case "campaign":
      return ["campaign", id] as const;
    case "schedule":
      return scheduleKeys.detail(id ?? "");
    default:
      return ["breadcrumb", "none"] as const;
  }
}

// These query keys are shared with each resource's detail page, so the cached value
// must be the full entity (never a derived string) or the page and the breadcrumb
// would overwrite each other's cache entry with incompatible shapes.
function breadcrumbResource(resource: BreadcrumbResource, id: string) {
  switch (resource) {
    case "screen":
      return api.screen(id);
    case "screen-group":
      return api.screenGroup(id);
    case "widget":
      return api.asset(id);
    case "data-source":
      return api.getDataSource(id);
    case "playlist":
      return api.playlist(id);
    case "layout":
      return api.layout(id);
    case "campaign":
      return api.campaign(id);
    case "schedule":
      return api.schedule(id);
  }
}

function breadcrumbResourceName(entity: { name?: unknown } | null | undefined) {
  return typeof entity?.name === "string" && entity.name
    ? entity.name
    : undefined;
}

function breadcrumbMatchesFor(
  routes: readonly RouteObject[],
  pathname: string,
) {
  const matches = matchRoutes([...routes], pathname) ?? [];
  const breadcrumbMatches = matches.filter(
    (match) => studioRouteHandle(match.route).breadcrumb,
  );
  const resourceMatch = [...breadcrumbMatches]
    .reverse()
    .find((match) => studioRouteHandle(match.route).resource);
  return { breadcrumbMatches, resourceMatch };
}

/**
 * The name of the resource the deepest breadcrumb names, from the query its
 * detail page shares. Undefined until the Server answered for this account.
 */
function useResourceName(
  resourceMatch: ReturnType<typeof breadcrumbMatchesFor>["resourceMatch"],
  enabled: boolean,
) {
  const resource = resourceMatch
    ? studioRouteHandle(resourceMatch.route).resource
    : undefined;
  const resourceId = resourceMatch?.params.id;
  return useQuery({
    queryKey:
      typeof resource === "object"
        ? resource.queryKey(resourceId ?? "")
        : breadcrumbQueryKey(resource, resourceId),
    queryFn: () =>
      typeof resource === "object"
        ? resource.load(resourceId!)
        : breadcrumbResource(resource!, resourceId!),
    enabled: Boolean(enabled && resource && resourceId),
    staleTime: 30_000,
    select: breadcrumbResourceName,
  });
}

export function useBreadcrumbs(
  routes: readonly RouteObject[],
  pathname: string,
  resolveResource = true,
) {
  const { t } = useTranslation();
  // Route handles carry keys from any namespace, including plugin namespaces
  // the typed resources do not list.
  const translateKey = t as unknown as (
    key: string,
    options: { ns: string; defaultValue: string },
  ) => string;
  const { breadcrumbMatches, resourceMatch } = breadcrumbMatchesFor(
    routes,
    pathname,
  );
  const resourceName = useResourceName(resourceMatch, resolveResource);

  return breadcrumbMatches.map((match) => {
    const handle = studioRouteHandle(match.route);
    return {
      label:
        resolveResource &&
        match === resourceMatch &&
        typeof resourceName.data === "string"
          ? resourceName.data
          : handle.breadcrumbKey
            ? translateKey(handle.breadcrumbKey.key, {
                ns: handle.breadcrumbKey.ns,
                defaultValue: handle.breadcrumb ?? "",
              })
            : (handle.breadcrumb ?? ""),
      to: match.pathname,
      ...(handle.breadcrumbRedirects ? { redirects: true } : {}),
    } satisfies Breadcrumb;
  });
}

export type CurrentResource = { type: string; id: string; title: string };

/**
 * The core resource the current page shows, for a native host's system
 * integrations: the same route metadata and the same authorized read that
 * name the breadcrumb.
 *
 * - a resource: the Server returned it to this account;
 * - null: the page shows no core resource, or the Server refused or failed
 *   the read, for example with a 404 after access changed;
 * - undefined: not known yet, while the read is pending, or when disabled.
 *
 * A plugin resource has no stable type, so it is reported as null.
 */
export function useCurrentResource(
  routes: readonly RouteObject[],
  pathname: string,
  enabled = true,
): CurrentResource | null | undefined {
  const { resourceMatch } = breadcrumbMatchesFor(routes, pathname);
  const name = useResourceName(resourceMatch, enabled);
  const type = resourceMatch
    ? studioRouteHandle(resourceMatch.route).resource
    : undefined;
  const id = resourceMatch?.params.id;
  if (!enabled) return undefined;
  if (typeof type !== "string" || !id) return null;
  // A failed read, such as a 404 after access changed, withdraws the
  // resource even when an older name is still cached.
  if (name.isError) return null;
  if (name.isPending) return undefined;
  if (typeof name.data !== "string") return null;
  return { type, id, title: [...name.data].slice(0, 200).join("") };
}
