import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { ManifestDataSource } from "@tilecast/player-runtime/projection";
import { api } from "../../api/client";
import type { Asset, LayoutDocument, Playlist } from "../../api/types";
import {
  previewToDataDocument,
  type SavedSourcePreview,
} from "../../content/widgetPreviewResources";
import { sourcePreviewQuery } from "./sourceRecords";

/** The data that bound texts show, in the form that the Player reads. */
export type PreviewSources = Record<string, ManifestDataSource>;

export type LayoutPreviewData = {
  assets: Asset[];
  playlists: Playlist[];
  sources: PreviewSources;
  failures: number;
};

/** A source preview in the form that the Player reads. */
export const previewSource = (
  id: string,
  preview: SavedSourcePreview,
): ManifestDataSource => ({
  id,
  name: "",
  provider: "",
  configVersion: 1,
  configuration: {},
  dataDocument: previewToDataDocument(
    preview,
  ) as ManifestDataSource["dataDocument"],
});

async function loadLayoutPreviewData(
  queryClient: QueryClient,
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
  // Several Layouts can be drawn together, such as the versions of one Layout,
  // and they ask for the same content once.
  const assetResults = await Promise.allSettled(
    Array.from(assetIds).map((assetId) =>
      queryClient.fetchQuery({
        queryKey: ["layout-preview-asset", assetId],
        queryFn: () => api.asset(assetId),
      }),
    ),
  );
  const assets = assetResults.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );

  const sourceIds = [
    ...new Set([
      ...document.placements.flatMap(
        (placement) => placement.primitive?.binding?.dataSourceId ?? [],
      ),
      ...(document.interaction?.record
        ? [document.interaction.record.dataSourceId]
        : []),
    ]),
  ];
  const sourceResults = await Promise.allSettled(
    sourceIds.map((id) => queryClient.fetchQuery(sourcePreviewQuery(id, date))),
  );
  const sources: PreviewSources = {};
  sourceResults.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    const id = sourceIds[index]!;
    sources[id] = previewSource(id, result.value);
  });

  return {
    assets,
    playlists,
    sources,
    failures:
      playlistResults.filter((result) => result.status === "rejected").length +
      assetResults.filter((result) => result.status === "rejected").length +
      sourceResults.filter((result) => result.status === "rejected").length,
  };
}

export function useLayoutPreviewData(document?: LayoutDocument, date?: string) {
  return useQuery({
    queryKey: ["layout-preview-data", document, date],
    queryFn: ({ client }) => loadLayoutPreviewData(client, document!, date),
    enabled: Boolean(document),
    retry: false,
  });
}
