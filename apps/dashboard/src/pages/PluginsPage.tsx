import { useTranslation } from "react-i18next";
import { CircleAlert, Plus, Puzzle } from "lucide-react";
import { Link, Navigate, useSearchParams } from "react-router";
import type { PluginStoreEntry, PluginSummary } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { useConfirm } from "../components/ConfirmDialog";
import { PageHeader } from "../components/PageHeader";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button, buttonVariants } from "../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../components/ui/item";
import { Skeleton } from "../components/ui/skeleton";
import {
  hasStudioRoute,
  instanceSummary,
  pluginStatusKey,
  usePluginLifecycle,
  usePluginStore,
} from "../plugins/pluginCatalog";
import { apiErrorMessage } from "../i18n";
import { PluginIcon } from "../plugins/PluginIcon";
import { PluginSourceBadge } from "@tilecast/catalog/plugins";
import { canManage } from "../plugins/shared";

/**
 * Installed plugins: what this installation has chosen to add. Everything
 * else lives on the Explore route. `?add=<package id>` redirects there, so
 * bookmarks and older global-search results keep working.
 */
export function PluginsPage() {
  const { t } = useTranslation(["plugins", "common"]);
  const auth = useAuth();
  const [searchParams] = useSearchParams();
  const store = usePluginStore();
  const canInstall = canManage(auth.status);
  const { remove } = usePluginLifecycle(auth.status?.csrfToken ?? "");
  const { confirm, dialog: confirmDialog } = useConfirm();
  const addParam = searchParams.get("add");

  if (addParam !== null) {
    return (
      <Navigate
        to={
          addParam && addParam !== "1"
            ? `/plugins/store/${encodeURIComponent(addParam)}`
            : "/plugins/store"
        }
        replace
      />
    );
  }

  const entries = store.data?.items ?? [];
  // The Installed tab manages release-owned plugins below and installed
  // external packages after them. Uninstalled marketplace and custom
  // entries never appear here; they live on the Explore route.
  const installed = entries.filter((entry) => entry.plugin?.installed);
  const installedPackages = entries.filter(
    (entry) => entry.marketplace?.installed || entry.custom?.installed,
  );
  // A failed load with no usable data owns the content area: the alert is
  // the state, not a companion to an empty list. Stale data still renders
  // alongside the alert.
  const loadFailed = store.isError && !store.data;
  const unsupported = (store.data?.unsupportedInstallations ?? []).filter(
    (item) => !item.retired,
  );
  const retired = (store.data?.unsupportedInstallations ?? []).filter(
    (item) => item.retired,
  );

  const removeRetired = async (id: string) => {
    const confirmed = await confirm({
      title: t("list.retiredRemoveTitle", { id }),
      body: t("list.retiredRemoveBody", { id }),
      action: t("list.retiredRemoveAction"),
      destructive: true,
    });
    if (confirmed) remove.mutate(id);
  };

  return (
    <main className="grid gap-4">
      <PageHeader
        title={t("list.title")}
        description={t("list.subtitle")}
        actions={
          installed.length > 0 || installedPackages.length > 0 ? (
            <Link
              to="/plugins/store"
              className={buttonVariants({ variant: "default" })}
            >
              <Plus data-icon="inline-start" aria-hidden="true" />
              {canInstall ? t("list.addAction") : t("list.browseAction")}
            </Link>
          ) : undefined
        }
      />

      {store.isError && (
        <Alert variant="destructive">
          <CircleAlert aria-hidden="true" />
          <AlertDescription>{t("list.loadError")}</AlertDescription>
        </Alert>
      )}

      {unsupported.length > 0 && (
        <Alert>
          <CircleAlert aria-hidden="true" />
          <AlertTitle>{t("list.unsupportedTitle")}</AlertTitle>
          <AlertDescription>
            {t("list.unsupportedBody", {
              count: unsupported.length,
              ids: unsupported.map((item) => item.pluginId).join(", "),
            })}
          </AlertDescription>
        </Alert>
      )}

      {retired.length > 0 && (
        <Alert>
          <CircleAlert aria-hidden="true" />
          <AlertTitle>{t("list.retiredTitle")}</AlertTitle>
          <AlertDescription>
            {t("list.retiredBody", {
              count: retired.length,
              ids: retired.map((item) => item.pluginId).join(", "),
            })}
            {canInstall && (
              <div className="mt-2 flex flex-wrap gap-2">
                {retired.map((item) => (
                  <Button
                    key={item.pluginId}
                    variant="outline"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => void removeRetired(item.pluginId)}
                  >
                    {t("list.retiredRemove", { id: item.pluginId })}
                  </Button>
                ))}
              </div>
            )}
            {remove.error && (
              <p role="alert" className="mt-2 text-destructive">
                {apiErrorMessage(remove.error)}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}

      {store.isLoading ? (
        <ItemGroup className="gap-2" aria-label={t("list.loading")}>
          {[0, 1].map((key) => (
            <Skeleton key={key} className="h-24 rounded-xl" />
          ))}
        </ItemGroup>
      ) : installed.length === 0 &&
        installedPackages.length === 0 &&
        !store.isError ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Puzzle aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("list.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("list.emptyDescription")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Link
              to="/plugins/store"
              className={buttonVariants({ variant: "default" })}
            >
              <Plus data-icon="inline-start" aria-hidden="true" />
              {canInstall ? t("list.addAction") : t("list.browseAction")}
            </Link>
          </EmptyContent>
        </Empty>
      ) : loadFailed ? null : (
        <>
          <ItemGroup className="gap-2" aria-label={t("list.installedLabel")}>
            {installed.map((entry) => (
              <InstalledPlugin key={entry.packageId} entry={entry} />
            ))}
          </ItemGroup>
          {installedPackages.length > 0 && (
            <section aria-label={t("packages.title")} className="grid gap-2">
              <h2 className="text-base font-semibold">{t("packages.title")}</h2>
              <ItemGroup className="gap-2">
                {installedPackages.map((entry) => (
                  <InstalledPackageRow key={entry.packageId} entry={entry} />
                ))}
              </ItemGroup>
            </section>
          )}
        </>
      )}
      {confirmDialog}
    </main>
  );
}

/**
 * One installed external package: its name, version, and provenance,
 * linking to the store entry that manages it.
 */
function InstalledPackageRow({ entry }: { entry: PluginStoreEntry }) {
  const { t } = useTranslation("plugins");
  const external = entry.marketplace ?? entry.custom;
  if (!external) return null;
  return (
    <Item
      variant="outline"
      size="sm"
      render={
        <Link to={`/plugins/store/${encodeURIComponent(entry.packageId)}`} />
      }
      className="text-left hover:bg-muted"
    >
      <ItemMedia variant="image" className="bg-muted">
        <Puzzle aria-hidden="true" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{external.name}</ItemTitle>
        <ItemDescription className="max-sm:line-clamp-none">
          {external.description}
        </ItemDescription>
      </ItemContent>
      <ItemFooter className="flex-wrap justify-start gap-2 text-sm text-muted-foreground">
        <PluginSourceBadge source={entry.source} />
        <span className="tabular-nums">
          {t("store.detail.version", {
            version: external.installedVersion ?? external.version,
          })}
        </span>
        {entry.marketplace?.updateAvailable && (
          <Badge variant="secondary">{t("store.detail.updateAvailable")}</Badge>
        )}
      </ItemFooter>
    </Item>
  );
}

function InstalledPlugin({ entry }: { entry: PluginStoreEntry }) {
  const { t } = useTranslation("plugins");
  const plugin: PluginSummary | undefined = entry.plugin;
  if (!plugin) return null;
  const statusKey = pluginStatusKey(plugin);
  return (
    <Item variant="outline">
      <ItemMedia variant="image" className="bg-muted">
        <PluginIcon pluginId={plugin.id} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{plugin.name}</ItemTitle>
        <ItemDescription className="max-sm:line-clamp-none">
          {plugin.description}
        </ItemDescription>
      </ItemContent>
      {/* A phone row gives the description the full width. */}
      <ItemActions className="max-sm:order-1 max-sm:basis-full max-sm:justify-end">
        {hasStudioRoute(plugin.managementPath) && (
          <Link
            to={plugin.managementPath}
            className={buttonVariants({ variant: "outline", size: "sm" })}
            aria-label={t("list.openLabel", { name: plugin.name })}
          >
            {t("list.openAction")}
          </Link>
        )}
      </ItemActions>
      <ItemFooter className="flex-wrap justify-start gap-2 text-sm text-muted-foreground">
        <PluginSourceBadge source={entry.source} />
        <span className="tabular-nums">{instanceSummary(plugin)}</span>
        <span aria-hidden="true" className="max-sm:hidden">
          ·
        </span>
        <Badge
          variant={statusKey === "status.attention" ? "outline" : "secondary"}
        >
          {statusKey === "status.attention" && (
            <CircleAlert aria-hidden="true" />
          )}
          {t(statusKey)}
        </Badge>
        {plugin.attention[0] && (
          <span className="flex items-center gap-1 text-xs">
            {statusKey !== "status.attention" && (
              <CircleAlert className="size-3.5" aria-hidden="true" />
            )}
            {plugin.attention[0].message}
          </span>
        )}
      </ItemFooter>
    </Item>
  );
}
