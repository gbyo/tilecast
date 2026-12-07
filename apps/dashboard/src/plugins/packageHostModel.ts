import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import type { InstalledPackage } from "../api/types";

/** The Studio address of an installed package's page. */
export function packageRoute(packageId: string): string {
  return `/plugins/store/${encodeURIComponent(packageId)}`;
}

export function packageHasSettings(item: InstalledPackage): boolean {
  return (item.settings?.organization.length ?? 0) > 0;
}

export function packageHasConnections(item: InstalledPackage): boolean {
  return (item.capabilities?.connections?.length ?? 0) > 0;
}

export function packageHasFeeds(item: InstalledPackage): boolean {
  return (item.feeds?.length ?? 0) > 0;
}

/**
 * The installed package as the hosted settings, connection and feed pages read a
 * Plugin Manifest API 3 plugin. The Server maps the same declarations onto
 * the same host records, so Studio reuses those pages and adds none of its
 * own. A package connection has fixed https hosts and no operator origin.
 */
export function packageHostManifest(item: InstalledPackage): PluginManifestV3 {
  const name = item.manifest.name;
  return {
    apiVersion: 3,
    id: item.packageId,
    definitionVersion: 1,
    name,
    description: item.manifest.description,
    category: "Workflow",
    icon: "package",
    maintainers: [],
    installable: true,
    instanceNoun: { singular: name, plural: name },
    requirements: [],
    uses: [],
    capabilities: { backgroundWorkers: false },
    services: [],
    api: { basePaths: [`/packages/${encodeURIComponent(item.packageId)}`] },
    studio: { route: packageRoute(item.packageId) },
    settings: {
      // The Server validated the fields against the package profile.
      organization: (item.settings?.organization ??
        []) as unknown as OrganizationFields,
      screen: [],
    },
    instances: [],
    connections: (item.capabilities?.connections ?? []).map((connection) => ({
      id: connection.id,
      title: connection.title,
      ...(connection.description && { description: connection.description }),
      type: "http" as const,
      origins: connection.hosts.map((host) => `https://${host}`),
      maxResponseBytes: connection.maxResponseBytes,
      timeoutSeconds: connection.timeoutSeconds,
    })),
    feeds: [],
  };
}

type OrganizationFields = NonNullable<
  PluginManifestV3["settings"]
>["organization"];
