import { useInfiniteQuery } from "@tanstack/react-query";
import { Check, LayoutTemplate, ListVideo, Tags } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { hasNextPage } from "../../api/pagination";
import type { LayoutSummary, Playlist } from "../../api/types";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../ui/item";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { DashboardSearch } from "../DashboardListToolbar";
import { LayoutPreview, PlaylistPreview } from "../PresentationPreview";

export type PlaylistPickerChoice =
  | { kind: "playlist"; playlist: Playlist }
  | { kind: "layout"; layout: LayoutSummary };

export type PlaylistPickerKind = PlaylistPickerChoice["kind"];

export type PlaylistPickerProps = {
  open: boolean;
  title?: string;
  description?: string;
  confirmLabel?: string;
  confirming?: boolean;
  confirmError?: string;
  /**
   * Also offer published Layouts. Schedules can target either, while a playlist zone
   * inside a Layout can only hold a playlist.
   */
  includeLayouts?: boolean;
  /** Narrow the picker to one kind when a caller has separate content tabs. */
  allowedKinds?: readonly PlaylistPickerKind[];
  /** Highlighted on open, so reopening the picker shows the current choice. */
  selectedId?: string;
  onConfirm: (choice: PlaylistPickerChoice) => void;
  onClose: () => void;
  onCloseComplete?: () => void;
};

/**
 * Browses the whole playlist library rather than a fixed shelf: search runs server-side
 * so entries past the first page are still reachable.
 */
export function PlaylistPicker({
  open,
  title,
  description,
  confirmLabel,
  confirming = false,
  confirmError,
  includeLayouts = false,
  allowedKinds,
  selectedId = "",
  onConfirm,
  onClose,
  onCloseComplete,
}: PlaylistPickerProps) {
  const { t } = useTranslation(["content", "common"]);
  const kinds: readonly PlaylistPickerKind[] =
    allowedKinds ?? (includeLayouts ? ["playlist", "layout"] : ["playlist"]);
  const canChoosePlaylists = kinds.includes("playlist");
  const canChooseLayouts = kinds.includes("layout");
  const mixedKinds = canChoosePlaylists && canChooseLayouts;
  // One full-sentence key per kind: word order and agreement differ by language.
  const searchCopy = mixedKinds
    ? t("picker.playlist.searchPresentations")
    : canChooseLayouts
      ? t("picker.playlist.searchLayouts")
      : t("picker.playlist.searchPlaylists");
  const loadingCopy = mixedKinds
    ? t("picker.playlist.loadingPresentations")
    : canChooseLayouts
      ? t("picker.playlist.loadingLayouts")
      : t("picker.playlist.loadingPlaylists");
  const noMatchCopy = mixedKinds
    ? t("picker.playlist.noPresentationsMatch")
    : canChooseLayouts
      ? t("picker.playlist.noLayoutsMatch")
      : t("picker.playlist.noPlaylistsMatch");
  const noneCopy = mixedKinds
    ? t("picker.playlist.noPresentations")
    : canChooseLayouts
      ? t("picker.playlist.noLayouts")
      : t("picker.playlist.noPlaylists");
  const defaultTitle = mixedKinds
    ? t("picker.playlist.choosePresentation")
    : canChooseLayouts
      ? t("picker.playlist.chooseLayout")
      : t("picker.playlist.choosePlaylist");
  const resolvedConfirmLabel = confirmLabel ?? t("picker.playlist.addPlaylist");
  const clearSearchCopy = mixedKinds
    ? t("picker.playlist.clearSearchPresentations")
    : canChooseLayouts
      ? t("picker.playlist.clearSearchLayouts")
      : t("picker.playlist.clearSearchPlaylists");
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(selectedId);
  // Focus opens on the search field through the dialog, not `autoFocus`, so
  // closing returns focus to whatever opened the picker.
  const searchRef = useRef<HTMLInputElement>(null);
  const playlists = useInfiniteQuery({
    queryKey: ["playlist-picker", "playlists", search],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.playlistPage(search, pageParam),
    getNextPageParam: (page) => (hasNextPage(page) ? page.page + 1 : undefined),
    enabled: open && canChoosePlaylists,
  });
  const layouts = useInfiniteQuery({
    queryKey: ["playlist-picker", "layouts", search],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.layoutPage(search, pageParam),
    getNextPageParam: (page) => (hasNextPage(page) ? page.page + 1 : undefined),
    enabled: open && canChooseLayouts,
  });

  const playlistItems = canChoosePlaylists
    ? (playlists.data?.pages.flatMap((page) => page.items) ?? [])
    : [];
  // An unpublished Layout has nothing a player could show, so it is not offerable.
  const layoutItems = canChooseLayouts
    ? (layouts.data?.pages
        .flatMap((page) => page.items)
        .filter((layout) => layout.publishedRevision) ?? [])
    : [];
  const choices: PlaylistPickerChoice[] = [
    ...playlistItems.map((playlist) => ({
      kind: "playlist" as const,
      playlist,
    })),
    ...layoutItems.map((layout) => ({ kind: "layout" as const, layout })),
  ];
  const idOf = (choice: PlaylistPickerChoice) =>
    choice.kind === "playlist" ? choice.playlist.id : choice.layout.id;
  const selected = choices.find((choice) => idOf(choice) === chosen);

  const loading =
    (canChoosePlaylists && playlists.isLoading) ||
    (canChooseLayouts && layouts.isLoading);
  const failed =
    (canChoosePlaylists && playlists.isError) ||
    (canChooseLayouts && layouts.isError);

  const hasMore =
    (canChoosePlaylists && playlists.hasNextPage) ||
    (canChooseLayouts && layouts.hasNextPage);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onCloseComplete?.();
      }}
    >
      <DialogContent
        initialFocus={searchRef}
        showCloseButton={!confirming}
        className="flex max-h-[min(90dvh,45rem)] max-w-xl flex-col gap-3 overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle>{title ?? defaultTitle}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <DashboardSearch
          inputRef={searchRef}
          value={search}
          onValueChange={setSearch}
          label={searchCopy}
          placeholder={searchCopy}
          clearLabel={clearSearchCopy}
        />
        <div className="grid min-h-0 max-h-[60vh] gap-2 overflow-y-auto">
          {loading && (
            <div className="space-y-2" aria-label={loadingCopy}>
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          )}
          {[
            {
              enabled: canChoosePlaylists,
              query: playlists,
              title: t("picker.playlist.playlistsLoadError"),
            },
            {
              enabled: canChooseLayouts,
              query: layouts,
              title: t("picker.playlist.layoutsLoadError"),
            },
          ]
            .filter(({ enabled, query }) => enabled && query.isError)
            .map(({ query, title }) => (
              <Alert key={title} variant="destructive">
                <AlertTitle>{title}</AlertTitle>
                <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                  <span>{t("picker.playlist.retryRequest")}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void query.refetch()}
                  >
                    {t("picker.errors.tryAgain")}
                  </Button>
                </AlertDescription>
              </Alert>
            ))}
          {!loading && !failed && !choices.length && !hasMore && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {search ? noMatchCopy : noneCopy}
            </p>
          )}
          {choices.length > 0 && (
            <ItemGroup role="group" className="gap-2">
              {choices.map((choice) => {
                const id = idOf(choice);
                const tagDriven =
                  choice.kind === "playlist" &&
                  choice.playlist.sourceType === "tag";
                return (
                  <Item
                    key={`${choice.kind}-${id}`}
                    variant={id === chosen ? "muted" : "outline"}
                    size="sm"
                    render={
                      <button
                        type="button"
                        className="w-full text-left hover:bg-muted"
                        aria-pressed={id === chosen}
                        disabled={confirming}
                      />
                    }
                    onClick={() => setChosen(id)}
                    onDoubleClick={() => {
                      if (!confirming) onConfirm(choice);
                    }}
                  >
                    <ItemMedia
                      variant="image"
                      className="h-12 w-20 rounded-lg bg-muted"
                      data-orientation={
                        choice.kind === "layout"
                          ? choice.layout.orientation
                          : undefined
                      }
                      aria-hidden="true"
                    >
                      {choice.kind === "layout" ? (
                        <LayoutPreview layout={choice.layout} />
                      ) : (
                        <PlaylistPreview playlist={choice.playlist} />
                      )}
                    </ItemMedia>
                    <ItemMedia
                      variant="icon"
                      className="text-muted-foreground"
                      aria-hidden="true"
                    >
                      {choice.kind === "layout" ? (
                        <LayoutTemplate size={17} />
                      ) : tagDriven ? (
                        <Tags size={17} />
                      ) : (
                        <ListVideo size={17} />
                      )}
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>
                        {choice.kind === "playlist"
                          ? choice.playlist.name
                          : choice.layout.name}
                      </ItemTitle>
                      <ItemDescription className="truncate">
                        {choice.kind === "layout"
                          ? t("picker.playlist.layoutRevision", {
                              revision: choice.layout.publishedRevision,
                            })
                          : t(
                              tagDriven
                                ? "picker.playlist.tagDrivenItemCount"
                                : "picker.playlist.itemCount",
                              { count: choice.playlist.itemCount },
                            )}
                      </ItemDescription>
                    </ItemContent>
                    {id === chosen && (
                      <ItemActions>
                        <Check
                          size={17}
                          aria-label={t("picker.playlist.selected")}
                        />
                      </ItemActions>
                    )}
                  </Item>
                );
              })}
            </ItemGroup>
          )}
          {hasMore && (
            <Button
              type="button"
              variant="outline"
              disabled={
                playlists.isFetchingNextPage || layouts.isFetchingNextPage
              }
              onClick={() => {
                if (playlists.hasNextPage) void playlists.fetchNextPage();
                if (layouts.hasNextPage) void layouts.fetchNextPage();
              }}
            >
              {playlists.isFetchingNextPage || layouts.isFetchingNextPage
                ? t("common:status.loading")
                : t("common:actions.loadMore")}
            </Button>
          )}
        </div>
        {confirmError && (
          <Alert variant="destructive">
            <AlertDescription>{confirmError}</AlertDescription>
          </Alert>
        )}
        <DialogFooter className="border-t border-border pt-3">
          <Button variant="outline" disabled={confirming} onClick={onClose}>
            {t("common:actions.cancel")}
          </Button>
          <Button
            variant="default"
            disabled={!selected || confirming}
            aria-busy={confirming || undefined}
            onClick={() => selected && onConfirm(selected)}
          >
            {confirming ? t("common:status.loading") : resolvedConfirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
