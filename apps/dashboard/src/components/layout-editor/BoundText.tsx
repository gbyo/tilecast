import {
  resolveBoundText,
  resolveRegionalFormatting,
  selectRecord,
  type ManifestDataSource,
} from "@tilecast/player-runtime/projection";
import { useQuery } from "@tanstack/react-query";
import type { LayoutBinding } from "../../api/types";
import type { SelectedRecord } from "../../content/selectedRecord";
import { useOrganizationRegionalProfile } from "../../settings/regionalProfile";
import { previewSource } from "./layoutPreviewData";
import { sourcePreviewQuery } from "./sourceRecords";
import { layoutPreviewDateToMs } from "./V2ZonePreview";

type Regional = ReturnType<typeof useOrganizationRegionalProfile>;

function boundText(
  binding: LayoutBinding,
  source: ManifestDataSource,
  regional: Regional,
  record?: SelectedRecord,
  previewDate?: string,
) {
  const first = source.dataDocument?.datasets.find(
    (dataset) => dataset.kind === "records",
  )?.records?.[0]?.id;
  return resolveBoundText(
    binding,
    binding.record === "selected"
      ? selectRecord(source, record?.recordId ?? first)
      : source,
    {
      at: new Date(
        layoutPreviewDateToMs(previewDate, regional.timezone) ?? Date.now(),
      ),
      regionalFormat: resolveRegionalFormatting(regional),
    },
  );
}

/** The text that a Player shows for a binding, or its field without data. */
export function BoundText({
  binding,
  source,
  record,
  previewDate,
}: {
  binding: LayoutBinding;
  source?: ManifestDataSource;
  record?: SelectedRecord;
  previewDate?: string;
}) {
  const regional = useOrganizationRegionalProfile();
  if (!source)
    return (
      binding.fallbackText ||
      `${binding.prefix ?? ""}{{${binding.field}}}${binding.suffix ?? ""}`
    );
  return <>{boundText(binding, source, regional, record, previewDate)}</>;
}

/**
 * The same text while the author edits the Layout. A layer without a value
 * shows the name of the value instead, so that it stays on the canvas.
 */
export function EditorBoundText({ binding }: { binding: LayoutBinding }) {
  const { dataSourceId, field } = binding;
  const preview = useQuery({
    ...sourcePreviewQuery(dataSourceId),
    enabled: Boolean(dataSourceId),
  });
  const source = preview.data
    ? previewSource(dataSourceId, preview.data)
    : undefined;
  const regional = useOrganizationRegionalProfile();
  const text = source ? boundText(binding, source, regional) : "";
  if (text) return text;
  const label = source?.dataDocument?.datasets
    .flatMap(({ fields }) => fields ?? [])
    .find(({ key }) => key === field)?.label;
  return <span style={{ opacity: 0.5 }}>{label || field}</span>;
}
