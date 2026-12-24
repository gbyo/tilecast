import { useMemo } from "react";
import {
  hiddenGroups,
  resolveRegionalFormatting,
  selectRecord,
} from "@tilecast/player-runtime/projection";
import type { LayoutDocument } from "../../api/types";
import { useOrganizationRegionalProfile } from "../../settings/regionalProfile";
import type { LayoutPreviewData } from "./layoutPreviewData";
import { sourceRecordsOf } from "./liveValues";
import { layoutPreviewDateToMs } from "./V2ZonePreview";

/**
 * The groups that a screen would hide for an empty value. A preview leaves
 * their members out of the drawing and out of what a visitor can use.
 */
export function useHiddenGroups(
  document: LayoutDocument | undefined,
  data: LayoutPreviewData | undefined,
  previewDate?: string,
  recordId?: string,
): Set<string> {
  const regional = useOrganizationRegionalProfile();
  let ids: string[] = [];
  if (document && data) {
    const sources = new Map(Object.entries(data.sources));
    const source = document.interaction?.record?.dataSourceId;
    const shown = source ? sources.get(source) : undefined;
    ids = [
      ...hiddenGroups(
        document,
        {
          dataSources: sources,
          at: new Date(
            layoutPreviewDateToMs(previewDate, regional.timezone) ?? Date.now(),
          ),
          regionalFormat: resolveRegionalFormatting(regional),
        },
        // The first item stands in until a visitor selects one.
        source && shown
          ? new Map(sources).set(
              source,
              selectRecord(shown, recordId ?? sourceRecordsOf(shown)[0]?.id),
            )
          : sources,
      ),
    ];
  }
  // The same set while the same groups are hidden, so that effects which read
  // it do not run on every render.
  const key = ids.sort().join("\n");
  return useMemo(() => new Set(key ? key.split("\n") : []), [key]);
}
