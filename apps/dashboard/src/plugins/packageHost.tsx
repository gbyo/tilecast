import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { apiErrorMessage } from "@/i18n";
import type { InstalledPackage } from "../api/types";
import { PluginPageChromeContext } from "../plugin-host/pageChrome";
import { HostedSettingsPage } from "../plugin-host/hosted/HostedSettingsPage";
import { HostedConnectionEditor } from "../plugin-host/hosted/connections/HostedConnectionEditor";
import { HostedConnectionsPage } from "../plugin-host/hosted/connections/HostedConnectionsPage";
import { HostedFeedRecordsPage } from "../plugin-host/hosted/feeds/HostedFeedRecordsPage";
import { HostedFeedsPage } from "../plugin-host/hosted/feeds/HostedFeedsPage";
import {
  packageHasConnections,
  packageHasFeeds,
  packageHasSettings,
  packageHostManifest,
  packageRoute,
} from "./packageHostModel";
import { usePackage } from "./pluginCatalog";

type Page = "settings" | "connections" | "connection" | "feeds" | "feed";

const availability: Record<Page, (item: InstalledPackage) => boolean> = {
  settings: packageHasSettings,
  connections: packageHasConnections,
  connection: packageHasConnections,
  feeds: packageHasFeeds,
  feed: packageHasFeeds,
};

/**
 * An installed package's settings, connection or feed page. It loads the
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
  if (!availability[page](item)) {
    return (
      <Alert role="alert">
        <AlertDescription>
          {t("plugins:storeDetail.configuration.unavailable")}
        </AlertDescription>
      </Alert>
    );
  }
  return <PackageHostedContent item={item} page={page} />;
}

function PackageHostedContent({
  item,
  page,
}: {
  item: InstalledPackage;
  page: Page;
}) {
  const { t } = useTranslation(["plugins"]);
  const manifest = useMemo(() => packageHostManifest(item), [item]);
  const chrome = useMemo(
    () => ({
      name: item.manifest.name,
      description: item.manifest.description,
      backTo: packageRoute(item.packageId),
      backLabel: t("plugins:storeDetail.configuration.back", {
        name: item.manifest.name,
      }),
    }),
    [item.manifest.name, item.manifest.description, item.packageId, t],
  );
  const props = {
    pluginId: item.packageId,
    manifest,
    settingsVersion: item.digest,
  };
  return (
    <PluginPageChromeContext.Provider value={chrome}>
      {page === "settings" ? (
        <HostedSettingsPage key={item.digest} {...props} />
      ) : page === "connections" ? (
        <HostedConnectionsPage {...props} />
      ) : page === "connection" ? (
        <HostedConnectionEditor {...props} />
      ) : page === "feeds" ? (
        <HostedFeedsPage {...props} readOnly />
      ) : (
        <HostedFeedRecordsPage {...props} readOnly />
      )}
    </PluginPageChromeContext.Provider>
  );
}
