import "./i18n";
import { useState } from "react";
import { PluginFilters, PluginResults } from "@tilecast/catalog/plugins";
import {
  matchesPlugin,
  type PluginCard,
  type PluginCategoryFilter,
} from "@tilecast/catalog/plugin-model";
import { useHydrated } from "./use-hydrated";

/** The plugin marketplace as a public page. Every plugin is in the HTML. */
export function PluginDirectory({ plugins }: { plugins: PluginCard[] }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PluginCategoryFilter>("All");
  const [source, setSource] = useState("all");
  const hydrated = useHydrated();
  const filtered =
    query.trim() !== "" || category !== "All" || source !== "all";
  const views = plugins.filter((view) =>
    matchesPlugin(
      {
        sourceKind: view.source.kind,
        categories: view.categories,
        text: [
          view.name,
          view.description,
          view.packageId,
          view.publisher ?? "",
          ...view.categories,
        ],
      },
      query,
      category,
      source,
    ),
  );
  return (
    <div className="grid gap-6">
      <div data-needs-script="" data-pagefind-ignore="" inert={!hydrated}>
        <PluginFilters
          query={query}
          category={category}
          source={source}
          sourceKinds={[...new Set(plugins.map(({ source }) => source.kind))]}
          onQueryChange={setQuery}
          onCategoryChange={setCategory}
          onSourceChange={setSource}
        />
      </div>
      <p role="status" className="sr-only" data-pagefind-ignore="">
        {filtered &&
          `${views.length} ${views.length === 1 ? "plugin" : "plugins"}`}
      </p>
      <PluginResults
        views={views}
        featured={filtered ? [] : views.filter(({ featured }) => featured)}
        filtered={filtered}
      />
    </div>
  );
}
