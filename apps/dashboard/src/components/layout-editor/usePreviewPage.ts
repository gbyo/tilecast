import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { LayoutDocument } from "../../api/types";
import { contentQueries } from "../../data/content";
import { layoutQueries } from "../../data/layouts";
import { playlistQueries } from "../../data/playlists";
import {
  useLayoutPreviewData,
  type LayoutPreviewData,
} from "./layoutPreviewData";
import { widgetInteractionOf } from "./tapActions";
import { visitorZones, type VisitPage } from "./useVisitorSession";

/** The page on screen. The one before it stays until this one can show. */
export type ShownPage = VisitPage & {
  name?: string;
  /** Absent for a playlist, and for content that cannot be loaded. */
  document?: LayoutDocument;
  data?: LayoutPreviewData;
};

/** Loads the page that a visit wants, and says what is on screen meanwhile. */
export function usePreviewPage({
  startLayoutId,
  wanted,
  date,
}: {
  startLayoutId: string;
  wanted: VisitPage;
  date: string;
}) {
  const page = wanted.page ?? {
    kind: "layout" as const,
    layoutId: startLayoutId,
  };
  const layoutId = page.kind === "layout" ? page.layoutId : "";
  const layout = useQuery(layoutQueries.detail(layoutId));
  const playlistId = page.kind === "playlist" ? page.playlistId : "";
  const playlist = useQuery({
    ...playlistQueries.published(playlistId),
    enabled: Boolean(playlistId),
    retry: false,
  });
  const usesWidgets = Boolean(
    layout.data?.draft.placements.some((item) => item.widgetInput),
  );
  const definitions = useQuery({
    ...contentQueries.definitions(),
    enabled: usesWidgets,
  });
  const preview = useLayoutPreviewData(layout.data?.draft, date);
  const content = layoutId ? layout : playlist;

  const [shown, setShown] = useState<ShownPage>();
  const ready =
    content.isError ||
    (content.data &&
      !(usesWidgets && definitions.isLoading) &&
      // The first page fills in while its data loads.
      (!layoutId || !preview.isLoading || !shown));
  if (ready) {
    const next: ShownPage = {
      ...wanted,
      name: content.data?.name,
      document: layoutId ? layout.data?.draft : undefined,
      data: preview.data,
    };
    if (
      shown?.visit !== next.visit ||
      shown.document !== next.document ||
      shown.name !== next.name ||
      (next.data && shown.data !== next.data)
    )
      setShown(next);
  }

  const zones = useMemo(() => {
    const widgets = new Map(
      shown?.data?.assets.map((asset) => [asset.id, asset]),
    );
    return shown?.document
      ? visitorZones(shown.document, (item) =>
          widgetInteractionOf(
            definitions.data,
            widgets.get(item.widgetId ?? ""),
          ),
        )
      : [];
  }, [shown?.document, shown?.data, definitions.data]);

  return {
    shown,
    zones,
    /** The wanted page cannot load. */
    unavailable: content.isError,
    /** A Player does not have the wanted page. */
    unpublished:
      !content.isLoading &&
      (content.isError ||
        (layoutId !== "" && layout.data?.publishedRevision == null)),
    loading: preview.isLoading,
    failures: preview.isError ? 1 : (preview.data?.failures ?? 0),
  };
}
