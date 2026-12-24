import {
  presentationPath,
  useOpenNativeWorkflow,
} from "@/native-presentation/openNativePresentation";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, Plus } from "lucide-react";
import type {
  PluginCategoryFilter,
  PluginSourceFilter,
} from "@tilecast/catalog/plugin-model";
import { PluginFilters, PluginResults } from "@tilecast/catalog/plugins";
import type { PluginMarketplaceStatus } from "../api/types";
import { apiErrorMessage } from "../i18n";
import { useAuth } from "../auth/AuthProvider";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { AddCustomRepositoryDialog } from "../plugins/AddCustomRepositoryDialog";
import {
  filterStoreEntries,
  usePluginStore,
  useRefreshMarketplaceCatalog,
} from "../plugins/pluginCatalog";
import { canManage } from "../plugins/shared";
import { StudioCatalogHost } from "../plugins/StudioCatalogHost";
import { storeCardView } from "../plugins/storeCardView";

/**
 * Explore: the searchable plugin store. Release-owned, marketplace, and
 * custom entries share one card grid. Featured marketplace listings lead
 * in a carousel until the person searches or narrows the filters.
 */
export function PluginStorePage() {
  const { t } = useTranslation(["plugins", "common"]);
  const auth = useAuth();
  const store = usePluginStore();
  const refresh = useRefreshMarketplaceCatalog(auth.status?.csrfToken ?? "");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PluginCategoryFilter>("All");
  const [source, setSource] = useState<PluginSourceFilter>("all");
  const [addOpen, setAddOpen] = useState(false);
  const openNativeWorkflow = useOpenNativeWorkflow();
  const addRepository = () => {
    openNativeWorkflow(
      {
        path: presentationPath("plugin-repository-add"),
        title: t("store.add.title"),
        size: "compact",
      },
      () => setAddOpen(true),
    );
  };
  const canRefresh = canManage(auth.status);

  const entries = useMemo(() => store.data?.items ?? [], [store.data]);
  const sourceKinds = useMemo(
    () => [...new Set(entries.map((entry) => entry.source.kind))].sort(),
    [entries],
  );
  const results = useMemo(
    () => filterStoreEntries(entries, query, category, source),
    [entries, query, category, source],
  );
  const views = useMemo(
    () =>
      results.flatMap((entry) => {
        const view = storeCardView(entry);
        return view ? [view] : [];
      }),
    [results],
  );
  const filtered = Boolean(
    query.trim() || category !== "All" || source !== "all",
  );
  // A narrowed view answers a question; unrelated featured cards would
  // dilute it. Featured always draws from the unfiltered store.
  const featured = useMemo(
    () =>
      filtered
        ? []
        : entries.flatMap((entry) => {
            const view = storeCardView(entry);
            return view?.featured ? [view] : [];
          }),
    [entries, filtered],
  );

  return (
    <StudioCatalogHost>
      <main className="grid gap-4">
        <h1 className="sr-only">{t("store.title")}</h1>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            {t("store.description")}
          </p>
          {canRefresh && (
            <Button
              variant="default"
              className="ml-auto"
              onClick={() => void addRepository()}
            >
              <Plus data-icon="inline-start" aria-hidden="true" />
              {t("store.add.action")}
            </Button>
          )}
        </div>
        <AddCustomRepositoryDialog
          open={addOpen}
          onClose={() => setAddOpen(false)}
          csrfToken={auth.status?.csrfToken ?? ""}
        />

        {store.isError && (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertDescription>{t("list.loadError")}</AlertDescription>
            <Button variant="outline" onClick={() => void store.refetch()}>
              {t("common:actions.retry")}
            </Button>
          </Alert>
        )}

        <MarketplaceStatusNotice
          marketplace={store.data?.marketplace}
          canRefresh={canManage(auth.status)}
          refreshing={refresh.isPending}
          refreshError={refresh.error}
          onRefresh={() => refresh.mutate()}
        />

        <PluginFilters
          query={query}
          category={category}
          source={source}
          sourceKinds={sourceKinds}
          onQueryChange={setQuery}
          onCategoryChange={setCategory}
          onSourceChange={setSource}
        />

        {(!store.isError || store.data) && (
          <PluginResults
            loading={store.isLoading}
            views={views}
            featured={featured}
            filtered={filtered}
          />
        )}
      </main>
    </StudioCatalogHost>
  );
}

function MarketplaceStatusNotice({
  marketplace,
  canRefresh,
  refreshing,
  refreshError,
  onRefresh,
}: {
  marketplace?: PluginMarketplaceStatus;
  canRefresh: boolean;
  refreshing: boolean;
  refreshError: unknown;
  onRefresh: () => void;
}) {
  const { t } = useTranslation("plugins");
  if (!marketplace?.error && !marketplace?.stale && !refreshError) {
    return null;
  }

  const failed = Boolean(marketplace?.error) || Boolean(refreshError);
  return (
    <Alert variant={failed ? "destructive" : "default"}>
      <CircleAlert aria-hidden="true" />
      <AlertTitle>
        {failed
          ? t("store.marketplace.errorTitle")
          : t("store.marketplace.staleTitle")}
      </AlertTitle>
      <AlertDescription>
        {marketplace?.error ??
          (marketplace?.stale
            ? t("store.marketplace.staleDescription")
            : undefined)}
        {refreshError
          ? `${marketplace?.error || marketplace?.stale ? " " : ""}${apiErrorMessage(refreshError)}`
          : ""}
      </AlertDescription>
      {canRefresh && (
        <AlertAction>
          <Button
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={onRefresh}
          >
            {refreshing
              ? t("store.marketplace.refreshing")
              : t("store.marketplace.refresh")}
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}
