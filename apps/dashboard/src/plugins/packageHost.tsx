import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { apiErrorMessage } from "@/i18n";
import type { InstalledPackage } from "../api/types";
import { PluginPageChromeContext } from "../plugin-host/pageChrome";
import { HostedSettingsPage } from "../plugin-host/hosted/HostedSettingsPage";
import { HostedConnectionEditor } from "../plugin-host/hosted/connections/HostedConnectionEditor";
import { HostedConnectionsPage } from "../plugin-host/hosted/connections/HostedConnectionsPage";
import { usePackage } from "./pluginCatalog";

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

/**
 * The installed package as the hosted settings and connection pages read a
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

type Page = "settings" | "connections" | "connection";

/**
 * An installed package's settings or connection page. It loads the
 * package, then renders the hosted page with the package's name and a way
 * back to the package page.
 */
export function PackageHostedPage({ page }: { page: Page }) {
  const { t } = useTranslation(["plugins", "common"]);
  const { id = "" } = useParams();
  const installed = usePackage(id, id !== "");
  if (installed.isError) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertDescription>{apiErrorMessage(installed.error)}</AlertDescription>
      </Alert>
    );
  }
  if (!installed.data) {
    return <p role="status">{t("common:status.loading")}</p>;
  }
  const item = installed.data;
  const available =
    page === "settings"
      ? packageHasSettings(item)
      : packageHasConnections(item);
  if (!available) {
    return (
      <Alert role="alert">
        <AlertDescription>
          {t("plugins:storeDetail.configuration.unavailable")}
        </AlertDescription>
      </Alert>
    );
  }
  const manifest = packageHostManifest(item);
  const props = { pluginId: item.packageId, manifest };
  return (
    <PluginPageChromeContext.Provider
      value={{
        name: item.manifest.name,
        description: item.manifest.description,
        backTo: packageRoute(item.packageId),
        backLabel: t("plugins:storeDetail.configuration.back", {
          name: item.manifest.name,
        }),
      }}
    >
      {page === "settings" ? (
        <HostedSettingsPage key={item.digest} {...props} />
      ) : page === "connections" ? (
        <HostedConnectionsPage {...props} />
      ) : (
        <HostedConnectionEditor {...props} />
      )}
    </PluginPageChromeContext.Provider>
  );
}
