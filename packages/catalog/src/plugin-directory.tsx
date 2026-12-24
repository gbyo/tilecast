import { useTranslation } from "react-i18next";
import { SearchIcon, SearchX } from "lucide-react";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@tilecast/ui/carousel";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tilecast/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@tilecast/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tilecast/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@tilecast/ui/toggle-group";
import { PluginCard, PluginCardSkeleton } from "./plugin-card";
import {
  pluginCategories,
  pluginSourceLabel,
  type PluginCard as View,
  type PluginCategoryFilter,
  type PluginSourceFilter,
} from "./plugin-model";

const categoryLabelKeys = {
  All: "catalog.categories.all",
  Display: "catalog.categories.display",
  Automation: "catalog.categories.automation",
  Workflow: "catalog.categories.workflow",
  Hardware: "catalog.categories.hardware",
} as const satisfies Record<
  PluginCategoryFilter,
  `catalog.categories.${string}`
>;

/** Search, categories, and sources above a plugin directory. */
export function PluginFilters({
  query,
  category,
  source,
  sourceKinds,
  onQueryChange,
  onCategoryChange,
  onSourceChange,
}: {
  query: string;
  category: PluginCategoryFilter;
  source: PluginSourceFilter;
  sourceKinds: string[];
  onQueryChange: (value: string) => void;
  onCategoryChange: (value: PluginCategoryFilter) => void;
  onSourceChange: (value: PluginSourceFilter) => void;
}) {
  const { t } = useTranslation("plugins");
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t("catalog.searchLabel")}
          placeholder={t("catalog.searchPlaceholder")}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </InputGroup>

      <div className="flex flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
        <ToggleGroup
          aria-label={t("catalog.categoryLabel")}
          variant="outline"
          size="sm"
          className="flex-wrap max-sm:w-full max-sm:min-w-0 max-sm:flex-nowrap max-sm:justify-start max-sm:overflow-x-auto max-sm:scrollbar-none"
          value={[category]}
          onValueChange={(value) => {
            const next = value[0] as PluginCategoryFilter | undefined;
            if (next) onCategoryChange(next);
          }}
        >
          {(["All", ...pluginCategories] as PluginCategoryFilter[]).map(
            (name) => (
              <ToggleGroupItem key={name} value={name}>
                {t(categoryLabelKeys[name])}
              </ToggleGroupItem>
            ),
          )}
        </ToggleGroup>

        <Select
          items={[
            { value: "all", label: t("store.sources.all") },
            ...sourceKinds.map((kind) => ({
              value: kind,
              label: pluginSourceLabel(kind, t),
            })),
          ]}
          value={source}
          onValueChange={(next) => {
            if (typeof next === "string") onSourceChange(next);
          }}
        >
          <SelectTrigger aria-label={t("store.sourceLabel")} className="w-fit">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("store.sources.all")}</SelectItem>
            {sourceKinds.map((kind) => (
              <SelectItem key={kind} value={kind}>
                {pluginSourceLabel(kind, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/** A plugin directory: featured plugins, then every plugin that matches. */
export function PluginResults({
  loading = false,
  views,
  featured,
  filtered,
}: {
  loading?: boolean;
  views: View[];
  featured: View[];
  filtered: boolean;
}) {
  const { t } = useTranslation("plugins");
  if (loading) {
    return (
      <div className="@container">
        <div
          role="status"
          aria-busy="true"
          aria-label={t("list.loading")}
          className={cardGridClass}
        >
          {[0, 1, 2, 3, 4, 5].map((key) => (
            <PluginCardSkeleton key={key} />
          ))}
        </div>
      </div>
    );
  }
  if (views.length === 0) {
    return (
      <Empty className="py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchX aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            {filtered ? t("catalog.emptySearchTitle") : t("store.emptyTitle")}
          </EmptyTitle>
          <EmptyDescription>
            {filtered
              ? t("catalog.emptySearchDescription")
              : t("store.emptyDescription")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div className="@container grid gap-6">
      {featured.length > 0 && <FeaturedPlugins views={featured} />}
      <section
        aria-label={featured.length > 0 ? t("store.allPlugins") : undefined}
        className="grid gap-3"
      >
        {featured.length > 0 && (
          <h2 className="text-sm font-medium">{t("store.allPlugins")}</h2>
        )}
        <ul className={cardGridClass}>
          {views.map((view) => (
            <li key={view.packageId} className="min-w-0">
              <PluginCard view={view} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/**
 * The grid sizes by the space the page leaves it, not by the viewport,
 * because an application's navigation takes a variable share of the width: one
 * column when narrow, two when medium, three when wide.
 */
export const cardGridClass = "grid gap-4 @lg:grid-cols-2 @4xl:grid-cols-3";

function FeaturedPlugins({ views }: { views: View[] }) {
  const { t } = useTranslation("plugins");
  return (
    <Carousel
      opts={{ align: "start", containScroll: "trimSnaps" }}
      aria-label={t("store.featured.label")}
      // The viewport clips at its edge; a little padding keeps each card's
      // ring and shadow from being cut off.
      className="grid gap-3 [&_[data-slot=carousel-content]]:-m-1 [&_[data-slot=carousel-content]]:p-1"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium">{t("store.featured.title")}</h2>
        <div className="flex gap-2">
          <CarouselPrevious className="static translate-y-0" />
          <CarouselNext className="static translate-y-0" />
        </div>
      </div>
      <CarouselContent>
        {views.map((view) => (
          <CarouselItem
            key={view.packageId}
            className="basis-full @lg:basis-1/2 @4xl:basis-1/3"
          >
            <PluginCard view={view} variant="featured" />
          </CarouselItem>
        ))}
      </CarouselContent>
    </Carousel>
  );
}
