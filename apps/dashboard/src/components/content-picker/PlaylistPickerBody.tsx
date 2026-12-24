import { useInfiniteQuery } from "@tanstack/react-query";
import { Check, LayoutTemplate, ListVideo, Tags } from "lucide-react";
import { useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { hasNextPage } from "../../api/pagination";
import type { LayoutSummary, Playlist } from "../../api/types";
import { playsAlone } from "../../data/layouts";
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
import { Skeleton } from "../ui/skeleton";
import { DashboardSearch } from "../DashboardListToolbar";
import { LayoutThumbnail, PlaylistThumbnail } from "../PresentationPreview";
import {
  PackagePlaylistGroup,
  usePackagePlaylistChoices,
  type PackagePlaylistChoice,
} from "./PackagePlaylistGroup";

export type PlaylistPickerChoice =
  | { kind: "playlist"; playlist: Playlist }
  | { kind: "layout"; layout: LayoutSummary };

export type PlaylistPickerKind = PlaylistPickerChoice["kind"];

export type PickerChoice = PlaylistPickerChoice | PackagePlaylistChoice;

export function idOf(choice: PickerChoice): string {
  if (choice.kind === "playlist") return choice.playlist.id;
  if (choice.kind === "layout") return choice.layout.id;
  return choice.packagePlaylist.playlistId;
}

function nameOf(choice: PickerChoice): string {
  if (choice.kind === "playlist") return choice.playlist.name;
  if (choice.kind === "layout") return choice.layout.name;
  return choice.packagePlaylist.name;
}

/** Whether an earlier selection is still one this picker may confirm. */
function stillOffered(
  choice: PickerChoice | undefined,
  kinds: readonly PlaylistPickerKind[],
  offersPackages: boolean,
): choice is PickerChoice {
  if (!choice) return false;
  return choice.kind === "package"
    ? offersPackages
    : kinds.includes(choice.kind);
}

export type PlaylistPickerOptions = {
  /** Queries run and a new session starts each time this becomes true. */
  open: boolean;
  kinds: readonly PlaylistPickerKind[];
  selectedId: string;
  includeManaged: boolean;
  managedOnly: boolean;
  /** The caller takes a package playlist without loading the playlist. */
  takesPackagePlaylists: boolean;
};

/**
 * The browsing state of a playlist picker: search, pages, and the selection.
 * The web dialog and the native presentation share it, so both offer the
 * same choices.
 */
export function usePlaylistPickerState({
  open,
  kinds,
  selectedId,
  includeManaged,
  managedOnly,
  takesPackagePlaylists,
}: PlaylistPickerOptions) {
  const { t } = useTranslation(["content", "common"]);
  const canChoosePlaylists = !managedOnly && kinds.includes("playlist");
  const canChooseLayouts = !managedOnly && kinds.includes("layout");
  const mixedKinds = canChoosePlaylists && canChooseLayouts;
  // One full-sentence key per kind: word order and agreement differ by language.
  const byKind = (mixed: string, layouts: string, playlists: string) =>
    mixedKinds ? mixed : canChooseLayouts ? layouts : playlists;
  const copy = {
    search: byKind(
      t("picker.playlist.searchPresentations"),
      t("picker.playlist.searchLayouts"),
      t("picker.playlist.searchPlaylists"),
    ),
    loading: byKind(
      t("picker.playlist.loadingPresentations"),
      t("picker.playlist.loadingLayouts"),
      t("picker.playlist.loadingPlaylists"),
    ),
    noMatch: byKind(
      t("picker.playlist.noPresentationsMatch"),
      t("picker.playlist.noLayoutsMatch"),
      t("picker.playlist.noPlaylistsMatch"),
    ),
    none: byKind(
      t("picker.playlist.noPresentations"),
      t("picker.playlist.noLayouts"),
      t("picker.playlist.noPlaylists"),
    ),
    title: byKind(
      t("picker.playlist.choosePresentation"),
      t("picker.playlist.chooseLayout"),
      t("picker.playlist.choosePlaylist"),
    ),
    clearSearch: byKind(
      t("picker.playlist.clearSearchPresentations"),
      t("picker.playlist.clearSearchLayouts"),
      t("picker.playlist.clearSearchPlaylists"),
    ),
  };
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(selectedId);
  const [chosenChoice, setChosenChoice] = useState<PickerChoice>();
  const [wasOpen, setWasOpen] = useState(open);
  // Starting another session restores the caller's selection, not an
  // abandoned search or selection from the previous session.
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setSearch("");
      setChosen(selectedId);
      setChosenChoice(undefined);
    }
  }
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
  const offersPackages =
    managedOnly ||
    (canChoosePlaylists && (includeManaged || takesPackagePlaylists));
  const packages = usePackagePlaylistChoices(open && offersPackages, search);

  const playlistItems = canChoosePlaylists
    ? (playlists.data?.pages.flatMap((page) => page.items) ?? [])
    : [];
  // An unpublished Layout has nothing a player could show, so it is not offerable.
  const layoutItems = canChooseLayouts
    ? (layouts.data?.pages.flatMap((page) => page.items).filter(playsAlone) ??
      [])
    : [];
  const choices: PlaylistPickerChoice[] = [
    ...playlistItems.map((playlist) => ({
      kind: "playlist" as const,
      playlist,
    })),
    ...layoutItems.map((layout) => ({ kind: "layout" as const, layout })),
  ];
  // A package playlist is a playlist to the caller's selectedId, so a kind
  // mismatch matters only after an explicit selection.
  const isChosen = (choice: PickerChoice) =>
    idOf(choice) === chosen &&
    (!chosenChoice || chosenChoice.kind === choice.kind);
  const visibleSelection = [...choices, ...packages.choices].find(isChosen);
  // A deliberate selection survives searches and pagination. Show it apart
  // when it is outside the result set so confirmation is never blind.
  const selected =
    visibleSelection ??
    (stillOffered(chosenChoice, kinds, offersPackages)
      ? chosenChoice
      : undefined);
  const select = (choice: PickerChoice) => {
    setChosen(idOf(choice));
    setChosenChoice(choice);
  };
  const loading =
    (canChoosePlaylists && playlists.isLoading) ||
    (canChooseLayouts && layouts.isLoading) ||
    packages.loading;
  const failed =
    (canChoosePlaylists && playlists.isError) ||
    (canChooseLayouts && layouts.isError) ||
    packages.failed;
  const hasMore =
    (canChoosePlaylists && playlists.hasNextPage) ||
    (canChooseLayouts && layouts.hasNextPage);

  return {
    copy,
    search,
    setSearch,
    playlists,
    layouts,
    packages,
    canChoosePlaylists,
    canChooseLayouts,
    managedOnly,
    choices,
    isChosen,
    visibleSelection,
    selected,
    select,
    loading,
    failed,
    hasMore,
  };
}

export type PlaylistPickerState = ReturnType<typeof usePlaylistPickerState>;

/**
 * The search field, the choices, and the selection of a playlist picker.
 * The caller owns the frame: a dialog, or a native presentation.
 */
export function PlaylistPickerBody({
  state,
  confirming,
  searchRef,
  onConfirm,
}: {
  state: PlaylistPickerState;
  confirming: boolean;
  searchRef?: RefObject<HTMLInputElement | null>;
  /** Activating a choice directly, such as by a double click. */
  onConfirm: (choice: PickerChoice) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const {
    copy,
    search,
    playlists,
    layouts,
    packages,
    choices,
    isChosen,
    selected,
    loading,
    failed,
    hasMore,
  } = state;
  return (
    <>
      <DashboardSearch
        inputRef={searchRef}
        value={search}
        onValueChange={state.setSearch}
        label={copy.search}
        placeholder={copy.search}
        clearLabel={copy.clearSearch}
        className="max-w-none"
      />
      <div className="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto">
        {loading && (
          <div role="status" className="space-y-2" aria-label={copy.loading}>
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}
        {[
          {
            enabled: state.canChoosePlaylists,
            query: playlists,
            title: t("picker.playlist.playlistsLoadError"),
          },
          {
            enabled: state.canChooseLayouts,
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
        {!loading &&
          !failed &&
          !choices.length &&
          !packages.choices.length &&
          !hasMore && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {state.managedOnly
                ? t("picker.playlist.noManagedPresentations")
                : search
                  ? copy.noMatch
                  : copy.none}
            </p>
          )}
        {choices.length > 0 && (
          <ItemGroup role="group" className="gap-2">
            {choices.map((choice) => {
              const id = idOf(choice);
              const active = isChosen(choice);
              const tagDriven =
                choice.kind === "playlist" &&
                choice.playlist.sourceType === "tag";
              return (
                <Item
                  key={`${choice.kind}-${id}`}
                  variant={active ? "muted" : "outline"}
                  size="sm"
                  render={
                    <button
                      type="button"
                      className="w-full text-left hover:bg-muted"
                      aria-pressed={active}
                      disabled={confirming}
                    />
                  }
                  onClick={() => state.select(choice)}
                  onDoubleClick={() => {
                    if (!confirming) onConfirm(choice);
                  }}
                >
                  <ItemMedia
                    className="aspect-video w-20 self-center overflow-hidden rounded-md bg-muted group-has-data-[slot=item-description]/item:translate-y-0 group-has-data-[slot=item-description]/item:self-center"
                    data-orientation={
                      choice.kind === "layout"
                        ? choice.layout.orientation
                        : undefined
                    }
                    aria-hidden="true"
                  >
                    {choice.kind === "layout" ? (
                      <LayoutThumbnail
                        layout={choice.layout}
                        className="size-full"
                      />
                    ) : (
                      <PlaylistThumbnail
                        playlist={choice.playlist}
                        className="size-full"
                      />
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
                  {active && (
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
        <PackagePlaylistGroup
          choices={packages.choices}
          failed={packages.failed}
          retry={packages.retry}
          confirming={confirming}
          isChosen={isChosen}
          onSelect={state.select}
          onConfirm={onConfirm}
        />
      </div>
      {selected && (loading || failed || !state.visibleSelection) && (
        <Item size="sm" variant="muted" role="status">
          <ItemMedia variant="icon">
            <Check aria-hidden="true" />
          </ItemMedia>
          <ItemContent>
            <ItemDescription>{t("picker.playlist.selected")}</ItemDescription>
            <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
              {nameOf(selected)}
            </ItemTitle>
          </ItemContent>
        </Item>
      )}
    </>
  );
}
