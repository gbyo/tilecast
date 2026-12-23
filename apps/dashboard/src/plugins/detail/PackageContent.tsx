/**
 * What an installed package adds for screens: its Widgets, ready to create,
 * and the data it publishes for them. Anyone who may use plugins sees it.
 */
import { useQuery } from "@tanstack/react-query";
import { DetailSection } from "@tilecast/catalog/plugins";
import { WidgetGrid, WidgetStage } from "@tilecast/catalog/widgets";
import { ChevronRight, Database } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import type { InstalledPackage } from "@/api/types";
import { useCapabilities } from "@/auth/capabilities";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { newWidgetPath } from "@/content/widget-explorer/newWidgetPath";
import { unavailableReason } from "@/content/widget-explorer/WidgetUnavailableReason";
import { explorerWidgets } from "@/content/widget-explorer/widgetExplorerModel";
import { contentQueries } from "@/data/content";
import { useFormatLocale } from "@/i18n";
import { feedsClient, feedsKey } from "@/plugin-host/hosted/feeds/api";
import {
  FeedStateBadge,
  FeedStateNotice,
} from "@/plugin-host/hosted/feeds/FeedState";
import {
  packageHasConnections,
  packageHasFeeds,
  packageHasSettings,
  packageRoute,
} from "../packageHostModel";

export function PackageContent({
  installedPackage,
}: {
  installedPackage: InstalledPackage;
}) {
  return (
    <>
      <PackageWidgets packageId={installedPackage.packageId} />
      {packageHasFeeds(installedPackage) && (
        <PackageFeeds installedPackage={installedPackage} />
      )}
    </>
  );
}

function PackageWidgets({ packageId }: { packageId: string }) {
  const { t } = useTranslation("plugins");
  const { can } = useCapabilities();
  const definitions = useQuery({
    ...contentQueries.definitions(),
    enabled: can("widget.read"),
  });
  const widgets = explorerWidgets(
    (definitions.data?.widgets ?? []).filter(
      ({ source }) =>
        source?.kind === "package" && source.packageId === packageId,
    ),
    { state: "ready", plugins: [] },
  );
  if (widgets.length === 0) return null;
  return (
    <DetailSection
      id="detail-widgets"
      title={t("storeDetail.content.widgets")}
      description={t("storeDetail.content.widgetsBody")}
    >
      <WidgetGrid>
        {widgets.map((widget) => {
          const reason = unavailableReason(widget);
          const { name, description } = widget.definition;
          return (
            <li key={widget.id} className="grid min-w-0 content-start gap-2.5">
              <WidgetStage widget={widget} muted={Boolean(reason)} />
              <div className="grid min-w-0 gap-0.5">
                <h3 className="text-sm font-medium">{name}</h3>
                <p className="text-sm text-muted-foreground">
                  {reason ?? description}
                </p>
              </div>
              {!reason && can("widget.edit") && (
                <Link
                  to={newWidgetPath(widget.id)}
                  aria-label={t("storeDetail.content.createNamed", { name })}
                  className={buttonVariants({ className: "w-fit" })}
                >
                  {t("storeDetail.content.create")}
                </Link>
              )}
            </li>
          );
        })}
      </WidgetGrid>
    </DetailSection>
  );
}

function PackageFeeds({
  installedPackage,
}: {
  installedPackage: InstalledPackage;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const locale = useFormatLocale();
  const { packageId } = installedPackage;
  const feeds = useQuery({
    queryKey: feedsKey(packageId),
    queryFn: feedsClient(packageId).list,
  });
  if (feeds.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>{t("hosted.feeds.loadError")}</AlertDescription>
      </Alert>
    );
  const items = feeds.data?.items ?? [];
  if (items.length === 0) return null;
  const waiting = items.some(({ state }) => state === "pending");
  const needsSetup =
    waiting &&
    (packageHasConnections(installedPackage) ||
      packageHasSettings(installedPackage));
  return (
    <DetailSection
      id="detail-feeds"
      title={t("storeDetail.content.feeds")}
      description={t("storeDetail.content.feedsBody")}
    >
      <ItemGroup className="gap-2">
        {items.map((dataset) => (
          <Item
            key={dataset.id}
            variant="outline"
            size="sm"
            render={
              <Link to={`${packageRoute(packageId)}/feeds/${dataset.id}`} />
            }
          >
            <ItemMedia variant="icon">
              <Database aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {dataset.name}
                <FeedStateBadge state={dataset.state} />
              </ItemTitle>
              <ItemDescription>
                {[
                  t("hosted.feeds.records", { count: dataset.records }),
                  dataset.publishedAt
                    ? t("hosted.feeds.publishedAt", {
                        date: new Date(dataset.publishedAt).toLocaleString(
                          locale,
                        ),
                      })
                    : t("hosted.feeds.neverPublished"),
                  t("hosted.feeds.widgetsUsing", {
                    count: dataset.widgetsUsing,
                  }),
                ].join(" · ")}
              </ItemDescription>
            </ItemContent>
            <ItemActions aria-hidden="true">
              <ChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      {needsSetup ? (
        <Alert>
          <AlertDescription>{t("storeDetail.content.setup")}</AlertDescription>
        </Alert>
      ) : (
        items.length === 1 && <FeedStateNotice state={items[0]!.state} />
      )}
    </DetailSection>
  );
}
