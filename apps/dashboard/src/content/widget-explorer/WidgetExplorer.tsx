/**
 * The Widget Explorer (/widgets/new): every Widget an author can add, as
 * photographs of the real Widgets. Choosing one opens the Widget editor.
 *
 * Browsing costs nothing but images. No Widget mounts and no Data Source is
 * read until the author asks to preview their own data.
 */
import { useQuery } from "@tanstack/react-query";
import {
  ALL_WIDGETS,
  isWidgetCategory,
  type WidgetCategoryFilter,
} from "@tilecast/catalog/widget-model";
import {
  WidgetBrowser,
  WidgetCategorySelect,
  WidgetGridSkeleton,
} from "@tilecast/catalog/widgets";
import { CircleAlert, Puzzle } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { useCapabilities } from "@/auth/capabilities";
import { DashboardSearch } from "@/components/DashboardListToolbar";
import { PageHeader } from "@/components/PageHeader";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { contentQueries } from "@/data/content";
import { apiErrorMessage } from "@/i18n";
import { usePackages, usePluginCatalog } from "@/plugins/pluginCatalog";
import { StudioCatalogHost } from "@/plugins/StudioCatalogHost";
import { DataSourceExplorer } from "./DataSourceExplorer";
import { newWidgetPath } from "./newWidgetPath";
import { unavailableReason } from "./WidgetUnavailableReason";
import {
  explorerWidgets,
  type PluginCatalogState,
} from "./widgetExplorerModel";

function usePluginCatalogState(): PluginCatalogState {
  const plugins = usePluginCatalog();
  return useMemo(
    () =>
      plugins.isSuccess
        ? { state: "ready", plugins: plugins.data.items }
        : { state: plugins.isError ? "error" : "loading" },
    [plugins.isSuccess, plugins.isError, plugins.data],
  );
}

export function WidgetExplorer({
  returnTo,
  onCancel,
}: {
  /** A validated in-app path the editor returns to. */
  returnTo: string | null;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const { can } = useCapabilities();
  const definitions = useQuery(contentQueries.definitions());
  const plugins = usePluginCatalogState();
  const [params, setParams] = useSearchParams();
  const packages = usePackages(can("plugins.use"));
  const widgets = useMemo(
    () =>
      explorerWidgets(
        definitions.data?.widgets ?? [],
        plugins,
        new Map(
          (packages.data ?? []).map(({ packageId, manifest }) => [
            packageId,
            manifest.name,
          ]),
        ),
      ),
    [definitions.data, plugins, packages.data],
  );
  const canReadSources = can("datasource.read");
  const bySource = canReadSources && params.get("by") === "data-source";

  // What is being browsed lives in the URL, so Back from the editor returns
  // to it.
  const browse = (
    changes: Record<string, string | null>,
    { replace }: { replace: boolean },
  ) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace },
    );

  const category = categoryFrom(params);
  const setCategory = (next: WidgetCategoryFilter) =>
    browse({ category: next === ALL_WIDGETS ? null : next }, { replace: true });
  const sourceId = params.get("source") ?? "";
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());

  const body = definitions.isPending ? (
    <WidgetGridSkeleton />
  ) : definitions.isError ? (
    <Empty className="border py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlert aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{t("widgets.gallery.loadFailed")}</EmptyTitle>
        <EmptyDescription>
          {apiErrorMessage(definitions.error)}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => void definitions.refetch()}>
          {t("common:actions.retry")}
        </Button>
      </EmptyContent>
    </Empty>
  ) : bySource ? (
    <DataSourceExplorer
      widgets={widgets}
      query={query}
      sourceId={sourceId}
      onSource={(id) => {
        setSearch("");
        browse({ source: id }, { replace: false });
      }}
      returnTo={returnTo}
    />
  ) : (
    <WidgetBrowser
      widgets={widgets}
      query={query}
      onClearSearch={() => setSearch("")}
      category={category}
      onCategory={setCategory}
      to={(widget) => newWidgetPath(widget.id, { returnTo })}
      unavailable={unavailableReason}
      emptyActions={
        can("plugins.use") && (
          <Link
            to="/plugins/store"
            className={buttonVariants({ variant: "ghost" })}
          >
            {t("widgets.gallery.moreTitle")}
          </Link>
        )
      }
    >
      <MoreWidgets />
    </WidgetBrowser>
  );
  const searchLabel = bySource
    ? t("widgets.gallery.source.search")
    : t("widgets.gallery.searchLabel");

  return (
    <StudioCatalogHost>
      <main
        data-slot="widget-explorer"
        aria-busy={definitions.isPending}
        className="@container/explorer grid min-w-0 gap-5"
      >
        <PageHeader
          className="flex-nowrap!"
          title={t("widgets.gallery.title")}
          description={t("widgets.gallery.subtitle")}
          actions={
            <Button variant="outline" onClick={onCancel}>
              {t("common:actions.cancel")}
            </Button>
          }
        />
        <Tabs
          className="gap-5"
          value={bySource ? "source" : "all"}
          onValueChange={(value) => {
            setSearch("");
            browse(
              { by: value === "source" ? "data-source" : null, source: null },
              { replace: true },
            );
          }}
        >
          <div className="flex flex-col gap-3 @2xl/explorer:flex-row @2xl/explorer:items-center">
            {canReadSources && (
              <TabsList
                aria-label={t("widgets.gallery.browseLabel")}
                className="w-full @2xl/explorer:w-fit"
              >
                <TabsTrigger value="all" className="px-2.5">
                  {t("widgets.gallery.browseAll")}
                </TabsTrigger>
                <TabsTrigger value="source" className="px-2.5">
                  {t("widgets.gallery.browseSource")}
                </TabsTrigger>
              </TabsList>
            )}
            {/* One source is its own answer; there is nothing left to search. */}
            {!(bySource && sourceId) && (
              <div className="flex min-w-0 flex-1 gap-2 @2xl/explorer:max-w-xl">
                <DashboardSearch
                  value={search}
                  onValueChange={setSearch}
                  label={searchLabel}
                  placeholder={searchLabel}
                  clearLabel={t("widgets.gallery.clearSearch")}
                  className="max-w-none min-w-0 basis-0"
                />
                {!bySource && (
                  <WidgetCategorySelect
                    category={category}
                    onCategory={setCategory}
                  />
                )}
              </div>
            )}
          </div>
          <TabsContent value={bySource ? "source" : "all"}>{body}</TabsContent>
        </Tabs>
      </main>
    </StudioCatalogHost>
  );
}

function categoryFrom(params: URLSearchParams): WidgetCategoryFilter {
  const value = params.get("category");
  return isWidgetCategory(value) ? value : ALL_WIDGETS;
}

/** The way to Widgets this installation does not have yet. */
function MoreWidgets() {
  const { t } = useTranslation("content");
  const { can } = useCapabilities();
  if (!can("plugins.use")) return null;
  return (
    <Item variant="muted" render={<Link to="/plugins/store" />}>
      <ItemMedia variant="icon">
        <Puzzle aria-hidden="true" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t("widgets.gallery.moreTitle")}</ItemTitle>
        <ItemDescription>{t("widgets.gallery.moreBody")}</ItemDescription>
      </ItemContent>
    </Item>
  );
}
