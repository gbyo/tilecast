import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { RuntimeLayoutZone } from "@tilecast/player-runtime/visitor";
import { useCallback } from "react";
import { recordsOf } from "../../content/selectedRecord";
import { previewToDataDocument } from "../../content/widgetPreviewResources";
import { layoutQueries } from "../../data/layouts";
import { sourcePreviewQuery } from "./sourceRecords";

export type HasRecord = (layoutId: string, recordId: string) => boolean;

/**
 * Whether a details page can show an item. A Player ignores a tap on an item
 * that the source of the page does not have, so a preview does the same. A page
 * or a source that did not load is not known, so the preview opens it and says
 * what is wrong.
 */
export function useHasRecord(date: string): HasRecord {
  const queryClient = useQueryClient();
  return useCallback(
    (layoutId, recordId) => {
      const page = queryClient.getQueryData(
        layoutQueries.detail(layoutId).queryKey,
      );
      if (!page) return true;
      const source = page.draft.interaction?.record?.dataSourceId;
      if (!source) return false;
      const preview = queryClient.getQueryData(
        sourcePreviewQuery(source, date).queryKey,
      );
      if (!preview) return true;
      return (
        recordsOf(previewToDataDocument(preview))?.records?.some(
          (record) => record.id === recordId,
        ) ?? false
      );
    },
    [queryClient, date],
  );
}

/** Loads the details pages that Widgets on screen can open, for `useHasRecord`. */
export function useLinkedRecords(
  zones: readonly RuntimeLayoutZone[],
  date: string,
) {
  const layoutIds = zones.flatMap((zone) =>
    Object.values(zone.widgetInput?.on ?? {}).flatMap((action) =>
      action.action === "open_record" ? [action.layoutId] : [],
    ),
  );
  const pages = useQueries({
    queries: [...new Set(layoutIds)].map((id) => layoutQueries.detail(id)),
  });
  const sourceIds = pages.flatMap(
    ({ data }) => data?.draft.interaction?.record?.dataSourceId ?? [],
  );
  useQueries({
    queries: [...new Set(sourceIds)].map((id) => sourcePreviewQuery(id, date)),
  });
}
