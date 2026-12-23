import { useMemo, type CSSProperties, type ReactNode } from "react";
import { api } from "../../api/client";
import type { LayoutDocument } from "../../api/types";
import { useLibraryFonts } from "../../fonts/libraryFonts";
import { LayoutPlacementView } from "./LayoutPlacementView";
import type { LayoutPreviewData } from "./layoutPreviewData";

/** The live Layout canvas shared by the standalone and playlist previews. */
export function LayoutPreviewCanvas({
  document,
  data,
  style,
  previewDate,
  recordId,
  paused,
  muted,
  children,
}: {
  document: LayoutDocument;
  /** The item that a details page shows. Without it, the first one. */
  recordId?: string;
  data?: LayoutPreviewData;
  style?: CSSProperties;
  previewDate?: string;
  paused?: boolean;
  muted?: boolean;
  /** Drawn over the content. */
  children?: ReactNode;
}) {
  useLibraryFonts();
  const assetsById = useMemo(
    () => new Map(data?.assets.map((asset) => [asset.id, asset])),
    [data?.assets],
  );
  const playlistsById = useMemo(
    () => new Map(data?.playlists.map((playlist) => [playlist.id, playlist])),
    [data?.playlists],
  );
  const { canvas, placements } = document;
  const dataSourceId = document.interaction?.record?.dataSourceId;
  const record = useMemo(
    () => (dataSourceId ? { dataSourceId, recordId } : undefined),
    [dataSourceId, recordId],
  );
  return (
    <div
      className="layout-preview-frame"
      style={{
        aspectRatio: `${canvas.width}/${canvas.height}`,
        backgroundColor: canvas.backgroundColor,
        ...style,
      }}
    >
      {canvas.backgroundAssetId &&
        assetsById.get(canvas.backgroundAssetId)?.type === "image" && (
          <img
            className="layout-preview-background"
            src={api.assetPreviewUrl(canvas.backgroundAssetId)}
            alt=""
          />
        )}
      {[...placements]
        .sort((a, b) => a.layer - b.layer)
        .map((item) => (
          <LayoutPlacementView
            key={item.id}
            item={item}
            canvas={canvas}
            content={assetsById.get(item.widgetId ?? item.assetId ?? "")}
            playlist={playlistsById.get(item.playlistId ?? "")}
            assetsById={assetsById}
            sources={data?.sources}
            record={record}
            playbackPreview
            previewDate={previewDate}
            paused={paused}
            muted={muted}
          />
        ))}
      {children}
    </div>
  );
}
