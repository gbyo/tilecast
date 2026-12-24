/**
 * The Data Source behind a field mapping and the suggestion for a slot.
 * Shared by the mapping control and automatic mapping.
 */
import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { suggestFieldMapping } from "@tilecast/widget-kit";
import type {
  ContentDefinitionField,
  DataSourceDetail,
  DataSourceField,
} from "@/api/types";
import { resolveDataSourceKey } from "@/content/dataSourceBindings";
import { dataSourceDetail } from "./dataSourceLibrary";
import { fieldText, type InspectorFieldProps } from "./fieldContext";
import { chosenDataset, selectableFields } from "./sourceDatasets";

/** The fields a Widget can use from the dataset it reads. */
export function useSourceFields(sourceId: string, dataset: string) {
  return useQuery({
    ...dataSourceDetail(sourceId),
    select: useCallback(
      (source: DataSourceDetail) => selectableFields(source, dataset),
      [dataset],
    ),
  });
}

/** The suggested source field for a slot, or "" when nothing fits. */
export function suggestedSourceField(
  field: ContentDefinitionField,
  sourceFields: readonly DataSourceField[],
): string {
  const roles = field.ui?.semanticRole ? [field.ui.semanticRole] : [];
  // A source that declares no roles, such as a plugin feed, often still names
  // its field after one: "end", "location".
  const legacyKeys = [...(field.ui?.legacyKeys ?? []), ...roles];
  return (
    suggestFieldMapping([...sourceFields], {
      [field.key]: {
        roles,
        legacyKeys,
        types:
          field.ui?.typeFallback === false
            ? []
            : (field.dataSourceFieldTypes ?? []),
      },
    })[field.key] ?? ""
  );
}

/** The Data Source a mapping control reads, from its siblings or the root. */
export function mappingSourceId({
  field,
  values,
  fields,
  rootValues,
  rootFields,
}: Pick<
  InspectorFieldProps,
  "field" | "values" | "fields" | "rootValues" | "rootFields"
>) {
  const key = resolveDataSourceKey(field, fields, rootFields);
  return key ? fieldText(values[key]) || fieldText(rootValues[key]) : "";
}

/** The dataset name that goes with the Data Source of a mapping control. */
export function mappingDataset({
  field,
  fields,
  rootValues,
  rootFields,
}: Pick<
  InspectorFieldProps,
  "field" | "fields" | "rootValues" | "rootFields"
>) {
  const key = resolveDataSourceKey(field, fields, rootFields);
  return key ? chosenDataset(rootFields, rootValues, key) : "";
}
