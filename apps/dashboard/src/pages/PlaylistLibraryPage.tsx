import {
  presentationPath,
  useOpenNativeWorkflow,
} from "@/native-presentation/openNativePresentation";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ListVideo, Plus, SearchX } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";
import { playlistKeys, playlistQueries } from "../data/playlists";
import { api } from "../api/client";
import { apiErrorMessage } from "../i18n";
import { useConfirm } from "../components/ConfirmDialog";
import { useLinkedFromNotice } from "../content/useLinkedFromNotice";
import { toast } from "../components/ui/toast";
import type { StudioActionGroup } from "../components/studio/ActionMenu";
import { useAuth } from "../auth/AuthProvider";
import { useFormatLocale } from "../i18n";
import {
  PlaylistCollection,
  PlaylistCollectionSkeleton,
} from "../components/playlist-library/PlaylistCollection";
import { PlaylistsToolbar } from "../components/playlist-library/PlaylistsToolbar";
import {
  filterAndSortPlaylists,
  playlistNameCollator,
  playlistViewStorageKey,
  storedPlaylistView,
  type PlaylistLibraryFilter,
  type PlaylistLibraryItem,
  type PlaylistLibrarySort,
  type PlaylistLibraryView,
} from "../components/playlist-library/playlistLibraryModel";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { ItemGroup } from "../components/ui/item";
import { Skeleton } from "../components/ui/skeleton";
import { Spinner } from "../components/ui/spinner";
import { PlaylistCreateDialog } from "../components/playlist-editor/PlaylistCreateDialog";
import { hasCapability } from "../auth/capabilities";
import {
  ManagedPresentation,
  ManagedPresentationError,
} from "../components/ManagedPresentation";

export function PlaylistLibraryPage() {
  const { t } = useTranslation(["playlists", "common", "schedules"]);
  const formatLocale = useFormatLocale();
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const canManage = hasCapability(auth.status, "playlist.edit");
  const canSchedule =
    hasCapability(auth.status, "schedule.read") &&
    hasCapability(auth.status, "schedule.edit");
  const navigate = useNavigate();
  const client = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const withLinkedFrom = useLinkedFromNotice();
  const { t: tScreens } = useTranslation("screens");
  const { t: tContent } = useTranslation("content");
  const duplicate = useMutation({
    mutationFn: (id: string) => api.duplicatePlaylist(id, csrf),
    onSuccess: (created) => {
      toast.add({ title: t("editor.toasts.duplicated"), type: "success" });
      void client.invalidateQueries({ queryKey: playlistKeys.all });
      void navigate(`/playlists/${created.id}`);
    },
    onError: (error) =>
      toast.add({ title: apiErrorMessage(error), type: "error" }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deletePlaylist(id, csrf),
    onSuccess: () => {
      toast.add({ title: t("editor.toasts.deleted"), type: "success" });
      void client.invalidateQueries({ queryKey: playlistKeys.all });
    },
    onError: (error) =>
      toast.add({ title: apiErrorMessage(error), type: "error" }),
  });
  const requestDelete = async (playlist: PlaylistLibraryItem) => {
    // The list has no usage. Without it, the confirmation is still correct.
    const detail = await client
      .fetchQuery(playlistQueries.detail(playlist.id))
      .catch(() => undefined);
    if (
      await confirm({
        title: t("editor.deleteTitle", { name: playlist.name }),
        body: withLinkedFrom(
          t("editor.deleteDescription"),
          detail?.usage?.linkedFrom,
        ),
        action: t("editor.deleteConfirm"),
        destructive: true,
      })
    )
      remove.mutate(playlist.id);
  };
  const actionsFor = (playlist: PlaylistLibraryItem): StudioActionGroup[] => [
    {
      actions: [
        {
          id: "open",
          label: canManage
            ? t("library.actions.edit")
            : t("library.actions.open"),
          icon: canManage ? "edit" : "open",
          onSelect: () => void navigate(`/playlists/${playlist.id}`),
        },
        ...(hasCapability(auth.status, "screen.manage")
          ? [
              {
                id: "assign-content",
                label: tScreens("grid.assignContent"),
                icon: "screens",
                onSelect: () =>
                  void navigate(
                    `/screens/bulk?playlist=${encodeURIComponent(playlist.id)}`,
                  ),
              },
            ]
          : []),
        ...(canManage
          ? [
              {
                id: "duplicate",
                label: t("library.actions.duplicate"),
                icon: "duplicate",
                disabled: duplicate.isPending,
                onSelect: () => duplicate.mutate(playlist.id),
              },
            ]
          : []),
      ],
    },
    {
      actions: canSchedule
        ? [
            {
              id: "schedule",
              label: t("schedules:page.create"),
              icon: "schedules",
              onSelect: () =>
                void navigate(
                  `/schedules/new?playlist=${encodeURIComponent(playlist.id)}`,
                ),
            },
          ]
        : [],
    },
    {
      actions: canManage
        ? [
            {
              id: "delete",
              label: t("common:actions.delete"),
              icon: "delete",
              role: "destructive",
              disabled: remove.isPending,
              onSelect: () => void requestDelete(playlist),
            },
          ]
        : [],
    },
  ];
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<PlaylistLibraryFilter>("all");
  const [sort, setSort] = useState<PlaylistLibrarySort>("updated");
  const [view, setView] = useState<PlaylistLibraryView>(storedPlaylistView);
  const [creating, setCreating] = useState(false);
  const openNativeWorkflow = useOpenNativeWorkflow();
  const openCreate = () => {
    openNativeWorkflow(
      {
        path: presentationPath("playlist-create"),
        title: t("create.title"),
        size: "compact",
      },
      () => setCreating(true),
    );
  };
  const query = useInfiniteQuery(playlistQueries.pages(search));
  const managed = useQuery(playlistQueries.packages());
  const showManaged = filter === "all" || filter === "standard";
  const managedPresentations = showManaged
    ? (managed.data ?? [])
        .filter((item) =>
          [item.name, item.packageName]
            .join(" ")
            .toLocaleLowerCase()
            .includes(search.trim().toLocaleLowerCase()),
        )
        .sort((left, right) =>
          playlistNameCollator(formatLocale).compare(left.name, right.name),
        )
    : [];

  useEffect(() => {
    if (searchParams.get("create") === "1") setCreating(true);
  }, [searchParams]);

  useEffect(() => {
    try {
      window.localStorage.setItem(playlistViewStorageKey, view);
    } catch {
      // Storage is a convenience only; the page remains usable without it.
    }
  }, [view]);

  const allPlaylists = useMemo(
    () =>
      (query.data?.pages.flatMap((page) => page.items) ??
        []) as PlaylistLibraryItem[],
    [query.data?.pages],
  );
  const totalPlaylists = query.data?.pages[0]?.total ?? 0;
  const visiblePlaylists = useMemo(
    () =>
      filterAndSortPlaylists(allPlaylists, search, filter, sort, formatLocale),
    [allPlaylists, filter, formatLocale, search, sort],
  );
  const closeCreate = () => {
    setCreating(false);
    if (searchParams.has("create")) {
      const next = new URLSearchParams(searchParams);
      next.delete("create");
      setSearchParams(next, { replace: true });
    }
  };
  const filtered = search.trim() !== "" || filter !== "all";
  const clearLibraryFilters = () => {
    setSearch("");
    setFilter("all");
  };

  return (
    <section className="w-full min-w-0 space-y-4">
      {dialog}
      <h1 className="sr-only">{t("library.title")}</h1>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {query.data ? (
          <p
            className="text-sm text-muted-foreground tabular-nums"
            aria-live="polite"
          >
            {visiblePlaylists.length === totalPlaylists
              ? t("count.playlists", { count: totalPlaylists })
              : t("library.showing", {
                  shown: visiblePlaylists.length,
                  total: totalPlaylists,
                })}
          </p>
        ) : query.isLoading ? (
          <Skeleton className="h-5 w-24" />
        ) : null}
        {canManage && (
          <Button type="button" className="ms-auto" onClick={openCreate}>
            <Plus aria-hidden="true" />
            {t("library.create")}
          </Button>
        )}
      </div>
      <PlaylistsToolbar
        search={search}
        onSearchChange={setSearch}
        filter={filter}
        onFilterChange={setFilter}
        sort={sort}
        onSortChange={setSort}
        view={view}
        onViewChange={setView}
      />

      {showManaged && (managed.isError || managedPresentations.length > 0) && (
        <section className="grid gap-3">
          <div className="grid gap-1">
            <h2 className="text-lg font-semibold">
              {tContent("picker.playlist.managedTitle")}
            </h2>
            <p className="text-sm text-muted-foreground">
              {tContent("picker.playlist.managedDescription")}
            </p>
          </div>
          {managed.isError && (
            <ManagedPresentationError retry={() => void managed.refetch()} />
          )}
          <ItemGroup>
            {managedPresentations.map((item) => (
              <ManagedPresentation key={item.playlistId} presentation={item} />
            ))}
          </ItemGroup>
        </section>
      )}
      {query.isError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{t("library.loadError")}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("common:actions.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {query.isLoading ||
      (showManaged && managed.isLoading && allPlaylists.length === 0) ? (
        <PlaylistCollectionSkeleton view={view} />
      ) : query.isError && !query.data ? null : visiblePlaylists.length === 0 &&
        managedPresentations.length > 0 ? null : allPlaylists.length === 0 &&
        !filtered ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListVideo aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("library.emptyTitle")}</EmptyTitle>
            <EmptyDescription>
              {canManage
                ? t("library.emptyDescriptionManage")
                : t("library.emptyDescriptionReadonly")}
            </EmptyDescription>
          </EmptyHeader>
          {canManage && (
            <EmptyContent>
              <Button type="button" onClick={openCreate}>
                {t("library.create")}
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : visiblePlaylists.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchX aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("library.noMatchTitle")}</EmptyTitle>
            <EmptyDescription>
              {t("library.noMatchDescription")}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              type="button"
              variant="outline"
              onClick={clearLibraryFilters}
            >
              {t("library.clearFilters")}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <PlaylistCollection
          view={view}
          entries={visiblePlaylists.map((playlist) => ({
            playlist,
            actions: actionsFor(playlist),
          }))}
        />
      )}

      {query.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage && <Spinner aria-hidden="true" />}
            {t("common:actions.loadMore")}
          </Button>
        </div>
      )}

      <PlaylistCreateDialog
        open={creating}
        csrf={csrf}
        onClose={closeCreate}
        onCreated={(id) => void navigate(`/playlists/${id}`)}
      />
    </section>
  );
}
