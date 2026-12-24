import {
  AppPlacementPreview,
  AssetPlaybackPreview,
  isPlaylistZoneItem,
  PlaylistZonePreview,
  WidgetLivePreview,
  assetPreviewStyle,
  CropFrame,
} from "./WidgetLivePreview";
import type { LayoutCaptureCoordinator } from "./layoutCaptureReadiness";
import { BoundText, EditorBoundText } from "./BoundText";
import type { PreviewSources } from "./layoutPreviewData";
import type { PlaylistZoneIssue } from "./playlistZoneIssues";
import type { SelectedRecord } from "../../content/selectedRecord";
import {
  Group,
  Image as ImageIcon,
  ListVideo,
  TriangleAlert,
} from "lucide-react";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  Asset,
  LayoutDocument,
  LayoutPlacement,
  Playlist,
} from "../../api/types";
import { api } from "../../api/client";
import { layoutShapeStyle, placementEffectStyle } from "./layoutPrimitiveStyle";
import { LayoutText } from "./LayoutText";

/**
 * A thumbnail is a small JPEG: it blurs at canvas size and turns transparency
 * black. Videos keep their poster.
 */
export const stillUrl = (asset: Asset) =>
  asset.type === "image" && asset.processingStatus === "ready"
    ? api.assetPreviewUrl(asset.id)
    : asset.thumbnailUrl;

export function LayoutPlacementView({
  item,
  canvas,
  content,
  playlist,
  zoneIssue,
  assetsById,
  sources,
  record,
  playbackPreview = false,
  still = false,
  paused,
  muted,
  previewDate,
  captureCoordinator,
  editingText = false,
  cropping = false,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
}: {
  item: LayoutPlacement;
  canvas: LayoutDocument["canvas"];
  content?: Asset;
  playlist?: Playlist;
  /**
   * The zone's Playlist holds items a zone cannot play. The zone then shows
   * that, not a preview of the playable subset: the Player will not publish
   * or play this zone, and the preview must say what actually happens.
   */
  zoneIssue?: PlaylistZoneIssue;
  assetsById?: Map<string, Asset>;
  /** The data that bound texts show. Without it they show their field. */
  sources?: PreviewSources;
  /** The item that a details page shows. */
  record?: SelectedRecord;
  playbackPreview?: boolean;
  still?: boolean;
  paused?: boolean;
  muted?: boolean;
  /** Layout-selected preview date (YYYY-MM-DD) for V2 Widget zones. */
  previewDate?: string;
  /**
   * Capture coordinator owned by the editor canvas. Only the canvas passes it:
   * popup and playlist previews are never rasterized into thumbnails.
   */
  captureCoordinator?: LayoutCaptureCoordinator;
  /** The text editor on the canvas is open over this placement. */
  editingText?: boolean;
  /** The crop editor on the canvas draws this placement. */
  cropping?: boolean;
  onPointerDown?: (event: ReactPointerEvent) => void;
  onDoubleClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation("layouts");
  if (!item.visible) return null;
  const primitive = item.primitive;
  const style: CSSProperties = {
    left: String((item.x / canvas.width) * 100) + "%",
    top: String((item.y / canvas.height) * 100) + "%",
    width: String((item.width / canvas.width) * 100) + "%",
    height: String((item.height / canvas.height) * 100) + "%",
    zIndex: item.layer,
    opacity: cropping ? 0 : item.opacity,
    ...placementEffectStyle(item, content?.type === "image"),
  };
  const playlistPreviewItem = playlist?.items.find(
    (playlistItem) =>
      playlistItem.assetStatus === "ready" && isPlaylistZoneItem(playlistItem),
  );
  return (
    <div
      className={"layout-placement" + (item.locked ? " is-locked" : "")}
      style={style}
      data-layout-placement={item.id}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      // Capture phase so the menu target is set before the Base UI trigger opens.
      onContextMenuCapture={onContextMenu}
    >
      {item.type === "playlistZone" ? (
        zoneIssue ? (
          <div
            className="layout-playlist-zone layout-playlist-zone--invalid"
            role="img"
            aria-label={t("zoneIssue.title")}
          >
            <TriangleAlert size={22} aria-hidden="true" />
            <strong>{zoneIssue.playlistName}</strong>
            <span>{t("zoneIssue.tile")}</span>
          </div>
        ) : playbackPreview && playlist?.items?.length ? (
          <PlaylistZonePreview
            placement={item}
            playlist={playlist}
            assetsById={assetsById ?? new Map()}
            previewDate={previewDate}
            paused={paused}
            muted={muted}
          />
        ) : playlistPreviewItem?.thumbnailUrl ? (
          <img
            className="layout-asset-placement"
            src={playlistPreviewItem.thumbnailUrl}
            alt=""
            draggable={false}
            style={assetPreviewStyle(item.playback)}
          />
        ) : (
          <div className="layout-playlist-zone">
            <ListVideo size={22} />
            <strong>{playlist?.name ?? item.name}</strong>
            <span>
              {t("editor.zoneBadge", {
                count: playlist?.itemCount ?? 0,
              })}
            </span>
          </div>
        )
      ) : item.type === "asset" ? (
        playbackPreview && content ? (
          <AssetPlaybackPreview
            asset={content}
            placement={item}
            paused={paused}
            muted={muted}
          />
        ) : content?.thumbnailUrl ? (
          <CropFrame playback={item.playback}>
            <img
              className="layout-asset-placement"
              src={stillUrl(content)}
              alt=""
              draggable={false}
              style={assetPreviewStyle(item.playback)}
            />
          </CropFrame>
        ) : (
          <div className="layout-placement-placeholder">
            <ImageIcon size={22} />
            <span>{content?.name ?? item.name}</span>
          </div>
        )
      ) : item.type === "widget" ? (
        content?.widget && !still ? (
          <WidgetLivePreview
            asset={content}
            item={item}
            previewDate={previewDate}
            record={item.record === "selected" ? record : undefined}
            captureTracking={
              captureCoordinator
                ? { coordinator: captureCoordinator, zoneId: item.id }
                : undefined
            }
          />
        ) : (
          <AppPlacementPreview asset={content} item={item} />
        )
      ) : primitive?.kind === "text" ? (
        <LayoutText item={item} primitive={primitive} editing={editingText}>
          {!primitive.binding ? (
            primitive.text
          ) : !playbackPreview && !still ? (
            <EditorBoundText binding={primitive.binding} />
          ) : (
            <BoundText
              binding={primitive.binding}
              source={sources?.[primitive.binding.dataSourceId]}
              record={record}
              previewDate={previewDate}
            />
          )}
        </LayoutText>
      ) : primitive?.kind === "group" ? (
        <div className="layout-group-outline">
          <Group size={18} />
          <span>{item.name}</span>
        </div>
      ) : (
        primitive && <div style={layoutShapeStyle(primitive)} />
      )}
    </div>
  );
}
