import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  matchesPlugin,
  type PluginCategoryFilter,
  type PluginSourceFilter,
} from "@tilecast/catalog/plugin-model";
import { api, ApiError } from "../api/client";
import type {
  PluginInUseResource,
  PluginStoreCustom,
  PluginStoreEntry,
  PluginStoreMarketplace,
  PluginSummary,
} from "../api/types";
import { toast } from "../components/ui/toast";
import { playlistKeys } from "../data/playlists";
import { contentKeys } from "../data/content";

export type PluginStatusKey =
  | "status.attention"
  | "status.active"
  | "status.configured"
  | "status.needsSetup";

/**
 * The single status shown for an installed plugin. Attention notes are
 * advisory — a plugin may be installed before its Player exists — so a plugin
 * nobody has set up yet reads as needing setup, with the note alongside.
 * Returns a key into the plugins namespace; the caller translates at render.
 */
export function pluginStatusKey(plugin: PluginSummary): PluginStatusKey {
  if (!plugin.configured) return "status.needsSetup";
  if (plugin.attention.length > 0) return "status.attention";
  if (plugin.active) return "status.active";
  if (plugin.configured) return "status.configured";
  return "status.needsSetup";
}

export function instanceSummary(plugin: PluginSummary) {
  const noun =
    plugin.instanceCount === 1
      ? plugin.instanceNounSingular
      : plugin.instanceNounPlural;
  return `${plugin.instanceCount} ${noun}`;
}

/**
 * The requirements worth a line in the catalog list: where the plugin can run
 * at all. The detail step shows every requirement.
 */
export function headlineRequirements(plugin: PluginSummary) {
  return plugin.requirements.filter((requirement) =>
    ["platform", "hardware", "region"].includes(requirement.kind),
  );
}

/** True when this Studio bundle has a page for the server's route. */
export { hasStudioRoute } from "../plugin-host/discovery";

export const pluginsQueryKey = ["plugins"] as const;

export function usePluginCatalog() {
  return useQuery({ queryKey: pluginsQueryKey, queryFn: api.plugins });
}

export const pluginStoreQueryKey = ["plugin-store"] as const;

export function pluginStoreEntryQueryKey(packageId: string) {
  return [...pluginStoreQueryKey, packageId] as const;
}

export function usePluginStore() {
  return useQuery({ queryKey: pluginStoreQueryKey, queryFn: api.pluginStore });
}

export function usePluginStoreEntry(packageId: string) {
  return useQuery({
    queryKey: pluginStoreEntryQueryKey(packageId),
    queryFn: () => api.pluginStoreEntry(packageId),
  });
}

export function usePluginLifecycle(csrfToken: string) {
  const queryClient = useQueryClient();
  const settle = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: pluginsQueryKey }),
      queryClient.invalidateQueries({ queryKey: pluginStoreQueryKey }),
    ]);
  const install = useMutation({
    mutationFn: (id: string) => api.installPlugin(id, csrfToken),
    onSuccess: () => {
      toast.add({ title: "Plugin installed.", type: "success" });
      return settle();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removePlugin(id, csrfToken),
    onSuccess: () => {
      toast.add({ title: "Plugin removed.", type: "success" });
      return settle();
    },
  });
  return { install, remove };
}

/**
 * The Explore list: category and source narrow the list, while search matches
 * source-specific metadata. Marketplace and custom entries do not have a
 * plugin category yet, so category filters intentionally show release-owned
 * plugins. Installed entries remain browseable for details, versions, and
 * updates.
 */
export function filterStoreEntries(
  entries: PluginStoreEntry[],
  query: string,
  category: PluginCategoryFilter,
  source: PluginSourceFilter = "all",
) {
  return entries.filter((entry) => {
    const { plugin, marketplace, custom } = entry;
    const external = marketplace
      ? marketplaceHaystack(marketplace)
      : custom && customHaystack(custom);
    const text = plugin
      ? [
          plugin.name,
          plugin.description,
          plugin.category,
          ...plugin.capabilities,
        ]
      : external;
    return (
      text !== undefined &&
      matchesPlugin(
        {
          sourceKind: entry.source.kind,
          categories: plugin ? [plugin.category] : [],
          text,
        },
        query,
        category,
        source,
      )
    );
  });
}

function marketplaceHaystack(listing: PluginStoreMarketplace) {
  return [
    listing.name,
    listing.description ?? "",
    listing.publisherName,
    listing.publisherId,
    ...(listing.categories ?? []),
  ];
}

function customHaystack(custom: PluginStoreCustom) {
  return [
    custom.name,
    custom.description ?? "",
    custom.publisherName,
    custom.publisherId,
  ];
}

export const packagesQueryKey = ["packages"] as const;

export function packageQueryKey(packageId: string) {
  return [...packagesQueryKey, packageId] as const;
}

export function usePackages(enabled = true) {
  return useQuery({
    queryKey: packagesQueryKey,
    queryFn: api.listPackages,
    enabled,
  });
}

export function usePackage(packageId: string, enabled = true) {
  return useQuery({
    queryKey: packageQueryKey(packageId),
    queryFn: () => api.getPackage(packageId),
    enabled,
  });
}

/**
 * What a Marketplace package adds and requests, read from the package its
 * listing pins. The catalog carries neither, so this runs the same resolution
 * as the install review, which only someone who can install may do. A digest
 * never changes content, so one read per digest is enough.
 */
export function usePackagePreview(
  packageId: string,
  digest: string | undefined,
  csrfToken: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["package-preview", packageId, digest],
    queryFn: ({ signal }) =>
      api.resolveMarketplacePackage(packageId, csrfToken, signal),
    enabled: enabled && digest !== undefined,
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * External package lifecycle: resolving a repository for review,
 * installing it, and managing the installation. Every success settles
 * both the packages and the store queries, since installation state
 * renders in both places.
 */
export function usePackageLifecycle(csrfToken: string) {
  const queryClient = useQueryClient();
  const settle = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: packagesQueryKey }),
      queryClient.invalidateQueries({ queryKey: pluginStoreQueryKey }),
    ]);
  const settleContent = () =>
    Promise.all([
      settle(),
      queryClient.invalidateQueries({ queryKey: contentKeys.definitions }),
    ]);
  const resolve = useMutation({
    mutationFn: (repository: string) =>
      api.resolveGitHubRepository(repository, csrfToken),
  });
  const resolveMarketplace = useMutation({
    mutationFn: (packageId: string) =>
      api.resolveMarketplacePackage(packageId, csrfToken),
  });
  const install = useMutation({
    mutationFn: ({
      packageId,
      repository,
      digest,
    }: {
      packageId: string;
      repository?: string;
      digest?: string;
    }) => api.installStorePackage(packageId, csrfToken, { repository, digest }),
    onSuccess: () => settleContent(),
    // A refused install can mean the offer changed, so read it again.
    onError: () => settle(),
  });
  const checkUpdate = useMutation({
    mutationFn: (packageId: string) =>
      api.checkPackageUpdate(packageId, csrfToken),
    onSuccess: () => settle(),
  });
  // An update or rollback can adopt a managed presentation into a feed or
  // change the playlist it manages.
  const settlePackageJobs = (packageId: string) =>
    Promise.all([
      settleContent(),
      queryClient.invalidateQueries({
        queryKey: ["package-jobs", packageId],
      }),
      queryClient.invalidateQueries({ queryKey: playlistKeys.packages() }),
    ]);
  const applyUpdate = useMutation({
    mutationFn: ({
      packageId,
      digest,
      adoptLegacy = false,
    }: {
      packageId: string;
      digest: string;
      adoptLegacy?: boolean;
    }) => api.applyPackageUpdate(packageId, digest, csrfToken, adoptLegacy),
    onSuccess: (_data, { packageId }) => settlePackageJobs(packageId),
  });
  const rollback = useMutation({
    mutationFn: (packageId: string) =>
      api.rollbackPackage(packageId, csrfToken),
    onSuccess: (_data, packageId) => settlePackageJobs(packageId),
  });
  const remove = useMutation({
    mutationFn: (packageId: string) => api.removePackage(packageId, csrfToken),
    onSuccess: () => settleContent(),
  });
  return {
    resolve,
    resolveMarketplace,
    install,
    checkUpdate,
    applyUpdate,
    rollback,
    remove,
  };
}

/** Refresh the official Tilecast marketplace and invalidate the store cache. */
export function useRefreshMarketplaceCatalog(csrfToken: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.refreshMarketplaceCatalog(csrfToken),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: pluginStoreQueryKey }),
  });
}

/**
 * The owned resources a 409 in-use response says remain. Plugins and
 * packages share the details shape; only the code differs.
 */
export function inUseResources(error: unknown): PluginInUseResource[] | null {
  if (
    !(error instanceof ApiError) ||
    (error.code !== "plugin_in_use" && error.code !== "package_in_use")
  )
    return null;
  const resources = error.details?.resources;
  return Array.isArray(resources) ? (resources as PluginInUseResource[]) : [];
}

/** One contribution an update adds or drops: kind, package path, qualified ID. */
export type ContributionChange = { kind: string; path: string; id?: string };

/**
 * What an update changes about contributions: the review's (type, path, id)
 * entries against the installed (kind, path, id) rows. Paths normalize a
 * leading ./, since manifests and rows spell it differently. A nested
 * manifest can change its ID while its path stays put, and content refers
 * to the qualified ID, so a changed ID is both a drop and an addition.
 * When the review carries no ID, entries compare by kind and path alone.
 */
export function diffContributions(
  current: { kind: string; path: string; id?: string }[],
  next: { type: string; path: string; id?: string }[],
): { added: ContributionChange[]; removed: ContributionChange[] } {
  const key = (kind: string, path: string) =>
    `${kind} ${path.replace(/^\.\//, "")}`;
  const before = new Map(
    current.map((item) => [key(item.kind, item.path), item] as const),
  );
  const after = new Map(
    next.map((item) => [key(item.type, item.path), item] as const),
  );
  const added: ContributionChange[] = [];
  const removed: ContributionChange[] = [];
  for (const [id, item] of after) {
    const previous = before.get(id);
    if (!previous) {
      added.push({ kind: item.type, path: item.path, id: item.id });
    } else if (previous.id && item.id && previous.id !== item.id) {
      added.push({ kind: item.type, path: item.path, id: item.id });
    }
  }
  for (const [id, item] of before) {
    const upcoming = after.get(id);
    if (!upcoming) {
      removed.push({ kind: item.kind, path: item.path, id: item.id });
    } else if (item.id && upcoming.id && item.id !== upcoming.id) {
      removed.push({ kind: item.kind, path: item.path, id: item.id });
    }
  }
  return { added, removed };
}
