import {
  Film,
  Image as ImageIcon,
  LayoutTemplate,
  PanelsTopLeft,
  ListVideo,
  Tags,
} from "lucide-react";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  LayoutSummary,
  Playlist,
  PlaylistPreviewItem,
} from "../api/types";
import "./PresentationPreview.css";

type PreviewedPlaylist = Pick<
  Playlist,
  "itemCount" | "sourceType" | "previewItems"
>;

// The first item is the cover; the rest of the strip holds this many tiles.
const stripLength = 4;

/**
 * A playlist's opening items in playback order: the first as the cover, the
 * next ones in a strip below it. Every tile is 16:9 and shows its item whole,
 * so items of different shapes never crop each other and every playlist gets
 * the same outline whatever it holds.
 */
export function PlaylistFilmstrip({
  playlist,
}: {
  playlist: PreviewedPlaylist;
}) {
  const [cover, ...rest] = playlist.previewItems ?? [];
  const next = rest.slice(0, stripLength - 1);
  const hidden = playlist.itemCount - next.length - 1;
  return (
    <div className="grid gap-0.5" aria-hidden={cover ? true : undefined}>
      {cover ? (
        <PreviewTile item={cover} named />
      ) : (
        <PreviewPlaceholder playlist={playlist} named />
      )}
      <div className="grid grid-cols-4 gap-0.5" aria-hidden="true">
        {Array.from({ length: stripLength }, (_, index) => {
          const item = next[index];
          if (item) return <PreviewTile key={item.id} item={item} />;
          const last = index === stripLength - 1;
          return (
            <div
              key={index}
              className="grid aspect-video place-items-center bg-muted text-xs text-muted-foreground tabular-nums"
            >
              {cover && last && hidden > 0 ? `+${hidden}` : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The cover alone, for rows too small to show a strip. */
export function PlaylistThumbnail({
  playlist,
  className,
}: {
  playlist: PreviewedPlaylist;
  className?: string;
}) {
  const cover = playlist.previewItems?.[0];
  return cover ? (
    <PreviewTile item={cover} className={className} />
  ) : (
    <PreviewPlaceholder playlist={playlist} className={className} />
  );
}

/** A Layout at the same small size as {@link PlaylistThumbnail}. */
export function LayoutThumbnail({
  layout,
  className,
}: {
  layout: Pick<LayoutSummary, "id" | "name" | "previewImageUrl">;
  className?: string;
}) {
  return (
    <PreviewTile
      item={{
        id: layout.id,
        name: layout.name,
        type: "layout",
        thumbnailUrl: layout.previewImageUrl,
      }}
      className={className}
    />
  );
}

const tileClassName =
  "grid aspect-video min-w-0 place-items-center overflow-hidden bg-muted text-muted-foreground";

function PreviewPlaceholder({
  playlist,
  named = false,
  className,
}: {
  playlist: PreviewedPlaylist;
  named?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("screens");
  const Icon = playlist.sourceType === "tag" ? Tags : ListVideo;
  return (
    <div className={cn(tileClassName, className)}>
      <div className="grid justify-items-center gap-2 text-sm">
        <Icon className={named ? "size-7" : "size-5"} aria-hidden="true" />
        {named && (
          <span>
            {playlist.itemCount === 0
              ? t("preview.noContent")
              : t("preview.unavailable")}
          </span>
        )}
      </div>
    </div>
  );
}

function PreviewTile({
  item,
  named = false,
  className,
}: {
  item: PlaylistPreviewItem;
  /** Writes the item's name under the icon when it has no picture. */
  named?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [item.thumbnailUrl]);
  const Icon =
    item.type === "video"
      ? Film
      : item.type === "widget"
        ? PanelsTopLeft
        : item.type === "layout"
          ? LayoutTemplate
          : ImageIcon;
  return (
    <div
      className={cn(tileClassName, className)}
      title={item.name}
      aria-hidden="true"
    >
      {item.thumbnailUrl && !failed ? (
        <img
          src={item.thumbnailUrl}
          alt=""
          loading="lazy"
          className="size-full min-h-0 object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="grid max-w-full min-w-0 justify-items-center gap-2 px-3 text-sm">
          <Icon className={named ? "size-7" : "size-5"} />
          {named && <span className="max-w-full truncate">{item.name}</span>}
        </div>
      )}
    </div>
  );
}

export function LayoutPreview({
  layout,
}: {
  layout: Pick<LayoutSummary, "previewImageUrl" | "orientation">;
}) {
  const { t } = useTranslation("screens");
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [layout.previewImageUrl]);
  return (
    <span
      className="layout-library-preview"
      data-orientation={layout.orientation}
    >
      {!layout.previewImageUrl || failed ? (
        <span className="layout-library-preview-fallback" aria-hidden="true">
          <LayoutTemplate size={30} />
          <strong>{t("preview.unavailable")}</strong>
          <small>{t("preview.openLayoutHint")}</small>
        </span>
      ) : (
        <img
          className="layout-library-thumbnail"
          src={layout.previewImageUrl}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}
