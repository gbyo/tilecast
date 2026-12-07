/**
 * The Widget Explorer (/widgets/new): every Widget an author can add, as
 * photographs of the real Widgets. Choosing one opens the Widget editor.
 *
 * Browsing costs nothing but images. No Widget mounts and no Data Source is
 * read until the author asks to preview their own data.
 */
import { useQuery } from "@tanstack/react-query";
import { Blocks, CircleAlert, Puzzle, SearchX } from "lucide-react";
import { useDeferredValue, useId, useMemo, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { contentQueries } from "@/data/content";
import { apiErrorMessage } from "@/i18n";
import { usePluginCatalog } from "@/plugins/pluginCatalog";
import {
  widgetCategories,
  widgetCategoryLabel,
  type WidgetCategory,
} from "../widgetCategories";
import { DataSourceExplorer } from "./DataSourceExplorer";
import { newWidgetPath } from "./newWidgetPath";
import {
  WidgetExplorerCard,
  WidgetExplorerRow,
  WidgetExplorerSkeleton,
  WidgetGrid,
} from "./WidgetExplorerCard";
import {
  explorerWidgets,
  isWidgetCategory,
  inCatalogOrder,
  isIntegration,
  searchWidgets,
  type ExplorerWidget,
  type PluginCatalogState,
} from "./widgetExplorerModel";

const ALL = "All";
type CategoryFilter = WidgetCategory | typeof ALL;
const categoryOptions: readonly CategoryFilter[] = [ALL, ...widgetCategories];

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
  const widgets = useMemo(
    () => explorerWidgets(definitions.data?.widgets ?? [], plugins),
    [definitions.data, plugins],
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
  const setCategory = (next: CategoryFilter) =>
    browse({ category: next === ALL ? null : next }, { replace: true });
  const sourceId = params.get("source") ?? "";
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());

  const body = definitions.isPending ? (
    <WidgetExplorerSkeleton />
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
    <AllWidgets
      widgets={widgets}
      query={query}
      onClearSearch={() => setSearch("")}
      category={category}
      onCategory={setCategory}
      returnTo={returnTo}
    />
  );
  const searchLabel = bySource
    ? t("widgets.gallery.source.search")
    : t("widgets.gallery.searchLabel");

  return (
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
                <CategorySelect category={category} onCategory={setCategory} />
              )}
            </div>
          )}
        </div>
        <TabsContent value={bySource ? "source" : "all"}>{body}</TabsContent>
      </Tabs>
    </main>
  );
}

/** The categories where there is no room for the rail. */
function CategorySelect({
  category,
  onCategory,
}: {
  category: CategoryFilter;
  onCategory: (category: CategoryFilter) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <Select
      items={categoryOptions.map((name) => ({
        value: name,
        label: widgetCategoryLabel(t, name),
      }))}
      value={category}
      onValueChange={(next) => {
        if (next) onCategory(next);
      }}
    >
      <SelectTrigger
        aria-label={t("widgets.gallery.categoriesLabel")}
        className="w-36 shrink-0 @4xl/explorer:hidden"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {categoryOptions.map((name) => (
          <SelectItem key={name} value={name}>
            {widgetCategoryLabel(t, name)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function categoryFrom(params: URLSearchParams): CategoryFilter {
  const value = params.get("category");
  return isWidgetCategory(value) ? value : ALL;
}

function AllWidgets({
  widgets,
  query,
  onClearSearch,
  category,
  onCategory,
  returnTo,
}: {
  widgets: readonly ExplorerWidget[];
  query: string;
  onClearSearch: () => void;
  category: CategoryFilter;
  onCategory: (category: CategoryFilter) => void;
  returnTo: string | null;
}) {
  const { t } = useTranslation(["content", "common"]);
  const id = useId();
  const matches = useMemo(
    () => inCatalogOrder(searchWidgets(widgets, query)),
    [widgets, query],
  );
  const within = (name: CategoryFilter) =>
    name === ALL
      ? matches
      : matches.filter((widget) => widget.category === name);
  const shown = within(category);
  const pictured = shown.filter((widget) => !isIntegration(widget));
  const integrations = shown.filter(isIntegration);
  const label = (name: CategoryFilter) => widgetCategoryLabel(t, name);
  const to = (provider: string) => newWidgetPath(provider, { returnTo });

  return (
    <div className="grid min-w-0 gap-x-8 gap-y-5 @4xl/explorer:grid-cols-[11rem_minmax(0,1fr)]">
      {/* The rail: categories with how many Widgets each one holds. */}
      <ToggleGroup
        orientation="vertical"
        spacing={0.5}
        aria-label={t("widgets.gallery.categoriesLabel")}
        className="sticky top-6 hidden w-full self-start @4xl/explorer:flex"
        value={[category]}
        onValueChange={([next]) => {
          if (next) onCategory(next as CategoryFilter);
        }}
      >
        {categoryOptions.map((name) => (
          <ToggleGroupItem
            key={name}
            value={name}
            className="w-full justify-between font-normal aria-pressed:font-medium"
          >
            {label(name)}
            <span
              aria-hidden="true"
              className="text-xs font-normal text-muted-foreground tabular-nums"
            >
              {within(name).length}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="grid min-w-0 content-start gap-8">
        <p role="status" className="sr-only">
          {query && t("widgets.gallery.results", { count: shown.length })}
        </p>
        {shown.length === 0 ? (
          <NoMatches
            query={query}
            // Another category may hold what this one does not.
            elsewhere={category !== ALL && matches.length > 0}
            onEverywhere={() => onCategory(ALL)}
            onClear={() => {
              onClearSearch();
              onCategory(ALL);
            }}
          />
        ) : (
          <>
            {pictured.length > 0 && (
              <section aria-labelledby={`${id}-widgets`}>
                <h2 id={`${id}-widgets`} className="sr-only">
                  {category === ALL
                    ? t("widgets.gallery.browseAll")
                    : label(category)}
                </h2>
                <WidgetGrid>
                  {pictured.map((widget) => (
                    <li key={widget.id} className="min-w-0">
                      <WidgetExplorerCard widget={widget} to={to(widget.id)} />
                    </li>
                  ))}
                </WidgetGrid>
              </section>
            )}
            {integrations.length > 0 && (
              <section
                aria-labelledby={`${id}-integrations`}
                className="grid gap-3"
              >
                <h2
                  id={`${id}-integrations`}
                  // Chosen on its own, the filter already names it.
                  className={
                    pictured.length > 0 ? "text-base font-semibold" : "sr-only"
                  }
                >
                  {label("Integrations")}
                </h2>
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3">
                  {integrations.map((widget) => (
                    <li key={widget.id} className="min-w-0">
                      <WidgetExplorerRow widget={widget} to={to(widget.id)} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <MoreWidgets />
          </>
        )}
      </div>
    </div>
  );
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

function NoMatches({
  query,
  elsewhere,
  onEverywhere,
  onClear,
}: {
  query: string;
  elsewhere: boolean;
  onEverywhere: () => void;
  onClear: () => void;
}) {
  const { t } = useTranslation("content");
  const { can } = useCapabilities();
  return (
    <Empty className="border py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {query ? (
            <SearchX aria-hidden="true" />
          ) : (
            <Blocks aria-hidden="true" />
          )}
        </EmptyMedia>
        <EmptyTitle>{t("widgets.gallery.noMatchTitle")}</EmptyTitle>
        {query && (
          <EmptyDescription>
            {t("widgets.gallery.noMatch", { search: query })}
          </EmptyDescription>
        )}
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center">
        {elsewhere ? (
          <Button variant="outline" onClick={onEverywhere}>
            {t("widgets.gallery.searchEverywhere")}
          </Button>
        ) : (
          <Button variant="outline" onClick={onClear}>
            {t("widgets.gallery.clearSearch")}
          </Button>
        )}
        {can("plugins.use") && (
          <Link
            to="/plugins/store"
            className={buttonVariants({ variant: "ghost" })}
          >
            {t("widgets.gallery.moreTitle")}
          </Link>
        )}
      </EmptyContent>
    </Empty>
  );
}
