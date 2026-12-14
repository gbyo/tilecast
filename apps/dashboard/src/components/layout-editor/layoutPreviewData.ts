import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { Asset, LayoutDocument, Playlist } from "../../api/types";
import { previewRecordsFromDatasets } from "./previewDatasets";
import type { LivePreviewData } from "./WidgetLivePreview";

export type LayoutPreviewData = {
  assets: Asset[];
  playlists: Playlist[];
  previewValues: Record<string, Record<string, string>>;
  failures: number;
};

const widgetDataSourceId = (asset?: Asset): string | undefined => {
  const widget = asset?.widget;
  if (!widget) return undefined;
  if (["ticker", "menu", "list", "table", "agenda"].includes(widget.provider))
    return (widget.configuration as { dataSourceId?: string }).dataSourceId;
  return undefined;
};

async function loadLayoutPreviewData(
  document: LayoutDocument,
  date?: string,
): Promise<LayoutPreviewData> {
  const playlistIds = Array.from(
    new Set(
      document.placements
        .map((placement) => placement.playlistId)
        .filter((value): value is string => Boolean(value)),
    ),
  );
  const playlistResults = await Promise.allSettled(
    playlistIds.map((playlistId) =>
      __PUBLIC_DEMO__
        ? api.playlist(playlistId, "published")
        : api.playlist(playlistId),
    ),
  );
  const playlists = playlistResults.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );

  const assetIds = new Set<string>();
  if (document.canvas.backgroundAssetId)
    assetIds.add(document.canvas.backgroundAssetId);
  document.placements.forEach((placement) => {
    if (placement.assetId) assetIds.add(placement.assetId);
    if (placement.widgetId) assetIds.add(placement.widgetId);
  });
  playlists.forEach((playlist) =>
    playlist.items.forEach((item) => {
      if (item.assetType !== "layout") assetIds.add(item.assetId);
    }),
  );
  const assetResults = await Promise.allSettled(
    Array.from(assetIds).map((assetId) => api.asset(assetId)),
  );
  const assets = assetResults.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );

  let previewValues: Record<string, Record<string, string>>;
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  const dataSourceIds = new Set<string>();
  document.placements.forEach((placement) => {
    const bindingId = placement.primitive?.binding?.dataSourceId;
    if (bindingId) dataSourceIds.add(bindingId);
    const widgetSourceId = placement.widgetId
      ? widgetDataSourceId(assetsById.get(placement.widgetId))
      : undefined;
    if (widgetSourceId) dataSourceIds.add(widgetSourceId);
  });
  assets.forEach((asset) => {
    const dataSourceId = widgetDataSourceId(asset);
    if (dataSourceId) dataSourceIds.add(dataSourceId);
  });

  try {
    const resolved = await Promise.all(
      Array.from(dataSourceIds).map(async (dataSourceId) => {
        const preview = await api.previewSavedDataSource(dataSourceId, date);
        if ("records" in preview) {
          return [
            dataSourceId,
            {
              provider: "manual" as const,
              records: preview.records.map((record) => ({
                id: record.id,
                title:
                  record.values.title ??
                  Object.values(record.values).find(Boolean) ??
                  "",
                values: record.values,
              })),
              emptyState: "No items available",
            },
          ] as const;
        }
        if ("datasets" in preview) {
          return [
            dataSourceId,
            {
              provider: "json" as const,
              records: previewRecordsFromDatasets(preview.datasets),
              emptyState: "No items available",
            },
          ] as const;
        }
        if ("configuration" in preview) {
          const { configuration } = preview;
          if ("events" in configuration.data) {
            return [
              dataSourceId,
              {
                provider: "calendar" as const,
                events: configuration.data.events,
                emptyState: configuration.emptyState,
              },
            ] as const;
          }
          return [
            dataSourceId,
            {
              provider: "json" as const,
              records: configuration.data.records,
              emptyState: configuration.emptyState,
            },
          ] as const;
        }
        throw new Error("Unsupported preview shape for " + dataSourceId);
      }),
    );
    const live = Object.fromEntries(resolved) as LivePreviewData;
    const values: Record<string, Record<string, string>> = {};
    Object.entries(live).forEach(([dataSourceId, source]) => {
      const record = source.records?.[0];
      if (!record) return;
      const fields: Record<string, string> = { ...(record.values ?? {}) };
      (["title", "subtitle", "date", "author", "description"] as const).forEach(
        (key) => {
          const value = record[key];
          if (value) fields[key] = value;
        },
      );
      values[dataSourceId] = fields;
    });
    previewValues = values;
  } catch {
    previewValues = {};
  }

  return {
    assets,
    playlists,
    previewValues,
    failures:
      playlistResults.filter((result) => result.status === "rejected").length +
      assetResults.filter((result) => result.status === "rejected").length,
  };
}

export function useLayoutPreviewData(document?: LayoutDocument, date?: string) {
  return useQuery({
    queryKey: ["layout-preview-data", document, date],
    queryFn: () => loadLayoutPreviewData(document!, date),
    enabled: Boolean(document),
    retry: false,
  });
}
