/**
 * A Data Source can hold several named datasets, for example the views and
 * the results of a form. A Widget reads one of them. These helpers say which
 * one, and which source fields it can use.
 */
import type {
  ContentDefinitionField,
  DataSourceDataset,
  DataSourceField,
} from "@/api/types";
import type { WidgetConfiguration } from "../widgetEditorModel";
import { fieldText } from "./fieldContext";

export type SourceData = {
  readonly fields?: readonly DataSourceField[];
  readonly datasets?: readonly DataSourceDataset[];
};

/** The datasets a Widget can name. The Player reads no other kind by name. */
export function namedDatasets(source: SourceData | undefined) {
  return (source?.datasets ?? []).filter(
    ({ kind }) => kind === "records" || kind === "time_series",
  );
}

export const datasetName = (dataset: DataSourceDataset) =>
  dataset.label || dataset.id;

/** The root control that names the dataset of this Data Source control. */
export function datasetControl(
  rootFields: readonly ContentDefinitionField[],
  sourceKey: string,
) {
  return rootFields.find((field) => field.ui?.datasetOf === sourceKey);
}

/** The dataset name the configuration holds for a Data Source control. */
export function chosenDataset(
  rootFields: readonly ContentDefinitionField[],
  rootValues: WidgetConfiguration,
  sourceKey: string,
) {
  const control = datasetControl(rootFields, sourceKey);
  return control ? fieldText(rootValues[control.key]) : "";
}

/** The dataset a Player reads, in the order `pickDataset` looks for one. */
export function readDataset(source: SourceData | undefined, name: string) {
  const datasets = namedDatasets(source);
  return (
    datasets.find(({ id }) => id === name) ??
    datasets.find(({ kind }) => kind === "records") ??
    datasets[0]
  );
}

/** The source fields without the ones that only another dataset has. */
export function selectableFields(
  source: SourceData | undefined,
  name: string,
): readonly DataSourceField[] {
  const fields = source?.fields ?? [];
  const read = readDataset(source, name);
  if (!read) return fields;
  const own = new Set(read.fields);
  const elsewhere = new Set(
    namedDatasets(source)
      .flatMap((dataset) => dataset.fields)
      .filter((key) => !own.has(key)),
  );
  return fields.filter(({ key }) => !elsewhere.has(key));
}

/**
 * The dataset to name when the author connects a source. A source that labels
 * its datasets can get more of them later, so the Widget names the one it
 * shows now.
 */
export function connectedDataset(source: SourceData, current: string): string {
  const datasets = namedDatasets(source);
  if (datasets.some(({ id }) => id === current)) return current;
  return datasets.some(({ label }) => label)
    ? (readDataset(source, "")?.id ?? "")
    : "";
}
