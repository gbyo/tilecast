import {
  AppPlacementPreview,
  AssetPlaybackPreview,
  isPlaylistZoneItem,
  PlaylistZonePreview,
  WidgetLivePreview,
  assetPreviewStyle,
} from "./WidgetLivePreview";
import type { LayoutCaptureCoordinator } from "./layoutCaptureReadiness";
import { BoundText } from "./BoundText";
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
import { layoutFontStack } from "../../layoutFonts";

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
  paused,
  muted,
  previewDate,
  captureCoordinator,
  onPointerDown,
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
  paused?: boolean;
  muted?: boolean;
  /** Layout-selected preview date (YYYY-MM-DD) for V2 Widget zones. */
  previewDate?: string;
  /**
   * Capture coordinator owned by the editor canvas. Only the canvas passes it:
   * popup and playlist previews are never rasterized into thumbnails.
   */
  captureCoordinator?: LayoutCaptureCoordinator;
  onPointerDown?: (event: ReactPointerEvent) => void;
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
    opacity: item.opacity,
  };
  const playlistPreviewItem = playlist?.items.find(
    (playlistItem) =>
      playlistItem.assetStatus === "ready" && isPlaylistZoneItem(playlistItem),
  );
  return (
    <div
      className={"layout-placement" + (item.locked ? " is-locked" : "")}
      style={style}
      onPointerDown={onPointerDown}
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
            style={assetPreviewStyle(
              item.playback?.fit,
              item.playback?.cornerRadius,
            )}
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
          <img
            className="layout-asset-placement"
            // A thumbnail is a small JPEG: it blurs at canvas size and turns
            // transparency black. Videos keep their poster.
            src={
              content.type === "image" && content.processingStatus === "ready"
                ? api.assetPreviewUrl(content.id)
                : content.thumbnailUrl
            }
            alt=""
            draggable={false}
            style={assetPreviewStyle(
              item.playback?.fit,
              item.playback?.cornerRadius,
            )}
          />
        ) : (
          <div className="layout-placement-placeholder">
            <ImageIcon size={22} />
            <span>{content?.name ?? item.name}</span>
          </div>
        )
      ) : item.type === "widget" ? (
        content?.widget ? (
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
        <div
          className="layout-text-primitive"
          style={{
            fontFamily: layoutFontStack(primitive.fontFamily, primitive.fontId),
            fontSize:
              String(((primitive.fontSize ?? 48) / canvas.width) * 100) + "cqw",
            fontWeight: primitive.fontWeight,
            textAlign: primitive.textAlign,
            color: primitive.color,
            backgroundColor: primitive.backgroundColor,
            lineHeight: primitive.lineHeight,
            letterSpacing: primitive.letterSpacing,
            padding:
              String(((primitive.padding ?? 0) / canvas.width) * 100) + "cqw",
            border:
              String(primitive.borderWidth ?? 0) +
              "px solid " +
              (primitive.borderColor ?? "transparent"),
            borderRadius: String(primitive.cornerRadius ?? 0) + "px",
            justifyContent:
              primitive.verticalAlign === "top"
                ? "flex-start"
                : primitive.verticalAlign === "bottom"
                  ? "flex-end"
                  : "center",
            WebkitLineClamp: primitive.maximumLines,
            overflow: "hidden",
          }}
        >
          {primitive.binding ? (
            <BoundText
              binding={primitive.binding}
              source={sources?.[primitive.binding.dataSourceId]}
              record={record}
              previewDate={previewDate}
            />
          ) : (
            primitive.text
          )}
        </div>
      ) : primitive?.kind === "circle" ? (
        <div
          className="layout-shape layout-shape--circle"
          style={{
            background: primitive.fillColor,
            border:
              String(primitive.strokeWidth ?? 0) +
              "px solid " +
              (primitive.strokeColor ?? "transparent"),
          }}
        />
      ) : primitive?.kind === "line" ? (
        <div
          className="layout-line"
          style={{
            height: String(Math.max(1, primitive.strokeWidth ?? 4)) + "px",
            background: primitive.strokeColor,
          }}
        />
      ) : primitive?.kind === "group" ? (
        <div className="layout-group-outline">
          <Group size={18} />
          <span>{item.name}</span>
        </div>
      ) : (
        <div
          className="layout-shape"
          style={{
            background: primitive?.fillColor,
            border:
              String(primitive?.strokeWidth ?? 0) +
              "px solid " +
              (primitive?.strokeColor ?? "transparent"),
            borderRadius: String(primitive?.cornerRadius ?? 0) + "px",
          }}
        />
      )}
    </div>
  );
}
