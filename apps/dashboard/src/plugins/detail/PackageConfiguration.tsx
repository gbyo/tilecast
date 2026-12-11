import { useTranslation } from "react-i18next";
import { Database, Plug, SlidersHorizontal } from "lucide-react";
import { Link } from "react-router";
import { buttonVariants } from "../../components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../components/ui/item";
import type { InstalledPackage } from "../../api/types";
import {
  packageHasConnections,
  packageHasFeeds,
  packageHasSettings,
  packageRoute,
} from "../packageHostModel";
import { DetailSection } from "@tilecast/catalog/plugins";

const actionsClass = "w-full sm:w-auto [&>a]:w-full sm:[&>a]:w-auto";

/**
 * Links to the settings, connections and feeds of an installed package that
 * declares them. Tilecast stores all three; the package reads its settings,
 * sends requests through its connections and publishes its feeds.
 */
export function PackageConfiguration({
  installedPackage,
}: {
  installedPackage: InstalledPackage;
}) {
  const { t } = useTranslation("plugins");
  const settings = packageHasSettings(installedPackage);
  const connections = packageHasConnections(installedPackage);
  const feeds = packageHasFeeds(installedPackage);
  if (!settings && !connections && !feeds) return null;
  const base = packageRoute(installedPackage.packageId);
  return (
    <DetailSection
      id="detail-configuration"
      title={t("storeDetail.configuration.title")}
    >
      <ItemGroup>
        {feeds && (
          <Item variant="muted" size="sm">
            <ItemMedia variant="icon">
              <Database aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("storeDetail.configuration.feeds")}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {t("storeDetail.configuration.feedsBody")}
              </ItemDescription>
            </ItemContent>
            <ItemActions className={actionsClass}>
              <Link
                className={buttonVariants({ variant: "outline" })}
                to={`${base}/feeds`}
              >
                {t("storeDetail.configuration.openFeeds")}
              </Link>
            </ItemActions>
          </Item>
        )}
        {settings && (
          <Item variant="muted" size="sm">
            <ItemMedia variant="icon">
              <SlidersHorizontal aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("storeDetail.configuration.settings")}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {t("storeDetail.configuration.settingsBody")}
              </ItemDescription>
            </ItemContent>
            <ItemActions className={actionsClass}>
              <Link
                className={buttonVariants({ variant: "outline" })}
                to={`${base}/settings`}
              >
                {t("storeDetail.configuration.openSettings")}
              </Link>
            </ItemActions>
          </Item>
        )}
        {connections && (
          <Item variant="muted" size="sm">
            <ItemMedia variant="icon">
              <Plug aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {t("storeDetail.configuration.connections")}
              </ItemTitle>
              <ItemDescription className="line-clamp-none">
                {t("storeDetail.configuration.connectionsBody")}
              </ItemDescription>
            </ItemContent>
            <ItemActions className={actionsClass}>
              <Link
                className={buttonVariants({ variant: "outline" })}
                to={`${base}/connections`}
              >
                {t("storeDetail.configuration.openConnections")}
              </Link>
            </ItemActions>
          </Item>
        )}
      </ItemGroup>
    </DetailSection>
  );
}
