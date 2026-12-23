/**
 * Browsing Widgets by Data Source: pick a saved source, then see the Widgets
 * that can show it. The source travels to the editor with the choice.
 */
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Database, SearchX } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import type { DataSource, DataSourceDefinition } from "@/api/types";
import { useCapabilities } from "@/auth/capabilities";
import { useDataSourceLibrary } from "@/components/content/widget-editor/fields/dataSourceLibrary";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { contentQueries } from "@/data/content";
import { apiErrorMessage } from "@/i18n";
import {
  WidgetCard,
  WidgetGrid,
  WidgetGridSkeleton,
} from "@tilecast/catalog/widgets";
import { providerLabel, sourceIcon } from "../dataSourceProviderMeta";
import { studioWidgetComponent } from "../studioWidgets";
import { newWidgetPath } from "./newWidgetPath";
import { useConnectedSource } from "./useConnectedSource";
import { SampleTag, WidgetDataPreview } from "./WidgetDataPreview";
import { widgetsForSource } from "./widgetDataFit";
import { unavailableReason } from "./WidgetUnavailableReason";
import type { ExplorerWidget } from "./widgetExplorerModel";

export function DataSourceExplorer({
  widgets,
  query,
  sourceId,
  onSource,
  returnTo,
}: {
  widgets: readonly ExplorerWidget[];
  /** Narrows the list of sources. */
  query: string;
  sourceId: string;
  /** Choose a source, or null to go back to the list. */
  onSource: (id: string | null) => void;
  returnTo: string | null;
}) {
  const library = useDataSourceLibrary();
  const catalog = useQuery(contentQueries.definitions());
  const definitions = catalog.data?.dataSources ?? [];
  return sourceId ? (
    <SourceWidgets
      key={sourceId}
      widgets={widgets}
      sourceId={sourceId}
      onChange={() => onSource(null)}
      returnTo={returnTo}
    />
  ) : (
    <SourceList
      query={query}
      library={library}
      definitions={definitions}
      onSource={onSource}
    />
  );
}

function SourceIdentity({
  name,
  provider,
  definition,
}: {
  name: string;
  provider: DataSource["provider"];
  definition: DataSourceDefinition | undefined;
}) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <>
      <ItemMedia variant="icon" aria-hidden="true">
        {sourceIcon(provider, definition, 16)}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>
          {definition && !definition.legacyEditor
            ? definition.name
            : providerLabel(provider, t)}
        </ItemDescription>
      </ItemContent>
    </>
  );
}

function Problem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <Empty className="border py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlert aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{t("widgets.gallery.source.loadFailed")}</EmptyTitle>
        <EmptyDescription>{apiErrorMessage(error)}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={onRetry}>
          {t("common:actions.retry")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function SourceList({
  query,
  library,
  definitions,
  onSource,
}: {
  query: string;
  library: ReturnType<typeof useDataSourceLibrary>;
  definitions: readonly DataSourceDefinition[];
  onSource: (id: string) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const { can } = useCapabilities();
  const heading = useId();
  if (library.isError)
    return (
      <Problem error={library.error} onRetry={() => void library.refetch()} />
    );
  // A source whose provider the catalog does not describe cannot be matched
  // to a Widget, here or in the editor.
  const sources = (library.data?.items ?? []).filter((source) =>
    definitions.some((definition) => definition.id === source.provider),
  );
  if (library.isSuccess && sources.length === 0)
    return (
      <Empty className="border py-12">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Database aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{t("widgets.gallery.source.noneTitle")}</EmptyTitle>
          <EmptyDescription>
            {t("widgets.gallery.source.noneBody")}
          </EmptyDescription>
        </EmptyHeader>
        {can("datasource.edit") && (
          <EmptyContent>
            <Link
              to="/data-sources/new"
              className={buttonVariants({ variant: "outline" })}
            >
              {t("widgets.gallery.source.add")}
            </Link>
          </EmptyContent>
        )}
      </Empty>
    );
  const needle = query.toLowerCase();
  const matches = sources.filter((source) =>
    source.name.toLowerCase().includes(needle),
  );
  return (
    <section aria-labelledby={heading} className="grid min-w-0 gap-4">
      <h2 id={heading} className="text-base font-semibold">
        {t("widgets.gallery.source.choose")}
      </h2>
      {library.isSuccess && matches.length === 0 ? (
        <Empty className="border py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchX aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("widgets.gallery.source.noMatch")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3">
          {library.isPending
            ? Array.from({ length: 6 }, (_, index) => (
                <li key={index} aria-hidden="true">
                  <Skeleton className="h-16 w-full rounded-lg" />
                </li>
              ))
            : matches.map((source) => (
                <li key={source.id} className="min-w-0">
                  <Item
                    variant="outline"
                    className="h-full items-start text-start hover:bg-muted"
                    render={
                      <button
                        type="button"
                        onClick={() => onSource(source.id)}
                      />
                    }
                  >
                    <SourceIdentity
                      name={source.name}
                      provider={source.provider}
                      definition={definitions.find(
                        (entry) => entry.id === source.provider,
                      )}
                    />
                  </Item>
                </li>
              ))}
        </ul>
      )}
    </section>
  );
}

function SourceWidgets({
  widgets,
  sourceId,
  onChange,
  returnTo,
}: {
  widgets: readonly ExplorerWidget[];
  sourceId: string;
  onChange: () => void;
  returnTo: string | null;
}) {
  const { t } = useTranslation(["content", "common"]);
  const heading = useId();
  const previewLabel = useId();
  const [previewing, setPreviewing] = useState(false);
  const catalog = useQuery(contentQueries.definitions());
  const { source, loading, error, retry } = useConnectedSource(sourceId);
  const matches = useMemo(
    () => (source ? widgetsForSource(widgets, source) : []),
    [widgets, source],
  );
  const back = (
    <Button variant="outline" size="sm" onClick={onChange}>
      {t("widgets.gallery.source.change")}
    </Button>
  );
  if (loading) return <WidgetGridSkeleton />;
  if (!source)
    return (
      <div className="grid justify-items-start gap-4">
        {back}
        <Problem error={error} onRetry={retry} />
      </div>
    );
  return (
    <section aria-labelledby={heading} className="grid min-w-0 gap-5">
      <h2 id={heading} className="sr-only">
        {t("widgets.gallery.source.results", { name: source.name })}
      </h2>
      <Item variant="muted">
        <SourceIdentity
          name={source.name}
          provider={source.definition.id}
          definition={source.definition}
        />
        <ItemActions className="flex-wrap gap-x-4">
          {matches.length > 0 && (
            <Field orientation="horizontal" className="w-auto">
              <Switch
                id={previewLabel}
                checked={previewing}
                onCheckedChange={setPreviewing}
              />
              <FieldLabel htmlFor={previewLabel} className="font-normal">
                {t("widgets.gallery.source.preview")}
              </FieldLabel>
            </Field>
          )}
          {back}
        </ItemActions>
      </Item>
      {matches.length === 0 ? (
        <Empty className="border py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchX aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("widgets.gallery.source.noFit")}</EmptyTitle>
            <EmptyDescription>
              {t("widgets.gallery.source.noFitBody")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <WidgetGrid>
          {matches.map((widget) => {
            // A package's code runs only where its author opens it, so its
            // image stays.
            const component =
              previewing &&
              !widget.unavailable &&
              widget.definition.source?.kind !== "package"
                ? studioWidgetComponent(catalog.data, widget.id)
                : null;
            return (
              <li key={widget.id} className="min-w-0">
                <WidgetCard
                  widget={widget}
                  unavailable={unavailableReason(widget)}
                  to={newWidgetPath(widget.id, {
                    returnTo,
                    dataSource: source.id,
                  })}
                  live={
                    component ? (
                      <WidgetDataPreview
                        definition={widget.definition}
                        component={component}
                        source={source}
                      />
                    ) : (
                      previewing && <SampleTag />
                    )
                  }
                />
              </li>
            );
          })}
        </WidgetGrid>
      )}
    </section>
  );
}
