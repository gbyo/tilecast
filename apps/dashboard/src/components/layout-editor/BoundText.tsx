import {
  resolveBoundText,
  resolveRegionalFormatting,
  selectRecord,
  type ManifestDataSource,
} from "@tilecast/player-runtime/projection";
import type { LayoutBinding } from "../../api/types";
import type { SelectedRecord } from "../../content/selectedRecord";
import { useOrganizationRegionalProfile } from "../../settings/regionalProfile";
import { layoutPreviewDateToMs } from "./V2ZonePreview";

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
