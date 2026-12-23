import { Blocks, SearchX } from "lucide-react";
import { useId, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@tilecast/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tilecast/ui/empty";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tilecast/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@tilecast/ui/toggle-group";
import { WidgetCard, WidgetGrid, WidgetRow } from "./widget-card";
import {
  ALL_WIDGETS,
  inCatalogOrder,
  isIntegration,
  searchWidgets,
  widgetCategoryFilters,
  widgetCategoryLabel,
  type WidgetCategoryFilter,
  type WidgetListing,
} from "./widget-model";

/** The categories where there is no room for the rail. */
export function WidgetCategorySelect({
  category,
  onCategory,
}: {
  category: WidgetCategoryFilter;
  onCategory: (category: WidgetCategoryFilter) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <Select
      items={widgetCategoryFilters.map((name) => ({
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
        {widgetCategoryFilters.map((name) => (
          <SelectItem key={name} value={name}>
            {widgetCategoryLabel(t, name)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Every Widget a person can choose, as photographs of the real Widgets, with
 * a category rail beside it. Place it in a `@container/explorer`.
 */
export function WidgetBrowser<T extends WidgetListing>({
  widgets,
  query,
  onClearSearch,
  category,
  onCategory,
  to,
  unavailable,
  emptyActions,
  children,
}: {
  widgets: readonly T[];
  query: string;
  onClearSearch: () => void;
  category: WidgetCategoryFilter;
  onCategory: (category: WidgetCategoryFilter) => void;
  /** Where a Widget leads. */
  to: (widget: T) => string;
  /** Why a Widget cannot be opened; nothing for one that can. */
  unavailable?: (widget: T) => ReactNode;
  /** Further ways on when nothing matches. */
  emptyActions?: ReactNode;
  /** Shown below the Widgets. */
  children?: ReactNode;
}) {
  const { t } = useTranslation(["content", "common"]);
  const id = useId();
  const matches = useMemo(
    () => inCatalogOrder(searchWidgets(widgets, query)),
    [widgets, query],
  );
  const within = (name: WidgetCategoryFilter) =>
    name === ALL_WIDGETS
      ? matches
      : matches.filter((widget) => widget.category === name);
  const shown = within(category);
  const pictured = shown.filter((widget) => !isIntegration(widget));
  const integrations = shown.filter(isIntegration);
  const label = (name: WidgetCategoryFilter) => widgetCategoryLabel(t, name);

  return (
    <div
      className="grid min-w-0 gap-x-8 gap-y-5 @4xl/explorer:grid-cols-[11rem_minmax(0,1fr)]"
      data-widget-browser=""
    >
      {/* The rail: categories with how many Widgets each one holds. */}
      <ToggleGroup
        orientation="vertical"
        data-needs-script=""
        spacing={0.5}
        aria-label={t("widgets.gallery.categoriesLabel")}
        className="sticky top-6 hidden w-full self-start @4xl/explorer:flex"
        value={[category]}
        onValueChange={([next]) => {
          if (next) onCategory(next as WidgetCategoryFilter);
        }}
      >
        {widgetCategoryFilters.map((name) => (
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
            actions={emptyActions}
            // Another category may hold what this one does not.
            elsewhere={category !== ALL_WIDGETS && matches.length > 0}
            onEverywhere={() => onCategory(ALL_WIDGETS)}
            onClear={() => {
              onClearSearch();
              onCategory(ALL_WIDGETS);
            }}
          />
        ) : (
          <>
            {pictured.length > 0 && (
              <section aria-labelledby={`${id}-widgets`}>
                <h2 id={`${id}-widgets`} className="sr-only">
                  {category === ALL_WIDGETS
                    ? t("widgets.gallery.browseAll")
                    : label(category)}
                </h2>
                <WidgetGrid>
                  {pictured.map((widget) => (
                    <li key={widget.id} className="min-w-0">
                      <WidgetCard
                        widget={widget}
                        to={to(widget)}
                        unavailable={unavailable?.(widget)}
                      />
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
                      <WidgetRow
                        widget={widget}
                        to={to(widget)}
                        unavailable={unavailable?.(widget)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {children}
          </>
        )}
      </div>
    </div>
  );
}

function NoMatches({
  query,
  elsewhere,
  onEverywhere,
  onClear,
  actions,
}: {
  query: string;
  elsewhere: boolean;
  onEverywhere: () => void;
  onClear: () => void;
  actions?: ReactNode;
}) {
  const { t } = useTranslation("content");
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
        {actions}
      </EmptyContent>
    </Empty>
  );
}
