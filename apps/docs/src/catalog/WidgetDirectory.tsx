import "./i18n";
import { Puzzle } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { WidgetBrowser, WidgetCategorySelect } from "@tilecast/catalog/widgets";
import {
  ALL_WIDGETS,
  type WidgetCategoryFilter,
  type WidgetListing,
} from "@tilecast/catalog/widget-model";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@tilecast/ui/item";
import { SearchField } from "@tilecast/ui/search-field";
import { useHydrated } from "./use-hydrated";

/** The Widget gallery as a public page. Every Widget is in the HTML. */
export function WidgetDirectory({
  widgets,
}: {
  widgets: (WidgetListing & { path: string })[];
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<WidgetCategoryFilter>(ALL_WIDGETS);
  const query = useDeferredValue(search.trim());
  const hydrated = useHydrated();
  return (
    <div className="@container/explorer grid min-w-0 gap-5">
      <div
        className="flex min-w-0 gap-2 @2xl/explorer:max-w-xl"
        data-needs-script=""
        data-pagefind-ignore=""
        inert={!hydrated}
      >
        <SearchField
          value={search}
          onValueChange={setSearch}
          label="Search Widgets"
          placeholder="Search Widgets"
          clearLabel="Clear search"
          className="max-w-none min-w-0 basis-0"
        />
        <WidgetCategorySelect category={category} onCategory={setCategory} />
      </div>
      <WidgetBrowser
        widgets={widgets}
        query={query}
        onClearSearch={() => setSearch("")}
        category={category}
        onCategory={setCategory}
        to={({ path }) => path}
      >
        <Item variant="muted" render={<a href="/plugins/" />}>
          <ItemMedia variant="icon">
            <Puzzle aria-hidden="true" />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Find more Widgets</ItemTitle>
            <ItemDescription>
              Plugins can add Widgets to Tilecast.
            </ItemDescription>
          </ItemContent>
        </Item>
      </WidgetBrowser>
    </div>
  );
}
