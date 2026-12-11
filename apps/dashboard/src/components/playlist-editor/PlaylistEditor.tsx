import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHasManagedPresentations } from "../ManagedPresentation";
import { playlistKeys, playlistQueries } from "../../data/playlists";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Alert, AlertDescription } from "../ui/alert";
import { useNavigationWarning } from "../../settings/useNavigationWarning";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../ui/resizable";
import { ScrollArea } from "../ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../ui/sheet";
import {
  Drawer,
  DrawerContent,
  DrawerClose,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "../ui/drawer";
import { Skeleton } from "../ui/skeleton";
import type {
  Asset,
  Playlist,
  PlaylistItem,
  PlaylistItemInput,
  PlaylistBulkItemUpdateInput,
} from "../../api/types";
import { api } from "../../api/client";
import { apiErrorMessage } from "../../i18n";
import { toast } from "../ui/toast";
import { useAuth } from "../../auth/AuthProvider";
import {
  ContentPicker,
  PlaylistPicker,
  type ContentPickerResult,
} from "../content-picker";
import { PlaylistUsagePanel } from "./PlaylistUsagePanel";
import { usePlaylistDetailsDraft } from "./usePlaylistDetailsDraft";
import {
  presentationPath,
  useOpenNativeWorkflow,
} from "../../native-presentation/openNativePresentation";
import { PlaylistRevisionsPanel } from "../PlaylistRevisionsPanel";
import { useDesktopLayout } from "../../hooks/use-desktop-layout";
import {
  PlaylistAddButton,
  PlaylistAuthoringBar,
} from "./PlaylistAuthoringBar";
import {
  PlaylistDetailsDrawer,
  type PlaylistDetailsTab,
} from "./PlaylistDetailsDrawer";
import { PlaylistEditorHeader } from "./PlaylistEditorHeader";
import {
  PlaylistItemInspector,
  PlaylistItemInspectorPane,
} from "./PlaylistItemInspector";
import { PlaylistTimeline } from "./PlaylistTimeline";
import {
  canManagePlaylists,
  itemInput,
  mergeItemEdit,
  movePlaylistItem,
  movePlaylistItemToEdge,
  playlistAuthoringDefaults,
  playlistImageDuration,
  playlistItemsWithOrder,
  playlistTransition,
  reorderPlaylistItems,
  transitionLabel,
  type PlaylistDropEdge,
  useOpenPlaylistPreview,
} from "./playlistEditorModel";
import { hasCapability } from "../../auth/capabilities";

export function PlaylistEditorPage() {
  const { t } = useTranslation(["playlists", "common"]);
  const { t: tReview } = useTranslation("review");
  const openPlaylistPreview = useOpenPlaylistPreview();
  const { id = "" } = useParams();
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const canManage = canManagePlaylists(auth.status);
  // Publishing directly needs playlist.publish; an author without it submits
  // the draft for review instead.
  const canPublish = hasCapability(auth.status, "playlist.publish");
  const canReadWidgets = hasCapability(auth.status, "widget.read");
  // Composing a legacy managed presentation is offered only while one
  // remains; new package content is an ordinary Widget.
  const canAddManaged = useHasManagedPresentations(canReadWidgets);
  const canSubmit = canPublish || canManage;
  const navigate = useNavigate();
  const client = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = useQuery(playlistQueries.detail(id));

  const [picker, setPicker] = useState(false);
  const [layoutPicker, setLayoutPicker] = useState(false);
  const [managedPicker, setManagedPicker] = useState(false);
  const [layoutPickerSession, setLayoutPickerSession] = useState(0);
  const [addingLayout, setAddingLayout] = useState(false);
  const addingLayoutRef = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsTab, setDetailsTab] = useState<PlaylistDetailsTab>("general");
  const [itemInspectorOpen, setItemInspectorOpen] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string>();
  const [draggedItemId, setDraggedItemId] = useState<string>();
  const desktop = useDesktopLayout();
  const [addFailure, setAddFailure] = useState("");
  const [editorError, setEditorError] = useState("");
  const [itemWrites, setItemWrites] = useState(0);
  const [addWrites, setAddWrites] = useState(0);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [removingItemId, setRemovingItemId] = useState<string>();
  // The last inspector width a user chose, restored when the pane reopens.
  const inspectorSize = useRef(32);
  const reorderPending = useRef(0);
  const reorderNeedsRefetch = useRef(false);
  const [chrome, setChrome] = useState<HTMLDivElement | null>(null);
  const editorHeight = useViewportFillHeight(desktop ? chrome : null);

  const tags = useQuery({
    queryKey: ["content-tags"],
    queryFn: api.contentTags,
  });

  const {
    name,
    description,
    metadataDirty,
    tagRuleDirty,
    sourceType,
    tagMatch,
    tagIds,
    tagImageSeconds,
    setName,
    setDescription,
    setMetadataDirty,
    setTagRuleDirty,
    setSourceType,
    setTagMatch,
    setTagIds,
    setTagImageSeconds,
    save,
    saveTagRule,
  } = usePlaylistDetailsDraft({
    id,
    csrf,
    playlist: query.data,
    onError: setEditorError,
  });
  const openNativeWorkflow = useOpenNativeWorkflow();

  const dirty = metadataDirty || tagRuleDirty;
  // Selection and return-flow state live outside the path, so only a path
  // change can strand unsaved metadata. A deleted playlist arms a pass the
  // post-delete navigation consumes.
  const departing = useRef(false);
  const navigationDialog = useNavigationWarning({
    dirty,
    title: t("editor.leaveTitle"),
    shouldBlock: (current, next) => {
      if (departing.current) {
        departing.current = false;
        return false;
      }
      return current.pathname !== next.pathname;
    },
  });

  const update = (playlist: Playlist) =>
    client.setQueryData(playlistQueries.detail(id).queryKey, playlist);

  const publish = useMutation({
    mutationFn: () => {
      const expectedRevision =
        client.getQueryData<Playlist>(playlistKeys.detail(id))?.draftRevision ??
        query.data?.draftRevision ??
        0;
      return canPublish
        ? api.publishPlaylist(id, expectedRevision, csrf)
        : api.submitContent("playlist", id, csrf, undefined, expectedRevision);
    },
    onSuccess: async (result) => {
      // Publish permission does not bypass the organization review policy.
      const submission = "submission" in result ? result.submission : result;
      const published = submission.status === "published";
      toast.add({
        title: published
          ? t("editor.toasts.published")
          : t("editor.toasts.submitted"),
        description: tReview("submissions.detail.coverage", {
          screens: submission.affectedScreenCount,
          locations: submission.affectedLocationCount,
        }),
        type: "success",
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: playlistKeys.all }),
        client.invalidateQueries({ queryKey: ["content-submissions"] }),
        client.invalidateQueries({
          queryKey: ["content-history", "playlist", id],
        }),
      ]);
    },
  });

  const duplicate = useMutation({
    mutationFn: () => api.duplicatePlaylist(id, csrf),
    onSuccess: (playlist) => {
      toast.add({ title: t("editor.toasts.duplicated"), type: "success" });
      void navigate(`/playlists/${playlist.id}`);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deletePlaylist(id, csrf),
    onSuccess: () => {
      toast.add({ title: t("editor.toasts.deleted"), type: "success" });
      setMetadataDirty(false);
      setTagRuleDirty(false);
      departing.current = true;
      void navigate("/playlists");
    },
  });

  // Item edits are saved one at a time. Each gesture is merged onto the
  // latest unsaved input for its item, because the inspector builds it from
  // the item as last rendered, which may predate an edit still in flight.
  const itemDrafts = useRef(new Map<string, PlaylistItemInput>());
  const itemQueue = useRef<Promise<unknown> | null>(null);
  const editItem = (item: PlaylistItem, edited: PlaylistItemInput) => {
    const input = mergeItemEdit(
      itemInput(item),
      edited,
      itemDrafts.current.get(item.id),
    );
    itemDrafts.current.set(item.id, input);
    setItemWrites((count) => count + 1);
    itemQueue.current = (itemQueue.current ?? Promise.resolve()).then(
      async () => {
        try {
          const latest = itemDrafts.current.get(item.id);
          if (latest !== input) return;
          await updateItem.mutateAsync({ itemId: item.id, input });
        } catch {
          // onError reports it; later edits still run.
        } finally {
          if (itemDrafts.current.get(item.id) === input)
            itemDrafts.current.delete(item.id);
          setItemWrites((count) => count - 1);
        }
      },
    );
  };

  const updateItem = useMutation({
    mutationFn: ({
      itemId,
      input,
    }: {
      itemId: string;
      input: PlaylistItemInput;
    }) => api.updatePlaylistItem(id, itemId, input, csrf),
    onSuccess: (playlist) => {
      update(playlist);
      setEditorError("");
    },
    onError: (error) => setEditorError(apiErrorMessage(error)),
  });

  const deleteItem = useMutation({
    mutationFn: (itemId: string) => api.deletePlaylistItem(id, itemId, csrf),
    onSuccess: (playlist) => {
      toast.add({ title: t("editor.toasts.itemRemoved"), type: "success" });
      update(playlist);
      setItemInspectorOpen(false);
      setEditorError("");
    },
    onError: (error) => setEditorError(apiErrorMessage(error)),
  });

  const reorder = useMutation({
    mutationKey: ["playlist-reorder", id],
    scope: { id: `playlist-reorder-${id}` },
    mutationFn: (itemIds: string[]) => api.reorderPlaylist(id, itemIds, csrf),
    onSuccess: (playlist, itemIds) => {
      const current = client.getQueryData<Playlist>(
        playlistQueries.detail(id).queryKey,
      );
      // A newer optimistic reorder may already be visible while this serialized
      // request is finishing. Never let an older response snap that order back.
      if (!current) {
        update(playlist);
      } else if (playlistOrderMatches(current.items ?? [], itemIds)) {
        update({
          ...playlist,
          items: playlistItemsWithOrder(current.items ?? [], itemIds),
        });
      }
      setEditorError("");
    },
    onError: (error) => {
      reorderNeedsRefetch.current = true;
      setEditorError(apiErrorMessage(error));
    },
    onSettled: () => {
      reorderPending.current = Math.max(0, reorderPending.current - 1);
      if (reorderPending.current === 0 && reorderNeedsRefetch.current) {
        reorderNeedsRefetch.current = false;
        void client.invalidateQueries({ queryKey: playlistKeys.detail(id) });
      }
    },
  });

  const bulkUpdate = useMutation({
    mutationFn: (input: PlaylistBulkItemUpdateInput) =>
      api.bulkUpdatePlaylistItems(id, input, csrf),
    onSuccess: (playlist, input) => {
      update(playlist);
      setEditorError("");
      toast.add({
        title: input.transition
          ? t("editor.toasts.transitionSet", {
              transition: transitionLabel(input.transition, t),
            })
          : t("editor.toasts.imageDurationsSet", {
              seconds: input.durationMs / 1000,
            }),
        type: "success",
      });
    },
    onError: (error) => setEditorError(apiErrorMessage(error)),
  });

  const add = async (selected: Asset[]): Promise<ContentPickerResult> => {
    setAddWrites((count) => count + 1);
    try {
      return await addAssets(selected);
    } finally {
      setAddWrites((count) => count - 1);
    }
  };

  const addAssets = async (selected: Asset[]): Promise<ContentPickerResult> => {
    if (!query.data) return { failures: [] };
    const failures: ContentPickerResult["failures"] = [];
    const items = query.data.items ?? [];
    for (const asset of selected) {
      try {
        const authoring = playlistAuthoringDefaults(items, asset.type);
        const next = await api.addPlaylistItem(
          id,
          {
            assetId: asset.id,
            durationMs:
              asset.type === "image" && authoring.durationMs != null
                ? authoring.durationMs
                : asset.type === "widget" &&
                    asset.widget?.provider !== "youtube"
                  ? 30000
                  : undefined,
            fitMode: "contain",
            transition: authoring.transition,
            audioEnabled: asset.type !== "widget",
            volume: asset.type === "widget" ? 0 : 1,
            deliveryPolicy: asset.type === "widget" ? "stream" : "download",
            usePlayerDefaults: authoring.usePlayerDefaults,
          },
          csrf,
        );
        update(next);
      } catch (error) {
        failures.push({
          id: asset.id,
          name: asset.name,
          message:
            error instanceof Error
              ? apiErrorMessage(error)
              : t("editor.addItemError"),
        });
      }
    }
    const added = selected.length - failures.length;
    if (added > 0) {
      toast.add({
        title: t("editor.toasts.itemsAdded", { count: added }),
        type: "success",
      });
    }
    if (failures.length === 0) setPicker(false);
    return { failures };
  };

  useEffect(() => {
    const created = searchParams.get("newWidget");
    if (!created || !canManage) return;
    const next = new URLSearchParams(searchParams);
    next.delete("newWidget");
    setSearchParams(next, { replace: true });
    void (async () => {
      try {
        const asset = await api.asset(created);
        const result = await add([asset]);
        setAddFailure(result.failures[0]?.message ?? "");
      } catch (error) {
        setAddFailure(
          error instanceof Error
            ? apiErrorMessage(error)
            : t("editor.widgetAddError"),
        );
      }
    })();
    // The query parameter is the only trigger that should re-run this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage, searchParams]);

  const addPresentation = async (
    reference: { layoutId: string } | { assetId: string },
  ) => {
    if (addingLayoutRef.current) return;
    addingLayoutRef.current = true;
    setAddWrites((count) => count + 1);
    setAddingLayout(true);
    setAddFailure("");
    try {
      const items = query.data?.items ?? [];
      const authoring = playlistAuthoringDefaults(
        items,
        "layoutId" in reference ? "layout" : "widget",
      );
      const next = await api.addPlaylistItem(
        id,
        {
          ...reference,
          durationMs: 30000,
          fitMode: "contain",
          transition: authoring.transition,
          audioEnabled: false,
          volume: 0,
          deliveryPolicy: "stream",
          // The server forces player defaults off for Layout items; send
          // the normalized value so the request matches the contract.
          usePlayerDefaults: false,
        },
        csrf,
      );
      update(next);
      setLayoutPicker(false);
      setManagedPicker(false);
      setAddFailure("");
      toast.add({
        title:
          "layoutId" in reference
            ? t("editor.toasts.layoutAdded")
            : t("editor.toasts.itemsAdded", { count: 1 }),
        type: "success",
      });
    } catch (error) {
      setAddFailure(
        error instanceof Error
          ? apiErrorMessage(error)
          : t("editor.layoutAddError"),
      );
    } finally {
      setAddWrites((count) => count - 1);
      addingLayoutRef.current = false;
      setAddingLayout(false);
    }
  };

  const currentPlaylist = () =>
    client.getQueryData<Playlist>(playlistQueries.detail(id).queryKey) ??
    query.data;

  const commitOrder = (itemIds: string[]) => {
    const current = currentPlaylist();
    const currentItems = current?.items ?? [];
    if (!current || playlistOrderMatches(currentItems, itemIds)) return;

    const optimisticItems = playlistItemsWithOrder(currentItems, itemIds);
    // playlistItemsWithOrder returns the original array for an invalid
    // permutation. Do not send an order the server would reject.
    if (optimisticItems === currentItems) return;

    update({ ...current, items: optimisticItems });
    setEditorError("");
    reorderPending.current += 1;
    reorder.mutate(itemIds);
  };

  const handleDrop = (
    event: DragEvent,
    targetId: string,
    edge: PlaylistDropEdge,
  ) => {
    event.preventDefault();
    if (!canManage) return;

    const draggedId =
      draggedItemId ||
      event.dataTransfer.getData("application/x-tilecast-playlist-item") ||
      event.dataTransfer.getData("text/plain");
    const current = currentPlaylist();
    if (!current || !draggedId) return;

    commitOrder(
      reorderPlaylistItems(current.items ?? [], draggedId, targetId, edge),
    );
    setDraggedItemId(undefined);
  };

  if (query.isLoading) {
    return (
      <div
        className="grid gap-4"
        aria-busy="true"
        aria-label={t("editor.loadingLabel")}
      >
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-9 w-full max-w-xl" />
        <div className="grid gap-2">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      </div>
    );
  }
  if (!query.data) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t("editor.loadError")}</AlertDescription>
      </Alert>
    );
  }

  const playlist = query.data;
  const savingDraft =
    save.isPending ||
    saveTagRule.isPending ||
    itemWrites > 0 ||
    addWrites > 0 ||
    updateItem.isPending ||
    deleteItem.isPending ||
    reorder.isPending ||
    bulkUpdate.isPending;
  const items = playlist.items ?? [];
  const commonTransition = playlistTransition(items);
  const imageDuration = playlistImageDuration(items);
  const editableTimeline = canManage && sourceType === "static";
  const selectedItem = items.find((item) => item.id === selectedItemId);
  const selectedIndex = selectedItem ? items.indexOf(selectedItem) : -1;
  const removingItem = items.find((item) => item.id === removingItemId);

  // The native page has its own query cache. Do not hand off a playlist
  // while an edit or a server write still belongs to this editor.
  const canHandOff = () =>
    !dirty &&
    !save.isPending &&
    !saveTagRule.isPending &&
    itemDrafts.current.size === 0 &&
    reorderPending.current === 0 &&
    !publish.isPending &&
    !duplicate.isPending &&
    !remove.isPending &&
    !updateItem.isPending &&
    !deleteItem.isPending &&
    !bulkUpdate.isPending &&
    !addingLayoutRef.current &&
    !picker &&
    !layoutPicker &&
    !managedPicker;

  const openHistory = () => {
    const fallback = () => {
      setHistoryOpen(true);
      setDetailsOpen(false);
      setItemInspectorOpen(false);
    };
    if (!canHandOff()) {
      fallback();
      return;
    }
    openNativeWorkflow(
      {
        path: presentationPath("playlist-history", id),
        title: t("editor.historyTitle"),
        size: "full",
      },
      fallback,
    );
  };
  const openDetails = (tab: PlaylistDetailsTab = "general") => {
    const fallback = () => {
      setDetailsTab(tab);
      setDetailsOpen(true);
      setHistoryOpen(false);
      setItemInspectorOpen(false);
    };
    if (!canHandOff()) {
      fallback();
      return;
    }
    openNativeWorkflow(
      {
        path: presentationPath("playlist-details", id, tab),
        title: t("details.title"),
        size: "full",
      },
      fallback,
    );
  };
  const selectItem = (itemId: string) => {
    const fallback = () => {
      setSelectedItemId(itemId);
      setItemInspectorOpen(true);
      setHistoryOpen(false);
      setDetailsOpen(false);
      setEditorError("");
    };
    const item = items.find((entry) => entry.id === itemId);
    if (desktop || !item || !canHandOff()) {
      fallback();
      return;
    }
    openNativeWorkflow(
      {
        path: presentationPath("playlist-item", id, itemId),
        title: item.assetName,
        size: "compact",
      },
      fallback,
    );
  };
  // Closing the inline inspector returns focus to the row it described.
  const closeInlineInspector = () => {
    const closing = selectedItemId;
    setSelectedItemId(undefined);
    if (closing) {
      window.requestAnimationFrame(() =>
        document
          .querySelector<HTMLButtonElement>(
            `[data-playlist-item="${closing}"] [data-slot=playlist-item-inspect]`,
          )
          ?.focus(),
      );
    }
  };
  const openPicker = () => {
    setAddFailure("");
    setPicker(true);
  };
  const openManagedPicker = () => {
    setAddFailure("");
    setManagedPicker(true);
  };
  const openLayoutPicker = () => {
    setAddFailure("");
    setLayoutPickerSession((session) => session + 1);
    setLayoutPicker(true);
  };
  const inspectorProps = selectedItem && {
    item: selectedItem,
    index: selectedIndex,
    canManage: editableTimeline,
    playlistTransition: commonTransition,
    saving: updateItem.isPending || deleteItem.isPending,
    error: updateItem.error?.message || deleteItem.error?.message,
    onChange: (input: PlaylistItemInput) => {
      setEditorError("");
      editItem(selectedItem, input);
    },
    onDelete: () => deleteItem.mutate(selectedItem.id),
  };

  const timeline = (
    <PlaylistTimeline
      items={items}
      sourceType={sourceType}
      canManage={editableTimeline}
      selectedItemId={selectedItemId}
      playlistTransition={commonTransition}
      draggedItemId={draggedItemId}
      emptyAction={
        editableTimeline ? (
          <PlaylistAddButton
            disabled={addWrites > 0 || publish.isPending}
            onAddContent={openPicker}
            onAddLayout={openLayoutPicker}
            onAddManaged={canAddManaged ? openManagedPicker : undefined}
          />
        ) : undefined
      }
      onSelect={selectItem}
      onMove={(itemId, offset) => {
        if (!editableTimeline) return;
        commitOrder(
          movePlaylistItem(currentPlaylist()?.items ?? [], itemId, offset),
        );
      }}
      onMoveToEdge={(itemId, edge) => {
        if (!editableTimeline) return;
        commitOrder(
          movePlaylistItemToEdge(currentPlaylist()?.items ?? [], itemId, edge),
        );
      }}
      onRemove={(itemId) => {
        if (editableTimeline) setRemovingItemId(itemId);
      }}
      onDragStart={setDraggedItemId}
      onDragEnd={() => setDraggedItemId(undefined)}
      onDrop={handleDrop}
    />
  );

  const usage = <PlaylistUsagePanel playlist={playlist} />;

  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-5">
      {navigationDialog}
      <div ref={setChrome} className="grid grid-cols-[minmax(0,1fr)] gap-5">
        <PlaylistEditorHeader
          playlist={playlist}
          sourceType={sourceType}
          canManage={canManage}
          canDelete={canPublish}
          canSubmit={canSubmit}
          canPublish={canPublish}
          publishPending={publish.isPending}
          savingDraft={savingDraft}
          unsavedDetails={metadataDirty || tagRuleDirty}
          unsavedDetailsLabel={
            metadataDirty ? t("details.saveDetails") : t("details.saveSource")
          }
          onResolveDetails={() =>
            openDetails(metadataDirty ? "general" : "source")
          }
          onPreview={() => openPlaylistPreview(playlist)}
          onPublish={() => {
            if (!savingDraft && !dirty && !publish.isPending) publish.mutate();
          }}
          onOpenHistory={openHistory}
          onOpenDetails={() => openDetails()}
          onDuplicate={() => duplicate.mutate()}
          onDelete={() => setConfirmingDelete(true)}
        />

        {(playlist.warnings.length > 0 ||
          publish.error ||
          editorError ||
          addFailure) && (
          <div className="grid gap-2" role="alert">
            {playlist.warnings.map((warning) => (
              <Alert key={warning} variant="destructive">
                <AlertDescription>{warning}</AlertDescription>
              </Alert>
            ))}
            {publish.error && (
              <Alert variant="destructive">
                <AlertDescription>
                  {apiErrorMessage(publish.error)}
                </AlertDescription>
              </Alert>
            )}
            {editorError && (
              <Alert variant="destructive">
                <AlertDescription>{editorError}</AlertDescription>
              </Alert>
            )}
            {addFailure && (
              <Alert variant="destructive">
                <AlertDescription>{addFailure}</AlertDescription>
              </Alert>
            )}
          </div>
        )}

        <PlaylistAuthoringBar
          items={items}
          sourceType={sourceType}
          canManage={canManage}
          transition={commonTransition}
          imageDuration={imageDuration}
          pending={bulkUpdate.isPending}
          addPending={addWrites > 0 || publish.isPending}
          onTransitionChange={(transition) => bulkUpdate.mutate({ transition })}
          onImageDurationChange={(seconds) =>
            bulkUpdate.mutate({ durationMs: Math.round(seconds * 1000) })
          }
          onAddContent={openPicker}
          onAddLayout={openLayoutPicker}
          onAddManaged={canAddManaged ? openManagedPicker : undefined}
          onEditSource={() => openDetails("source")}
        />
      </div>

      {desktop ? (
        // The desktop editor fills the viewport so the sequence and the
        // inspector scroll independently: selecting item 40 keeps its
        // inspector in view. The inspector exists only while an item is
        // selected, so the timeline otherwise takes the full width.
        <div style={{ height: editorHeight }} className="min-h-80">
          <ResizablePanelGroup
            orientation="horizontal"
            role="group"
            aria-label={t("editor.sequenceLabel")}
            onLayoutChanged={(layout) => {
              const size = layout["playlist-inspector"];
              if (size) inspectorSize.current = size;
            }}
          >
            <ResizablePanel
              id="playlist-sequence"
              minSize="50%"
              aria-label={t("editor.sequencePanelLabel")}
            >
              <ScrollArea className="h-full">
                <div className="p-1 pr-4">{timeline}</div>
              </ScrollArea>
            </ResizablePanel>
            {inspectorProps && (
              <>
                <ResizableHandle
                  withHandle
                  aria-label={t("editor.resizeLabel")}
                />
                <ResizablePanel
                  id="playlist-inspector"
                  defaultSize={`${inspectorSize.current}%`}
                  minSize="26%"
                  maxSize="45%"
                  aria-label={t("editor.inspectorPanelLabel")}
                >
                  <ScrollArea className="h-full">
                    <div className="p-1 pl-5">
                      <PlaylistItemInspectorPane
                        {...inspectorProps}
                        onClose={closeInlineInspector}
                      />
                    </div>
                  </ScrollArea>
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        </div>
      ) : (
        timeline
      )}

      {!desktop && inspectorProps && selectedItem && (
        <PlaylistItemInspector
          {...inspectorProps}
          open={itemInspectorOpen}
          onClose={() => setItemInspectorOpen(false)}
          onOpenChangeComplete={(open) => {
            if (!open) {
              setSelectedItemId((current) =>
                current === selectedItem.id ? undefined : current,
              );
            }
          }}
        />
      )}

      {desktop ? (
        <Sheet
          open={historyOpen}
          onOpenChange={(open) => {
            if (!open) setHistoryOpen(false);
          }}
        >
          <SheetContent side="right" className="overflow-y-auto">
            <SheetHeader>
              <SheetTitle>{t("editor.historyTitle")}</SheetTitle>
              <SheetDescription>
                {t("editor.historyDescription")}
              </SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-4">
              <PlaylistRevisionsPanel
                playlistId={id}
                canRestore={canPublish}
                embedded
              />
            </div>
          </SheetContent>
        </Sheet>
      ) : (
        <Drawer
          open={historyOpen}
          onOpenChange={(open) => {
            if (!open) setHistoryOpen(false);
          }}
          showSwipeHandle
        >
          <DrawerContent className="max-h-[calc(100dvh-2rem)]">
            <DrawerHeader>
              <DrawerTitle>{t("editor.historyTitle")}</DrawerTitle>
              <DrawerDescription>
                {t("editor.historyDescription")}
              </DrawerDescription>
              <DrawerClose className="self-end cursor-pointer rounded-md px-3 py-2 text-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring any-pointer-coarse:min-h-11">
                {t("common:actions.close")}
              </DrawerClose>
            </DrawerHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
              <PlaylistRevisionsPanel
                playlistId={id}
                canRestore={canPublish}
                embedded
              />
            </div>
          </DrawerContent>
        </Drawer>
      )}

      <PlaylistDetailsDrawer
        desktop={desktop}
        open={detailsOpen}
        tab={detailsTab}
        canManage={canManage}
        sourceType={sourceType}
        name={name}
        description={description}
        tagMatch={tagMatch}
        tagIds={tagIds}
        tagImageSeconds={tagImageSeconds}
        tags={tags.data ?? []}
        usage={usage}
        metadataDirty={metadataDirty}
        tagRuleDirty={tagRuleDirty}
        metadataSaving={save.isPending}
        tagRuleSaving={saveTagRule.isPending}
        metadataError={save.error?.message}
        tagRuleError={saveTagRule.error?.message}
        onTabChange={setDetailsTab}
        onClose={() => setDetailsOpen(false)}
        onNameChange={(value) => {
          setName(value);
          setMetadataDirty(true);
        }}
        onDescriptionChange={(value) => {
          setDescription(value);
          setMetadataDirty(true);
        }}
        onSourceTypeChange={(value) => {
          setSourceType(value);
          setTagRuleDirty(true);
        }}
        onTagMatchChange={(value) => {
          setTagMatch(value);
          setTagRuleDirty(true);
        }}
        onTagToggle={(tagId) => {
          setTagIds((current) =>
            current.includes(tagId)
              ? current.filter((id) => id !== tagId)
              : [...current, tagId],
          );
          setTagRuleDirty(true);
        }}
        onTagImageSecondsChange={(value) => {
          setTagImageSeconds(value);
          setTagRuleDirty(true);
        }}
        onSaveMetadata={() => save.mutate()}
        onSaveTagRule={() => saveTagRule.mutate()}
      />

      <ContentPicker
        open={picker}
        mode="multiple"
        csrf={csrf}
        allowedTypes={["image", "video", "widget"]}
        confirmLabel={t("editor.pickerConfirm")}
        onConfirm={add}
        onClose={() => setPicker(false)}
        onCreateWidget={() =>
          void navigate(
            `/widgets/new?returnTo=${encodeURIComponent(`/playlists/${id}`)}`,
          )
        }
      />

      <PlaylistPicker
        key={layoutPickerSession}
        open={layoutPicker}
        allowedKinds={["layout"]}
        title={t("editor.addLayoutTitle")}
        description={t("editor.addLayoutDescription")}
        confirmLabel={t("editor.pickerConfirm")}
        confirming={addingLayout}
        confirmError={addFailure}
        onConfirm={(choice) => {
          if (choice.kind === "layout")
            void addPresentation({ layoutId: choice.layout.id });
        }}
        onClose={() => {
          if (!addingLayoutRef.current) setLayoutPicker(false);
        }}
      />

      <PlaylistPicker
        open={managedPicker && canReadWidgets}
        managedOnly
        title={t("editor.addManagedTitle")}
        description={t("editor.addManagedDescription")}
        confirmLabel={t("editor.pickerConfirm")}
        confirming={addingLayout}
        confirmError={addFailure}
        onConfirm={(choice) => {
          if (!canReadWidgets || choice.kind !== "playlist") return;
          const items = choice.playlist.items ?? [];
          const item = items[0];
          // Reuse the live backing Widget, with this playlist's independent timing.
          if (items.length !== 1 || item?.assetType !== "widget") {
            setAddFailure(t("editor.managedUnavailable"));
            return;
          }
          void addPresentation({ assetId: item.assetId });
        }}
        onClose={() => {
          if (!addingLayoutRef.current) setManagedPicker(false);
        }}
      />

      <AlertDialog
        open={removingItem != null}
        onOpenChange={(open) => {
          if (!open) setRemovingItemId(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("inspector.removeTitle", { name: removingItem?.assetName })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("inspector.removeDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common:actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (removingItemId) deleteItem.mutate(removingItemId);
                setRemovingItemId(undefined);
              }}
            >
              {t("inspector.removeItem")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={confirmingDelete}
        onOpenChange={(open) => {
          if (!open) setConfirmingDelete(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("editor.deleteTitle", { name: playlist.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("editor.deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common:actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                setConfirmingDelete(false);
                remove.mutate();
              }}
            >
              {t("editor.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

// useViewportFillHeight sizes the desktop editor region to the space left
// below the page chrome, so the region never pushes the document into a
// second, outer scroll. It re-measures when the chrome above it changes
// height (a warning appears, the header wraps) or the window resizes.
function playlistOrderMatches(items: Playlist["items"], itemIds: string[]) {
  return (
    items.length === itemIds.length &&
    items.every((item, index) => item.id === itemIds[index])
  );
}

function useViewportFillHeight(chrome: HTMLElement | null) {
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    if (!chrome) return;
    const measure = () => {
      const bottom = chrome.getBoundingClientRect().bottom;
      // 20px separates the chrome from the region; 24px matches the Studio
      // content area's bottom padding.
      setHeight(Math.max(320, Math.floor(window.innerHeight - bottom - 44)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(chrome);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [chrome]);
  return height;
}
