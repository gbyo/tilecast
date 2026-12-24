import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useFormatLocale } from "../../i18n";
import { formatDateTime } from "../../lib/dateTime";
import { PlaylistThumbnail } from "../PresentationPreview";
import { ActionContextMenu } from "../studio/ActionMenu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../ui/item";
import { Skeleton } from "../ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../ui/table";
import {
  PlaylistBadges,
  PlaylistMenu,
  type PlaylistEntryProps,
} from "./PlaylistCard";
import {
  formatPlaylistUpdatedAt,
  playlistPath,
  type PlaylistLibraryItem,
} from "./playlistLibraryModel";

function PlaylistLink({
  playlist,
  className,
}: {
  playlist: PlaylistLibraryItem;
  className: string;
}) {
  return (
    <Link
      to={playlistPath(playlist)}
      title={playlist.name}
      className={`min-w-0 truncate rounded-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50 ${className}`}
    >
      {playlist.name}
    </Link>
  );
}

function PlaylistTableHeader() {
  const { t } = useTranslation("playlists");
  return (
    <TableHeader>
      <TableRow className="hover:bg-transparent">
        <TableHead>{t("library.columns.name")}</TableHead>
        <TableHead className="text-end">{t("library.columns.items")}</TableHead>
        <TableHead className="ps-6">{t("library.columns.updated")}</TableHead>
        <TableHead className="w-12">
          <span className="sr-only">{t("library.columns.actions")}</span>
        </TableHead>
      </TableRow>
    </TableHeader>
  );
}

/** Desktop list mode. */
export function PlaylistTable({ entries }: { entries: PlaylistEntryProps[] }) {
  const { t } = useTranslation("playlists");
  const locale = useFormatLocale();
  return (
    <Table>
      <PlaylistTableHeader />
      <TableBody>
        {entries.map(({ playlist, actions }) => {
          const label = t("library.actionsFor", { name: playlist.name });
          return (
            <ActionContextMenu
              key={playlist.id}
              label={label}
              title={playlist.name}
              actions={actions}
              render={<TableRow />}
            >
              {/* The name takes the free width, and max-w-0 lets it truncate. */}
              <TableCell className="w-full max-w-0">
                <div className="relative flex min-w-0 items-center gap-3">
                  <PlaylistThumbnail
                    playlist={playlist}
                    className="w-18 shrink-0 rounded-md"
                  />
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <PlaylistLink
                        playlist={playlist}
                        className="after:rounded-md hover:underline"
                      />
                      <PlaylistBadges
                        playlist={playlist}
                        className="shrink-0"
                      />
                    </div>
                    {playlist.description && (
                      <span className="truncate text-xs text-muted-foreground">
                        {playlist.description}
                      </span>
                    )}
                  </div>
                </div>
              </TableCell>
              <TableCell className="text-end text-muted-foreground tabular-nums">
                {playlist.itemCount}
              </TableCell>
              <TableCell className="ps-6 text-muted-foreground tabular-nums">
                {formatDateTime(playlist.updatedAt, locale)}
              </TableCell>
              <TableCell className="h-14 text-end">
                <PlaylistMenu label={label} actions={actions} />
              </TableCell>
            </ActionContextMenu>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** Narrow list mode: the same facts with no table to scroll sideways. */
export function PlaylistItems({ entries }: { entries: PlaylistEntryProps[] }) {
  const { t } = useTranslation("playlists");
  const locale = useFormatLocale();
  return (
    <ItemGroup
      render={<ul />}
      className="has-data-[size=sm]:gap-2"
      data-density-surface="collection"
    >
      {entries.map(({ playlist, actions }) => {
        const label = t("library.actionsFor", { name: playlist.name });
        return (
          <li key={playlist.id}>
            <ActionContextMenu
              label={label}
              title={playlist.name}
              actions={actions}
              className="contents"
            >
              <Item
                size="sm"
                variant="outline"
                className="relative flex-nowrap gap-3"
              >
                <ItemMedia className="group-has-data-[slot=item-description]/item:translate-y-0 group-has-data-[slot=item-description]/item:self-center">
                  <PlaylistThumbnail
                    playlist={playlist}
                    className="w-20 rounded-md"
                  />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="max-w-full flex-nowrap">
                    <PlaylistLink
                      playlist={playlist}
                      className="after:rounded-lg"
                    />
                  </ItemTitle>
                  <ItemDescription className="line-clamp-1 text-xs tabular-nums">
                    {t("count.items", { count: playlist.itemCount })}
                    {" · "}
                    {formatPlaylistUpdatedAt(
                      playlist.updatedAt,
                      t,
                      Date.now(),
                      locale,
                    )}
                  </ItemDescription>
                  <PlaylistBadges
                    playlist={playlist}
                    className="mt-0.5 flex-wrap"
                  />
                </ItemContent>
                <ItemActions className="relative z-10">
                  <PlaylistMenu label={label} actions={actions} />
                </ItemActions>
              </Item>
            </ActionContextMenu>
          </li>
        );
      })}
    </ItemGroup>
  );
}

export function PlaylistTableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    // The real header stays so the table does not shift when rows arrive.
    <Table>
      <PlaylistTableHeader />
      <TableBody aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <TableRow key={index} className="hover:bg-transparent">
            <TableCell className="w-full">
              <div className="flex items-center gap-3">
                <Skeleton className="aspect-video w-18 rounded-md" />
                <div className="grid gap-1.5">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-56" />
                </div>
              </div>
            </TableCell>
            <TableCell>
              <Skeleton className="ms-auto h-4 w-6" />
            </TableCell>
            <TableCell className="ps-6">
              <Skeleton className="h-4 w-36" />
            </TableCell>
            <TableCell className="h-14">
              <Skeleton className="size-7" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function PlaylistItemsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <Item key={index} size="sm" variant="outline" className="gap-3">
          <Skeleton className="aspect-video w-20 rounded-md" />
          <ItemContent>
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-3 w-2/5" />
          </ItemContent>
          <Skeleton className="size-7" />
        </Item>
      ))}
    </div>
  );
}
