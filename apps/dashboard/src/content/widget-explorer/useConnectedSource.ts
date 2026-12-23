import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  DataSourceDataset,
  DataSourceDefinition,
  DataSourceField,
} from "@/api/types";
import { dataSourceDetail } from "@/components/content/widget-editor/fields/dataSourceLibrary";
import { contentQueries } from "@/data/content";

/** A saved Data Source with what it takes to connect a Widget to it. */
export interface ConnectedSource {
  readonly id: string;
  readonly name: string;
  readonly definition: DataSourceDefinition;
  readonly fields: readonly DataSourceField[];
  readonly datasets?: readonly DataSourceDataset[];
}

/**
 * The Data Source an author picked before picking a Widget. It reads the saved
 * source and its recorded fields; nothing here contacts the source itself.
 */
export function useConnectedSource(id: string) {
  const catalog = useQuery(contentQueries.definitions());
  const detail = useQuery({ ...dataSourceDetail(id), retry: false });
  const source = useMemo((): ConnectedSource | null => {
    const saved = detail.data;
    const definition = catalog.data?.dataSources.find(
      (candidate) => candidate.id === saved?.provider,
    );
    return saved && definition
      ? {
          id: saved.id,
          name: saved.name,
          definition,
          fields: saved.fields ?? [],
          datasets: saved.datasets,
        }
      : null;
  }, [detail.data, catalog.data]);
  return {
    source,
    loading: Boolean(id) && (detail.isLoading || catalog.isLoading),
    error: detail.error ?? catalog.error,
    retry: () => {
      void detail.refetch();
      void catalog.refetch();
    },
  };
}
