import type { WidgetDataset, WidgetDataDocument } from "@tilecast/widget-sdk";

/** The item of a details page. Without an ID, the first one is the sample. */
export type SelectedRecord = { dataSourceId: string; recordId?: string };

export const recordsOf = (
  document: WidgetDataDocument | null,
): WidgetDataset | undefined =>
  document?.datasets.find((dataset) => dataset.kind === "records");

/** The data with only the selected item, as a details page shows it. */
export function selectedRecordOnly(
  document: WidgetDataDocument,
  recordId?: string,
): WidgetDataDocument {
  const dataset = recordsOf(document);
  if (!dataset) return document;
  const records = dataset.records ?? [];
  return {
    ...document,
    datasets: [
      {
        ...dataset,
        dateSelection: undefined,
        records:
          recordId === undefined
            ? records.slice(0, 1)
            : records.filter((record) => record.id === recordId),
      },
    ],
  };
}
