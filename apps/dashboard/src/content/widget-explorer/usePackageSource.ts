import { useQuery } from "@tanstack/react-query";
import type {
  DataSource,
  DataSourceDefinition,
  WidgetDefinition,
} from "@/api/types";
import { useCapabilities } from "@/auth/capabilities";
import { useDataSourceLibrary } from "@/components/content/widget-editor/fields/dataSourceLibrary";
import { contentQueries } from "@/data/content";
import { compatibleSources } from "../dataSourceBindings";

/**
 * The Data Source a package publishes for its own Widget, when there is
 * exactly one. With several, which one to show is the author's choice.
 */
export function packageSource(
  widget: WidgetDefinition | undefined,
  sources: readonly DataSource[],
  definitions: readonly DataSourceDefinition[],
): string {
  const owner = widget?.source;
  if (owner?.kind !== "package") return "";
  const field = widget?.configurationSchema.fields.find(
    (candidate) => candidate.control === "data_source",
  );
  if (!field) return "";
  const published = compatibleSources(
    field,
    sources,
    definitions.filter(
      ({ source }) =>
        source?.kind === "package" && source.packageId === owner.packageId,
    ),
  );
  return published.length === 1 ? published[0]!.id : "";
}

/** packageSource for a Widget type that is about to be created. */
export function usePackageSource(provider: string | undefined) {
  const { can } = useCapabilities();
  const catalog = useQuery(contentQueries.definitions());
  const widget = catalog.data?.widgets.find(({ id }) => id === provider);
  const enabled = widget?.source?.kind === "package" && can("datasource.read");
  const library = useDataSourceLibrary(enabled);
  return {
    id: packageSource(
      widget,
      library.data?.items ?? [],
      catalog.data?.dataSources ?? [],
    ),
    loading: enabled && library.isLoading,
  };
}
