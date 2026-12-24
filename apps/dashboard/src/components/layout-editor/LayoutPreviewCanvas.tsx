import {
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { layoutFill } from "@tilecast/player-runtime/layout-effects";
import {
  hiddenGroups,
  resolveRegionalFormatting,
} from "@tilecast/player-runtime/projection";
import { api } from "../../api/client";
import type { LayoutDocument } from "../../api/types";
import { useLibraryFonts } from "../../fonts/libraryFonts";
import { useOrganizationRegionalProfile } from "../../settings/regionalProfile";
import { LayoutPlacementView } from "./LayoutPlacementView";
import { canvasUnit } from "./layoutPrimitiveStyle";
import { playEntrances } from "./layoutEntrances";
import type { LayoutPreviewData } from "./layoutPreviewData";
import { layoutPreviewDateToMs } from "./V2ZonePreview";

/** The live Layout canvas shared by the standalone and playlist previews. */
export function LayoutPreviewCanvas({
  document,
  data,
  style,
  previewDate,
  recordId,
  paused,
  muted,
  entrances = false,
  still = false,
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
  /** Plays the entrances when the Layout appears, as a screen does. */
  entrances?: boolean;
  /** Draws a small picture: nothing plays, and Widgets show their thumbnail. */
  still?: boolean;
  /** Drawn over the content. */
  children?: ReactNode;
}) {
  useLibraryFonts();
  const frame = useRef<HTMLDivElement>(null);
  const appeared = useRef(document);
  useLayoutEffect(() => {
    if (
      !entrances ||
      !frame.current ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const running = playEntrances(frame.current, appeared.current);
    return () => running?.cancel();
  }, [entrances]);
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
  const regional = useOrganizationRegionalProfile();
  const hidden = data
    ? hiddenGroups(document, {
        dataSources: new Map(Object.entries(data.sources)),
        at: new Date(
          layoutPreviewDateToMs(previewDate, regional.timezone) ?? Date.now(),
        ),
        regionalFormat: resolveRegionalFormatting(regional),
      })
    : undefined;
  return (
    <div
      ref={frame}
      className="layout-preview-frame"
      style={{
        aspectRatio: `${canvas.width}/${canvas.height}`,
        background: layoutFill(
          canvas.backgroundColor,
          canvas.backgroundGradient,
        ),
        ...canvasUnit(canvas.width),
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
      {placements
        // A Player draws the members of a group, not the group.
        .filter(
          ({ groupId, primitive }) =>
            primitive?.kind !== "group" && !(groupId && hidden?.has(groupId)),
        )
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
            playbackPreview={!still}
            still={still}
            previewDate={previewDate}
            paused={paused}
            muted={muted}
          />
        ))}
      {children}
    </div>
  );
}
