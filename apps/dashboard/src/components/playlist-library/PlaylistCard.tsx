import { EllipsisVertical, Tags } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useFormatLocale } from "../../i18n";
import { PlaylistFilmstrip } from "../PresentationPreview";
import {
  ActionContextMenu,
  ActionMenuButton,
  type StudioActionGroup,
} from "../studio/ActionMenu";
import { Badge } from "../ui/badge";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../ui/card";
import { Skeleton } from "../ui/skeleton";
import {
  formatPlaylistUpdatedAt,
  playlistPath,
  showsUnpublished,
  type PlaylistLibraryItem,
} from "./playlistLibraryModel";

export type PlaylistEntryProps = {
  playlist: PlaylistLibraryItem;
  actions: StudioActionGroup[];
};

/**
 * One playlist. The title link covers the whole card, so the preview opens the
 * playlist too; the menu sits above it as a sibling and nothing interactive
 * nests.
 */
export function PlaylistCard({ playlist, actions }: PlaylistEntryProps) {
  const { t } = useTranslation("playlists");
  const locale = useFormatLocale();
  const titleId = useId();
  const label = t("library.actionsFor", { name: playlist.name });
  return (
    <ActionContextMenu
      label={label}
      title={playlist.name}
      actions={actions}
      render={
        <Card
          role="article"
          aria-labelledby={titleId}
          size="sm"
          className="relative min-w-0 gap-0 py-0 transition-shadow hover:ring-foreground/25 has-[[data-playlist-open]:focus-visible]:ring-[3px] has-[[data-playlist-open]:focus-visible]:ring-ring/50"
        />
      }
    >
      <PlaylistFilmstrip playlist={playlist} />
      {/* A container would hold the title link's overlay inside the header. */}
      <CardHeader className="[container-type:normal]! flex-1 content-start rounded-none border-t py-3">
        <CardTitle id={titleId} className="min-w-0 truncate">
          <Link
            to={playlistPath(playlist)}
            data-playlist-open=""
            title={playlist.name}
            className="outline-none after:absolute after:inset-0"
          >
            {playlist.name}
          </Link>
        </CardTitle>
        <CardDescription className="min-w-0 truncate text-xs tabular-nums">
          {t("count.items", { count: playlist.itemCount })}
          {" · "}
          {formatPlaylistUpdatedAt(playlist.updatedAt, t, Date.now(), locale)}
        </CardDescription>
        <CardAction className="relative z-10">
          <PlaylistMenu label={label} actions={actions} />
        </CardAction>
        {playlist.description && (
          <CardDescription
            title={playlist.description}
            className="col-span-full line-clamp-2 min-w-0 wrap-anywhere"
          >
            {playlist.description}
          </CardDescription>
        )}
        <PlaylistBadges
          playlist={playlist}
          className="col-span-full mt-1 flex-wrap"
        />
      </CardHeader>
    </ActionContextMenu>
  );
}

export function PlaylistMenu({
  label,
  actions,
}: {
  label: string;
  actions: StudioActionGroup[];
}) {
  return (
    <ActionMenuButton
      label={label}
      actions={actions}
      variant="ghost"
      size="icon-sm"
      triggerIcon={<EllipsisVertical aria-hidden="true" />}
    />
  );
}

/** Badges only what sets a playlist apart; a standard published one has none. */
export function PlaylistBadges({
  playlist,
  className = "",
}: {
  playlist: PlaylistLibraryItem;
  className?: string;
}) {
  const { t } = useTranslation("playlists");
  const tagDriven = playlist.sourceType === "tag";
  const unpublished = showsUnpublished(playlist);
  if (!tagDriven && !unpublished) return null;
  return (
    <div className={`flex min-w-0 items-center gap-1 ${className}`.trim()}>
      {tagDriven && (
        <Badge variant="outline">
          <Tags aria-hidden="true" />
          {t("library.status.tag")}
        </Badge>
      )}
      {unpublished && (
        <Badge variant="secondary">{t("header.unpublished")}</Badge>
      )}
    </div>
  );
}

export function PlaylistCardSkeleton() {
  return (
    <Card size="sm" className="gap-0 py-0">
      <Skeleton className="aspect-video rounded-none" />
      <div className="mt-0.5 grid grid-cols-4 gap-0.5">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="aspect-video rounded-none" />
        ))}
      </div>
      <CardHeader className="rounded-none border-t py-3">
        <Skeleton className="h-5 w-3/5" />
        <Skeleton className="h-3.5 w-2/5" />
        <Skeleton className="h-5 w-4/5" />
      </CardHeader>
    </Card>
  );
}
