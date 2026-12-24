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
import {
  ChevronRight,
  LayoutGrid,
  List,
  ListVideo,
  Plus,
  Tags,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router";
import { playlistKeys, playlistQueries } from "../data/playlists";
import { api } from "../api/client";
import { apiErrorMessage } from "../i18n";
import { useConfirm } from "../components/ConfirmDialog";
import { useLinkedFromNotice } from "../content/useLinkedFromNotice";
import { toast } from "../components/ui/toast";
import {
  ActionContextMenu,
  ActionMenuButton,
  type StudioActionGroup,
} from "../components/studio/ActionMenu";
import type { Playlist, PlaylistPreviewItem } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { useFormatLocale } from "../i18n";
import type { PlaylistsT } from "../components/playlist-editor/playlistEditorModel";
import { FilterBar, type FilterDefinition } from "../components/FilterBar";
import { PageHeader } from "../components/PageHeader";
import { PlaylistPreview } from "../components/PresentationPreview";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Skeleton } from "../components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group";
import { PlaylistCreateDialog } from "../components/playlist-editor/PlaylistCreateDialog";
import { hasCapability } from "../auth/capabilities";
import {
  ManagedPresentation,
  ManagedPresentationError,
} from "../components/ManagedPresentation";

export type { PlaylistPreviewItem } from "../api/types";

export type PlaylistLibraryItem = Pick<
  Playlist,
  | "id"
  | "name"
  | "description"
  | "revision"
  | "createdAt"
  | "updatedAt"
  | "itemCount"
  | "sourceType"
> & {
  previewItems?: PlaylistPreviewItem[];
};

export type PlaylistLibraryFilter = "all" | "standard" | "tag" | "empty";
export type PlaylistLibrarySort = "updated" | "name" | "items" | "created";

const playlistFilterOptions: {
  value: PlaylistLibraryFilter;
  labelKey:
    | "library.filters.all"
    | "library.filters.standard"
    | "library.filters.tag"
    | "library.filters.empty";
}[] = [
  { value: "all", labelKey: "library.filters.all" },
  { value: "standard", labelKey: "library.filters.standard" },
  { value: "tag", labelKey: "library.filters.tag" },
  { value: "empty", labelKey: "library.filters.empty" },
];

const playlistSortOptions: {
  value: PlaylistLibrarySort;
  labelKey:
    | "library.sorts.updated"
    | "library.sorts.name"
    | "library.sorts.items"
    | "library.sorts.created";
}[] = [
  { value: "updated", labelKey: "library.sorts.updated" },
  { value: "name", labelKey: "library.sorts.name" },
  { value: "items", labelKey: "library.sorts.items" },
  { value: "created", labelKey: "library.sorts.created" },
];

const playlistViewStorageKey = "tilecast.playlist-library.view";

function playlistNameCollator(locale: string) {
  return new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
}

function storedPlaylistView(): "grid" | "list" {
  if (typeof window === "undefined") return "grid";
  try {
    return window.localStorage.getItem(playlistViewStorageKey) === "list"
      ? "list"
      : "grid";
  } catch {
    return "grid";
  }
}

export function filterAndSortPlaylists(
  playlists: PlaylistLibraryItem[],
  search: string,
  filter: PlaylistLibraryFilter,
  sort: PlaylistLibrarySort,
  locale = "en",
): PlaylistLibraryItem[] {
  const collator = playlistNameCollator(locale);
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filtered = playlists.filter((playlist) => {
    if (filter === "standard" && playlist.sourceType === "tag") return false;
    if (filter === "tag" && playlist.sourceType !== "tag") return false;
    if (filter === "empty" && playlist.itemCount !== 0) return false;
    if (!normalizedSearch) return true;
    const searchable = [
      playlist.name,
      playlist.description,
      ...(playlist.previewItems ?? []).map((item) => item.name),
    ]
      .join(" ")
      .toLocaleLowerCase();
    return searchable.includes(normalizedSearch);
  });

  return [...filtered].sort((left, right) => {
    if (sort === "name") return collator.compare(left.name, right.name);
    if (sort === "items") {
      return (
        right.itemCount - left.itemCount ||
        collator.compare(left.name, right.name)
      );
    }
    if (sort === "created") {
      return (
        Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
        collator.compare(left.name, right.name)
      );
    }
    return (
      Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
      collator.compare(left.name, right.name)
    );
  });
}

export function formatPlaylistUpdatedAt(
  value: string,
  t: PlaylistsT,
  now = Date.now(),
  locale = "en",
): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return t("library.updated.unavailable");
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < 60_000) return t("library.updated.justNow");
  if (elapsed < 3_600_000) {
    const minutes = Math.max(1, Math.floor(elapsed / 60_000));
    return t("library.updated.minutesAgo", { count: minutes });
  }
  if (elapsed < 86_400_000) {
    const hours = Math.max(1, Math.floor(elapsed / 3_600_000));
    return t("library.updated.hoursAgo", { count: hours });
  }
  if (elapsed < 604_800_000) {
    const days = Math.max(1, Math.floor(elapsed / 86_400_000));
    return t("library.updated.daysAgo", { count: days });
  }
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
  };
  if (new Date(timestamp).getFullYear() !== new Date(now).getFullYear()) {
    options.year = "numeric";
  }
  return t("library.updated.onDate", {
    date: new Intl.DateTimeFormat(locale, options).format(timestamp),
  });
}

function playlistStatus(playlist: PlaylistLibraryItem, t: PlaylistsT): string {
  if (playlist.itemCount === 0) return t("library.status.empty");
  return playlist.sourceType === "tag"
    ? t("library.status.tag")
    : t("library.status.standard");
}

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
  const [view, setView] = useState<"grid" | "list">(storedPlaylistView);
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
  const translatedFilterOptions = playlistFilterOptions.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const translatedSortOptions = playlistSortOptions.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const filterDefinitions: FilterDefinition[] = [
    {
      key: "search",
      kind: "search",
      label: t("library.searchLabel"),
      placeholder: t("library.searchPlaceholder"),
    },
    {
      key: "filter",
      kind: "select",
      label: t("library.filterLabel"),
      allLabel: translatedFilterOptions[0]?.label ?? t("library.filters.all"),
      options: translatedFilterOptions.slice(1),
    },
  ];

  const closeCreate = () => {
    setCreating(false);
    if (searchParams.has("create")) {
      const next = new URLSearchParams(searchParams);
      next.delete("create");
      setSearchParams(next, { replace: true });
    }
  };
  const clearLibraryFilters = () => {
    setSearch("");
    setFilter("all");
  };

  return (
    <section className="grid gap-4">
      {dialog}
      <PageHeader
        title={t("library.title")}
        description={t("library.subtitle")}
        actions={
          canManage ? (
            <Button type="button" onClick={() => void openCreate()}>
              <Plus size={16} aria-hidden="true" />
              {t("library.create")}
            </Button>
          ) : undefined
        }
      />
      <FilterBar
        definitions={filterDefinitions}
        values={{
          search,
          filter: filter === "all" ? "" : filter,
        }}
        onChange={(key, value) => {
          if (key === "search") setSearch(value);
          if (key === "filter")
            setFilter((value || "all") as PlaylistLibraryFilter);
        }}
        onClear={clearLibraryFilters}
      >
        <Select
          items={translatedSortOptions}
          value={sort}
          onValueChange={(next) => setSort(next as PlaylistLibrarySort)}
        >
          <SelectTrigger
            aria-label={t("library.sortLabel")}
            className="w-44 max-sm:flex-1"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {translatedSortOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ToggleGroup
          aria-label={t("library.viewLabel")}
          variant="outline"
          spacing={0}
          value={[view]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "grid" || next === "list") setView(next);
          }}
        >
          <ToggleGroupItem value="grid" aria-label={t("library.gridView")}>
            <LayoutGrid size={16} aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="list" aria-label={t("library.listView")}>
            <List size={16} aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
      </FilterBar>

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

      {!query.isLoading && allPlaylists.length > 0 && (
        <div className="text-sm text-muted-foreground" aria-live="polite">
          {t("library.showing", {
            shown: visiblePlaylists.length,
            total: totalPlaylists,
          })}
        </div>
      )}

      {query.isLoading ||
      (showManaged && managed.isLoading && allPlaylists.length === 0) ? (
        <div className="grid gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : query.isError && !query.data ? null : visiblePlaylists.length === 0 &&
        managedPresentations.length > 0 ? null : allPlaylists.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListVideo size={24} aria-hidden="true" />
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
              <Button type="button" onClick={() => void openCreate()}>
                {t("library.create")}
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : visiblePlaylists.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListVideo size={24} aria-hidden="true" />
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
      ) : view === "list" ? (
        <ItemGroup className="gap-2" data-density-surface="collection">
          {visiblePlaylists.map((playlist) => (
            <ActionContextMenu
              key={playlist.id}
              label={t("library.actionsFor", { name: playlist.name })}
              actions={actionsFor(playlist)}
              render={<Item variant="outline" />}
            >
              <ItemMedia
                variant="image"
                className="size-16 rounded-md bg-muted sm:size-20"
              >
                <div className="size-full" aria-hidden="true">
                  <PlaylistPreview playlist={playlist} />
                </div>
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>
                  {playlist.sourceType === "tag" && (
                    <Tags size={15} aria-hidden="true" className="shrink-0" />
                  )}
                  <Link
                    to={`/playlists/${playlist.id}`}
                    title={t("library.openPlaylist", { name: playlist.name })}
                    className="truncate hover:underline"
                  >
                    {playlist.name}
                  </Link>
                </ItemTitle>
                <ItemDescription>
                  {playlist.description || t("library.noDescription")}
                </ItemDescription>
                <ItemDescription className="flex flex-wrap items-center gap-x-2">
                  <span>{t("count.items", { count: playlist.itemCount })}</span>
                  <span>
                    {t("library.revision", { revision: playlist.revision })}
                  </span>
                  <span>
                    {formatPlaylistUpdatedAt(
                      playlist.updatedAt,
                      t,
                      Date.now(),
                      formatLocale,
                    )}
                  </span>
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Badge variant="outline">{playlistStatus(playlist, t)}</Badge>
                <ActionMenuButton
                  label={t("library.actionsFor", { name: playlist.name })}
                  actions={actionsFor(playlist)}
                  variant="ghost"
                  size="icon-sm"
                />
              </ItemActions>
            </ActionContextMenu>
          ))}
        </ItemGroup>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visiblePlaylists.map((playlist) => (
            <ActionContextMenu
              key={playlist.id}
              label={t("library.actionsFor", { name: playlist.name })}
              actions={actionsFor(playlist)}
              render={<article />}
              className="min-w-0 overflow-hidden rounded-xl border border-border"
            >
              <Link
                to={`/playlists/${playlist.id}`}
                title={t("library.openPlaylist", { name: playlist.name })}
                className="grid gap-3 p-3 hover:bg-muted"
              >
                <div className="relative">
                  <PlaylistPreview playlist={playlist} />
                  <span className="absolute top-2 left-2 rounded-full bg-background/90 px-2 py-0.5 text-xs font-medium">
                    {playlistStatus(playlist, t)}
                  </span>
                </div>
                <div className="grid gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {playlist.sourceType === "tag" && (
                        <Tags
                          size={15}
                          role="img"
                          aria-label={t("library.tagDrivenBadge")}
                          className="shrink-0"
                        />
                      )}
                      <strong className="truncate text-sm">
                        {playlist.name}
                      </strong>
                    </span>
                    <ChevronRight
                      size={17}
                      aria-hidden="true"
                      className="shrink-0 text-muted-foreground"
                    />
                  </div>
                  {playlist.description && (
                    <p className="truncate text-xs text-muted-foreground">
                      {playlist.description}
                    </p>
                  )}
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    <span>
                      {t("count.items", { count: playlist.itemCount })}
                    </span>
                    <span>
                      {t("library.revision", { revision: playlist.revision })}
                    </span>
                  </div>
                  <small className="text-xs text-muted-foreground">
                    {formatPlaylistUpdatedAt(
                      playlist.updatedAt,
                      t,
                      Date.now(),
                      formatLocale,
                    )}
                  </small>
                </div>
              </Link>
              <div className="flex justify-end border-t px-3 py-1">
                <ActionMenuButton
                  label={t("library.actionsFor", { name: playlist.name })}
                  actions={actionsFor(playlist)}
                  variant="ghost"
                  size="icon-sm"
                />
              </div>
            </ActionContextMenu>
          ))}
        </div>
      )}

      {query.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage
              ? t("common:status.loading")
              : t("common:actions.loadMore")}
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
