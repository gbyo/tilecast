import { queryOptions } from "@tanstack/react-query";
import type { WidgetDataDocument } from "@tilecast/widget-sdk";
import { api } from "../../api/client";
import type {
  Asset,
  ContentDefinitionCatalog,
  DataSource,
} from "../../api/types";
import { recordsOf } from "../../content/selectedRecord";
import { previewToDataDocument } from "../../content/widgetPreviewResources";
import {
  widgetPreviewConfiguration,
  widgetPreviewDataSourceIds,
} from "../../content/widgetPreviewSources";

export type RecordField = { key: string; label: string; type: string };

/** The data of a saved source, which every preview of it shares. */
export const sourcePreviewQuery = (id: string, date?: string) =>
  queryOptions({
    queryKey: ["widget-v2-source-preview", id, date ?? null],
    queryFn: () => api.previewSavedDataSource(id, date),
    retry: false,
  });

/** The fields that a text can show from an item of the source. */
export function recordFields(
  document: WidgetDataDocument | null,
): RecordField[] {
  const dataset = recordsOf(document);
  if (dataset?.fields?.length)
    return dataset.fields.map(({ key, label, type }) => ({
      key,
      label: label || key,
      type,
    }));
  return Object.keys(dataset?.records?.[0]?.values ?? {}).map((key) => ({
    key,
    label: key,
    type: "text",
  }));
}

/** The field that names an item. */
export const nameField = <Field extends RecordField>(
  fields: readonly Field[],
): Field | undefined =>
  fields.find((field) => /^(title|name|full_?name)$/i.test(field.key)) ??
  fields.find((field) => field.type === "text") ??
  fields[0];

/** The items of the source by name, to try a details page with. */
export function sampleItems(
  document: WidgetDataDocument | null | undefined,
): Array<{ value: string; label: string }> {
  if (!document) return [];
  const name = nameField(recordFields(document))?.key ?? "";
  return (recordsOf(document)?.records ?? []).map(({ id, values }) => ({
    value: id,
    label: values[name]?.text || id,
  }));
}

export const loadRecordFields = async (id: string): Promise<RecordField[]> =>
  recordFields(previewToDataDocument(await api.previewSavedDataSource(id)));

/** The Widget reads the source, so it can show one item of it. */
export function widgetUsesSource(
  definitions: ContentDefinitionCatalog | undefined,
  asset: Asset | undefined,
  dataSourceId: string,
): boolean {
  const widget = asset?.widget;
  if (!widget) return false;
  return widgetPreviewDataSourceIds(
    definitions?.widgets.find((entry) => entry.id === widget.provider)
      ?.configurationSchema.fields ?? [],
    widgetPreviewConfiguration(
      widget.authorConfiguration ?? widget.configuration ?? {},
      widget.managedDataSourceId,
    ),
    widget.managedDataSourceId,
  ).includes(dataSourceId);
}

/** The sources with items that a details page can show. */
export const recordSources = (
  sources: readonly DataSource[],
  definitions?: ContentDefinitionCatalog,
): DataSource[] =>
  sources.filter(
    (source) =>
      definitions?.dataSources.find(
        (definition) => definition.id === source.provider,
      )?.outputSchema.kind === "records",
  );
