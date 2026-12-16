import {
  WorkflowDialog,
  WorkflowContent,
  WorkflowDescription,
  WorkflowFooter,
  WorkflowHeader,
  WorkflowTitle,
} from "@/native-presentation/WorkflowDialog";
import { useOpenNativeWorkflow } from "@/native-presentation/openNativePresentation";
import { newUuid } from "../lib/uuid";
import { contentKeys, contentQueries } from "../data/content";

import { formatDurationClock } from "../lib/formatDuration";
import { formatBytes } from "../lib/formatBytes";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  Copy,
  EllipsisVertical,
  FileImage,
  Folder,
  FolderPlus,
  Pencil,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";
import { useConfirm } from "../components/ConfirmDialog";
import {
  presentationPath,
  useOpenNativePresentation,
} from "../native-presentation/openNativePresentation";
import type { TFunction } from "i18next";
import { api } from "../api/client";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import { rfc3339ToLocalDateTime } from "../lib/dateTime";
import { MediaToolbar } from "../components/content/MediaToolbar";
import { SingleToggleGroup } from "../components/content/SingleToggleGroup";
import type {
  MediaFacetKey,
  MediaFacetSources,
  MediaFacetValues,
} from "../components/content/mediaToolbarModel";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { AttachmentAction } from "../components/ui/attachment";
import { UploadAttachment } from "../components/content-picker/UploadAttachment";
import { Badge } from "../components/ui/badge";
import { AspectRatio } from "../components/ui/aspect-ratio";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { DateTimeInput } from "../components/date-picker";
import {
  ActionContextMenu,
  ActionMenuButton,
  type StudioAction,
  type StudioActionGroup,
} from "../components/studio/ActionMenu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Field, FieldError, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { toast } from "../components/ui/toast";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "../components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "../components/ui/drawer";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "../components/ui/sheet";
import { Separator } from "../components/ui/separator";
import { Skeleton } from "../components/ui/skeleton";
import { Spinner } from "../components/ui/spinner";
import { Textarea } from "../components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group";
import type {
  Asset,
  AssetStatus,
  BulkOrganizeInput,
  ContentFolder,
  ContentCollection,
  ContentTag,
  AuthStatus,
} from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { AssetPreview } from "../components/content/AssetPreview";
import { droppedFiles } from "../components/content/dragDrop";
import { UsedByPanel } from "../content/UsedByPanel";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import { hasCapability } from "../auth/capabilities";
import {
  useMediaPermissions,
  uploadDestination,
  uploadFolders,
} from "../content/mediaPermissions";
import type { MediaPermissions } from "../content/mediaPermissions";

type QueueItem = {
  localId: string;
  sessionId?: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBytes: number;
  state: "waiting" | "uploading" | "finalizing" | "processing" | "failed";
  error?: string;
};

type SavedUpload = Pick<
  QueueItem,
  "sessionId" | "filename" | "mimeType" | "sizeBytes" | "uploadedBytes"
>;

const resumeKey = "tilecast.resumable-uploads.v1";
const chunkSize = 5 * 1024 * 1024;

/** The account may change media details in the library. */
export function canManageContent(status?: AuthStatus) {
  return hasCapability(status, "media.edit");
}

export function statusLabel(
  status: AssetStatus,
  t?: TFunction<["content", "common"]>,
) {
  if (t) {
    return (
      {
        uploading: t("media.status.uploading"),
        uploaded: t("media.status.uploaded"),
        queued: t("media.status.waiting"),
        inspecting: t("media.status.inspecting"),
        processing: t("media.status.processing"),
        ready: t("media.status.ready"),
        failed: t("media.status.failed"),
        deleting: t("media.status.deleting"),
        deleted: t("media.status.deleted"),
      } satisfies Record<AssetStatus, string>
    )[status];
  }
  return (
    {
      uploading: "Uploading",
      uploaded: "Uploaded",
      queued: "Waiting",
      inspecting: "Inspecting",
      processing: "Processing",
      ready: "Ready",
      failed: "Failed",
      deleting: "Deleting",
      deleted: "Deleted",
    } satisfies Record<AssetStatus, string>
  )[status];
}

function queueStateLabel(
  state: QueueItem["state"],
  t: TFunction<["content", "common"]>,
) {
  return {
    waiting: t("media.status.waiting"),
    uploading: t("media.status.uploading"),
    finalizing: t("media.upload.finalizing"),
    processing: t("media.status.processing"),
    failed: t("media.status.failed"),
  }[state];
}

export function isExpiredAsset(asset: Asset, now = Date.now()) {
  return Boolean(
    asset.expiresAt &&
    Number.isFinite(Date.parse(asset.expiresAt)) &&
    Date.parse(asset.expiresAt) <= now,
  );
}

export function nextExpirationDelay(assets: Asset[], now = Date.now()) {
  const next = assets.reduce<number | undefined>((soonest, asset) => {
    if (!asset.expiresAt) return soonest;
    const expiresAt = Date.parse(asset.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return soonest;
    return soonest == null || expiresAt < soonest ? expiresAt : soonest;
  }, undefined);
  return next == null ? undefined : Math.max(0, next - now) + 100;
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  id,
  disabled,
  className,
}: {
  label: string;
  value: string | undefined;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  id?: string;
  disabled?: boolean;
  className?: string;
}) {
  const resolved = value ?? "";
  return (
    <Select
      items={options}
      value={resolved}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={id ? undefined : label}
        className={className}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ContentPage() {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const { t: tErrors } = useTranslation("errors");
  const auth = useAuth();
  const navigate = useNavigate();
  const canManage = canManageContent(auth.status);
  const media = useMediaPermissions();
  // Selecting items is for the bulk actions this role has.
  const canSelect =
    media.organize || media.tag || media.archive || media.remove;
  const csrf = auth.status?.csrfToken ?? "";
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const routeSearch = searchParams.get("search") ?? "";
  const [search, setSearch] = useState(routeSearch);
  useEffect(() => setSearch(routeSearch), [routeSearch]);
  const [contentFilter, setContentFilter] = useState("media");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState("updated");
  const [folderFilter, setFolderFilter] = useState("");
  const [chosenUploadFolder, setChosenUploadFolder] = useState<string>();
  const [collectionFilter, setCollectionFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [libraryView, setLibraryView] = useState<"active" | "archive">(
    "active",
  );
  const [checkedAssetIds, setCheckedAssetIds] = useState<Set<string>>(
    new Set(),
  );
  const [organizeAsset, setOrganizeAsset] = useState<Asset | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const deleteCheckedAssets = async () => {
    const ids = [...checkedAssetIds];
    // Every delete runs to its own end. One failure must not hide the others
    // that already succeeded on the Server.
    const results = await Promise.allSettled(
      ids.map((id) => api.deleteAsset(id, csrf)),
    );
    const failed = new Set<string>();
    let firstError: unknown;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") return;
      failed.add(ids[index]!);
      firstError ??= result.reason;
    });
    const deleted = ids.length - failed.size;
    if (deleted > 0)
      toast.add({
        title: t("media.bulkDelete.success", { count: deleted }),
        type: "success",
      });
    if (failed.size > 0)
      toast.add({
        title: t("media.errors.bulkDeleteFailed"),
        description: apiErrorMessage(firstError),
        type: "error",
      });
    // Deleted items leave the selection; failed ones stay so the user can retry.
    setCheckedAssetIds(failed);
    refreshOrganization();
  };
  // Native hosts show these as alerts; a browser shows the web dialog.
  const confirmBulkDelete = async () => {
    const confirmed = await confirm({
      title: t("media.bulkDelete.title", { count: checkedAssetIds.size }),
      body: t("media.dialog.cannotUndo"),
      action: t("media.action.deletePermanently"),
      destructive: true,
    });
    if (confirmed) await deleteCheckedAssets();
  };
  const confirmArchiveAsset = async (asset: Asset) => {
    const confirmed = await confirm({
      title: t("media.archiveDialog.title", { name: asset.name }),
      body: t("media.archiveDialog.description"),
      action: t("media.archiveDialog.moveToArchive"),
    });
    if (!confirmed) return;
    try {
      await api.archiveAssets([asset.id], csrf);
    } catch (error) {
      toast.add({
        title: t("media.errors.archiveFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
      return;
    }
    toast.add({ title: t("media.archiveDialog.archived"), type: "success" });
    refreshOrganization();
  };
  const confirmDeleteAsset = async (asset: Asset) => {
    const confirmed = await confirm({
      title: t("media.deleteDialog.title", { name: asset.name }),
      body: t("media.dialog.cannotUndo"),
      action: t("media.action.deletePermanently"),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteAsset(asset.id, csrf);
    } catch (error) {
      toast.add({
        title: t("media.errors.deleteFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
      return;
    }
    toast.add({ title: t("media.deleteDialog.deleted"), type: "success" });
    refreshOrganization();
  };
  const [view, setView] = useState<"grid" | "list">("grid");
  const [queue, setQueue] = useState<QueueItem[]>(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem(resumeKey) ?? "[]",
      ) as SavedUpload[];
      return saved.map((item) => ({
        ...item,
        localId: item.sessionId ?? newUuid(),
        state: "failed",
        error: t("media.upload.resumePrompt"),
      }));
    } catch {
      return [];
    }
  });
  const [selected, setSelected] = useState<Asset>();
  const openNativePresentation = useOpenNativePresentation();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const controllers = useRef(new Map<string, AbortController>());
  const fileInput = useRef<HTMLInputElement>(null);
  const params = new URLSearchParams({
    pageSize: "48",
    sort,
  });
  if (libraryView === "archive") params.set("archived", "true");
  if (search) params.set("search", search);
  if (["media", "image", "video"].includes(contentFilter))
    params.set("type", contentFilter);
  if (status) params.set("status", status);
  if (folderFilter) params.set("folderId", folderFilter);
  if (collectionFilter) params.set("collectionId", collectionFilter);
  if (tagFilter) params.set("tagId", tagFilter);
  const assets = useInfiniteQuery(contentQueries.assetPages(params));

  const libraryItems = useMemo(
    () => assets.data?.pages.flatMap((page) => page.items) ?? [],
    [assets.data],
  );
  const libraryTotal = assets.data?.pages[0]?.total;
  // The empty state already explains the archive, so the lifecycle note is
  // only shown while there is something to act on.
  const archiveIsEmpty =
    !assets.isLoading && !!assets.data && libraryItems.length === 0;
  const folders = useQuery({
    ...contentQueries.folders(),
  });
  const collections = useQuery({
    ...contentQueries.collections(),
  });
  const tags = useQuery({
    ...contentQueries.tags(),
  });
  // Where an upload lands: the folder being viewed when it is writable,
  // otherwise the root for the whole library, or the account's chosen (or
  // only) folder when its access is restricted.
  const destinationFolders = uploadFolders(media, folders.data ?? []);
  const destination = uploadDestination(media, {
    viewing: folderFilter || undefined,
    chosen: chosenUploadFolder,
    folders: folders.data ?? [],
  });
  const facets: MediaFacetValues = {
    status,
    folder: folderFilter,
    collection: collectionFilter,
    tag: tagFilter,
  };
  const facetSources = useMemo<MediaFacetSources>(
    () => ({
      folders: folders.data ?? [],
      collections: collections.data ?? [],
      tags: tags.data ?? [],
    }),
    [folders.data, collections.data, tags.data],
  );
  const setFacet = (key: MediaFacetKey, value: string) => {
    if (key === "status") setStatus(value);
    else if (key === "folder") setFolderFilter(value);
    else if (key === "collection") setCollectionFilter(value);
    else setTagFilter(value);
  };
  // Clears only the facets behind Filters. Search, media type, sort, and view
  // each own their control and are left alone.
  const clearFacets = () => {
    setStatus("");
    setFolderFilter("");
    setCollectionFilter("");
    setTagFilter("");
  };
  // A native host shows a media asset's details in its own sheet, and a
  // browser always uses the Sheet or Drawer.
  const openAssetDetails = async (asset: Asset) => {
    // A Widget has one editor; Media sends it there and back.
    if (asset.type === "widget") {
      void navigate(
        `/widgets/${asset.id}?returnTo=${encodeURIComponent("/assets")}`,
      );
      return;
    }
    if (
      await openNativePresentation({
        path: presentationPath("asset", asset.id),
        title: asset.name,
        subtitle: t("media.details.eyebrow"),
        size: "compact",
      })
    ) {
      return;
    }
    setSelected(await api.asset(asset.id));
    setDetailsOpen(true);
  };
  useEffect(() => {
    const delay = nextExpirationDelay(libraryItems);
    if (delay == null) return;
    const timer = window.setTimeout(
      () =>
        void queryClient.invalidateQueries({ queryKey: contentKeys.assets }),
      Math.min(delay, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [libraryItems, queryClient]);
  useEffect(() => {
    setCheckedAssetIds(new Set());
    setDetailsOpen(false);
  }, [
    libraryView,
    search,
    contentFilter,
    status,
    sort,
    folderFilter,
    collectionFilter,
    tagFilter,
  ]);
  const refreshOrganization = () => {
    void queryClient.invalidateQueries({ queryKey: contentKeys.assets });
    void queryClient.invalidateQueries({ queryKey: contentKeys.folders });
    void queryClient.invalidateQueries({ queryKey: contentKeys.collections });
    void queryClient.invalidateQueries({ queryKey: contentKeys.tags });
  };

  useEffect(() => {
    const saved = queue
      .filter((item) => item.sessionId && item.state !== "processing")
      .map(({ sessionId, filename, mimeType, sizeBytes, uploadedBytes }) => ({
        sessionId,
        filename,
        mimeType,
        sizeBytes,
        uploadedBytes,
      }));
    // Resume persistence is best-effort like the guarded read path: a
    // throwing store must not take down the library.
    try {
      localStorage.setItem(resumeKey, JSON.stringify(saved));
    } catch {
      // Continue without persisted resume metadata.
    }
  }, [queue]);

  const updateQueue = (localId: string, update: Partial<QueueItem>) =>
    setQueue((current) =>
      current.map((item) =>
        item.localId === localId ? { ...item, ...update } : item,
      ),
    );

  const uploadFile = async (file: File, resume?: QueueItem) => {
    const localId = resume?.localId ?? newUuid();
    if (
      resume &&
      (file.name !== resume.filename || file.size !== resume.sizeBytes)
    ) {
      updateQueue(localId, {
        error: t("media.upload.originalMismatch"),
      });
      return;
    }
    let sessionId = resume?.sessionId;
    let offset: number;
    const item: QueueItem = resume ?? {
      localId,
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      sizeBytes: file.size,
      uploadedBytes: 0,
      state: "waiting",
    };
    if (!resume) setQueue((current) => [...current, item]);
    const controller = new AbortController();
    controllers.current.set(localId, controller);
    try {
      if (sessionId) {
        const state = await api.inspectUpload(sessionId);
        offset = state.offset;
      } else {
        if (destination === null)
          throw new Error(t("media.upload.chooseFolderFirst"));
        const created = await api.createUpload(
          {
            filename: file.name,
            mimeType: item.mimeType,
            sizeBytes: file.size,
            ...(destination ? { folderId: destination } : {}),
          },
          csrf,
        );
        sessionId = created.id;
        offset = created.offset;
        // Keep creation alive so cancellation can recover the committed session ID.
        // Cancelled while the Server was creating the session: the queue entry
        // had no session id to cancel, so release it here.
        if (controller.signal.aborted) {
          await api.cancelUpload(sessionId, csrf).catch(() => undefined);
          return;
        }
      }
      updateQueue(localId, {
        sessionId,
        uploadedBytes: offset,
        state: "uploading",
        error: undefined,
      });
      while (offset < file.size) {
        const next = Math.min(file.size, offset + chunkSize);
        offset = await api.uploadChunk(
          sessionId,
          offset,
          file.slice(offset, next),
          csrf,
          controller.signal,
        );
        updateQueue(localId, { uploadedBytes: offset });
      }
      updateQueue(localId, { state: "finalizing" });
      await api.completeUpload(sessionId, csrf, controller.signal);
      toast.add({
        title: `${file.name} uploaded; processing started.`,
        type: "success",
      });
      updateQueue(localId, { state: "processing", uploadedBytes: file.size });
      await queryClient.invalidateQueries({ queryKey: contentKeys.assets });
      window.setTimeout(
        () =>
          setQueue((current) =>
            current.filter((queued) => queued.localId !== localId),
          ),
        1500,
      );
    } catch (error) {
      if ((error as Error).name !== "AbortError")
        updateQueue(localId, {
          state: "failed",
          error:
            error instanceof Error
              ? apiErrorMessage(error)
              : tErrors("fallback.uploadFailed"),
        });
    } finally {
      controllers.current.delete(localId);
    }
  };

  const pickFiles = (event: ChangeEvent<HTMLInputElement>) => {
    for (const file of Array.from(event.target.files ?? []))
      void uploadFile(file);
    event.target.value = "";
  };
  const dropFiles = (event: DragEvent) => {
    event.preventDefault();
    if (media.upload && destination !== null)
      for (const file of droppedFiles(event.dataTransfer))
        void uploadFile(file);
  };
  const cancel = async (item: QueueItem) => {
    controllers.current.get(item.localId)?.abort();
    if (item.sessionId)
      await api.cancelUpload(item.sessionId, csrf).catch(() => undefined);
    setQueue((current) =>
      current.filter((queued) => queued.localId !== item.localId),
    );
  };
  const resume = (item: QueueItem) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept =
      "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,video/x-matroska";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void uploadFile(file, item);
    };
    input.click();
  };

  return (
    <section
      className="w-full min-w-0 space-y-5"
      onDragOver={(event) => event.preventDefault()}
      onDrop={libraryView === "active" ? dropFiles : undefined}
    >
      <h1 className="sr-only">{t("media.library.title")}</h1>
      <div
        className={
          checkedAssetIds.size > 0
            ? "sticky top-0 z-20 space-y-3 border-b border-border bg-background py-2"
            : "space-y-3"
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <SingleToggleGroup
              label={t("media.library.viewLabel")}
              variant="outline"
              spacing={0}
              value={libraryView}
              onChange={setLibraryView}
              options={[
                {
                  value: "active",
                  label: t("media.library.viewLibrary"),
                  text: t("media.library.viewLibrary"),
                },
                {
                  value: "archive",
                  label: t("media.library.viewArchive"),
                  text: t("media.library.viewArchive"),
                },
              ]}
            />
            {typeof libraryTotal === "number" && (
              <p className="text-sm text-muted-foreground tabular-nums">
                {t("media.library.totalAssets", { count: libraryTotal })}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(canSelect ||
              media.createFolders ||
              media.createCollections ||
              media.createTags) &&
              (libraryView === "active" || checkedAssetIds.size > 0) && (
                <ContentOrganizer
                  permissions={media}
                  csrf={csrf}
                  folders={folders.data ?? []}
                  collections={collections.data ?? []}
                  tags={tags.data ?? []}
                  assetIds={
                    organizeAsset ? [organizeAsset.id] : [...checkedAssetIds]
                  }
                  organizeRequested={Boolean(organizeAsset)}
                  onOrganizeClosed={() => setOrganizeAsset(null)}
                  onApplied={() => {
                    setOrganizeAsset(null);
                    setCheckedAssetIds(new Set());
                    refreshOrganization();
                  }}
                  onCatalogChanged={refreshOrganization}
                  onSelectAll={() =>
                    setCheckedAssetIds(
                      new Set(libraryItems.map((asset) => asset.id)),
                    )
                  }
                  onClear={() => setCheckedAssetIds(new Set())}
                  archiveMode={libraryView === "archive"}
                  onArchive={async () => {
                    const ids = [...checkedAssetIds];
                    try {
                      await api.archiveAssets(ids, csrf);
                    } catch (error) {
                      toast.add({
                        title: t("media.errors.bulkArchiveFailed"),
                        description: apiErrorMessage(error),
                        type: "error",
                      });
                      return;
                    }
                    toast.add({
                      title: t("media.archiveDialog.archivedBulk", {
                        count: ids.length,
                      }),
                      type: "success",
                    });
                    setCheckedAssetIds(new Set());
                    refreshOrganization();
                  }}
                  onRestore={async () => {
                    const ids = [...checkedAssetIds];
                    try {
                      await api.restoreAssets(ids, csrf);
                    } catch (error) {
                      toast.add({
                        title: t("media.errors.restoreFailed", {
                          count: ids.length,
                        }),
                        description: apiErrorMessage(error),
                        type: "error",
                      });
                      return;
                    }
                    toast.add({
                      title: t("media.restore.success", { count: ids.length }),
                      type: "success",
                    });
                    setCheckedAssetIds(new Set());
                    refreshOrganization();
                  }}
                  onDelete={() => void confirmBulkDelete()}
                />
              )}
            {media.upload &&
              libraryView === "active" &&
              !media.libraryAll &&
              destinationFolders.length > 1 && (
                <FilterSelect
                  label={t("media.upload.destinationLabel")}
                  value={destination ?? ""}
                  onChange={(value) =>
                    setChosenUploadFolder(value || undefined)
                  }
                  options={[
                    ...(destination === null
                      ? [{ value: "", label: t("media.upload.chooseFolder") }]
                      : []),
                    ...destinationFolders.map((folder) => ({
                      value: folder.id,
                      label: t("media.upload.destinationOption", {
                        name: folder.name,
                      }),
                    })),
                  ]}
                />
              )}
            {media.upload && libraryView === "active" && (
              <Button
                type="button"
                disabled={destination === null}
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={16} aria-hidden="true" />{" "}
                {t("media.library.uploadAssets")}
              </Button>
            )}
          </div>
        </div>
        {libraryView === "archive" && !archiveIsEmpty && (
          <p className="max-w-prose text-sm text-muted-foreground">
            {t("media.library.descriptionArchived")}
          </p>
        )}
        <Separator />
      </div>
      <input
        ref={fileInput}
        className="visually-hidden"
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,video/x-matroska"
        onChange={pickFiles}
        aria-label={t("media.upload.chooseFiles")}
      />

      {libraryView === "active" && queue.length > 0 && (
        <section
          className="space-y-2"
          aria-label={t("media.upload.queueLabel")}
        >
          <p className="text-sm font-medium">
            {t("media.upload.title")}{" "}
            <span className="font-normal text-muted-foreground">
              {t("media.upload.activeCount", { count: queue.length })}
            </span>
          </p>
          {queue.map((item) => {
            const percent = item.sizeBytes
              ? Math.round((item.uploadedBytes / item.sizeBytes) * 100)
              : 100;
            return (
              <UploadAttachment
                key={item.localId}
                name={item.filename}
                state={
                  item.state === "failed"
                    ? "error"
                    : item.state === "uploading"
                      ? "uploading"
                      : item.state === "waiting"
                        ? "idle"
                        : "processing"
                }
                description={t("media.upload.progress", {
                  uploaded: formatBytes(item.uploadedBytes, locale),
                  total: formatBytes(item.sizeBytes, locale),
                  percent,
                  state: queueStateLabel(item.state, t),
                })}
                error={item.error}
                progress={{
                  label: t("media.upload.progressLabel", {
                    name: item.filename,
                  }),
                  value: percent,
                }}
                actions={
                  <>
                    {item.state === "failed" && (
                      <AttachmentAction
                        aria-label={t("media.upload.retryResume", {
                          name: item.filename,
                        })}
                        onClick={() => resume(item)}
                      >
                        <RotateCcw aria-hidden="true" />
                      </AttachmentAction>
                    )}
                    <AttachmentAction
                      aria-label={t("media.upload.cancelUpload", {
                        name: item.filename,
                      })}
                      onClick={() => void cancel(item)}
                    >
                      <X aria-hidden="true" />
                    </AttachmentAction>
                  </>
                }
              />
            );
          })}
        </section>
      )}

      <MediaToolbar
        search={search}
        onSearchChange={setSearch}
        facets={facets}
        onFacetChange={setFacet}
        onClearFacets={clearFacets}
        sources={facetSources}
        type={contentFilter}
        onTypeChange={setContentFilter}
        sort={sort}
        onSortChange={setSort}
        view={view}
        onViewChange={setView}
      />

      {confirmDialog}

      {assets.isError && (
        <Alert variant="destructive">
          <AlertTitle>{t("media.library.loadError")}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{apiErrorMessage(assets.error)}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={assets.isFetching}
              onClick={() => void assets.refetch()}
            >
              {t("common:actions.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {assets.isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-4 w-48" />
          <p className="text-sm text-muted-foreground">
            {t("media.library.loading")}
          </p>
        </div>
      ) : assets.isError && !assets.data ? null : libraryItems.length === 0 ? (
        <ContentEmpty
          canManage={
            media.upload && destination !== null && libraryView === "active"
          }
          onChoose={() => fileInput.current?.click()}
          onDrop={dropFiles}
          archived={libraryView === "archive"}
        />
      ) : (
        <div className="grid gap-6">
          <AssetCollection
            items={libraryItems}
            view={view}
            folderNames={
              new Map(
                (folders.data ?? []).map((folder) => [folder.id, folder.name]),
              )
            }
            onSelect={(asset) =>
              libraryView === "archive"
                ? (setSelected(asset), setDetailsOpen(true))
                : void openAssetDetails(asset)
            }
            canManage={canSelect}
            canEdit={media.edit}
            onOrganize={
              media.organize || media.tag ? setOrganizeAsset : undefined
            }
            onRetry={
              media.edit
                ? (asset) => {
                    void api.retryAsset(asset.id, csrf).then(
                      () => {
                        toast.add({
                          title: t("media.details.retryStarted"),
                          type: "success",
                        });
                        refreshOrganization();
                      },
                      (error: unknown) =>
                        toast.add({
                          title: t("media.details.retryFailed"),
                          description: apiErrorMessage(error),
                          type: "error",
                        }),
                    );
                  }
                : undefined
            }
            archived={libraryView === "archive"}
            onDuplicate={(asset) =>
              void api.duplicateWidget(asset.id, csrf).then(
                () => {
                  toast.add({
                    title: t("widgets.duplicateSuccess"),
                    type: "success",
                  });
                  return queryClient.invalidateQueries({
                    queryKey: contentKeys.assets,
                  });
                },
                (error: unknown) => {
                  toast.add({
                    title: t("widgets.duplicateFailed"),
                    description: apiErrorMessage(error),
                    type: "error",
                  });
                },
              )
            }
            onArchive={
              media.archive
                ? (asset) => void confirmArchiveAsset(asset)
                : undefined
            }
            onRestore={
              media.archive
                ? (asset) => {
                    void api
                      .restoreAssets([asset.id], csrf)
                      .then(() => {
                        toast.add({
                          title: t("media.restore.success", { count: 1 }),
                          type: "success",
                        });
                        refreshOrganization();
                      })
                      .catch((error: unknown) => {
                        toast.add({
                          title: t("media.errors.restoreFailed", { count: 1 }),
                          description: apiErrorMessage(error),
                          type: "error",
                        });
                      });
                  }
                : undefined
            }
            onDelete={
              media.remove
                ? (asset) => void confirmDeleteAsset(asset)
                : undefined
            }
            selectedIds={checkedAssetIds}
            onToggle={(id) =>
              setCheckedAssetIds((current) => {
                const next = new Set(current);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          />
          {assets.hasNextPage && (
            <Button
              type="button"
              variant="outline"
              className="justify-self-center"
              disabled={assets.isFetchingNextPage}
              onClick={() => void assets.fetchNextPage()}
            >
              {assets.isFetchingNextPage && <Spinner aria-hidden="true" />}
              {t("common:actions.loadMore")}
            </Button>
          )}
        </div>
      )}
      {selected && (
        <AssetDetails
          // A new asset remounts the pane, so its form state starts from
          // that asset instead of the previously selected one.
          key={selected.id}
          asset={selected}
          canManage={canManage && libraryView === "active"}
          csrf={csrf}
          open={detailsOpen}
          onClose={() => setDetailsOpen(false)}
          onDismiss={() => {
            setDetailsOpen(false);
            setSelected(undefined);
          }}
          onRequestClose={() => setDetailsOpen(false)}
          onOpenChangeComplete={(open) => {
            if (!open) setSelected(undefined);
          }}
          onChanged={(asset) => {
            setSelected(asset);
            void queryClient.invalidateQueries({
              queryKey: contentKeys.assets,
            });
          }}
        />
      )}
    </section>
  );
}

export function ContentEmpty({
  canManage,
  onChoose,
  onDrop,
  archived = false,
}: {
  canManage: boolean;
  onChoose: () => void;
  onDrop?: (event: DragEvent) => void;
  archived?: boolean;
}) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <Empty
      onDragOver={(event) => event.preventDefault()}
      onDrop={archived ? undefined : onDrop}
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {archived ? (
            <Archive aria-hidden="true" />
          ) : (
            <FileImage aria-hidden="true" />
          )}
        </EmptyMedia>
        <EmptyTitle>
          {archived
            ? t("media.empty.archiveTitle")
            : t("media.empty.libraryTitle")}
        </EmptyTitle>
        <EmptyDescription>
          {archived
            ? t("media.empty.archiveDescription")
            : canManage
              ? t("media.empty.dropHint")
              : t("media.empty.uploadRoles")}
        </EmptyDescription>
      </EmptyHeader>
      {canManage && !archived && (
        <EmptyContent>
          <Button variant="outline" onClick={onChoose}>
            {t("media.empty.chooseFiles")}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}

export function AssetCollection({
  items,
  view,
  onSelect,
  canManage = false,
  canEdit = canManage,
  onDuplicate,
  onOrganize,
  onRetry,
  onArchive,
  onRestore,
  onDelete,
  selectedIds = new Set(),
  onToggle,
  folderNames,
  archived = false,
}: {
  items: Asset[];
  view: "grid" | "list";
  onSelect: (asset: Asset) => void;
  canManage?: boolean;
  /** Whether opening an item edits it; defaults to canManage. */
  canEdit?: boolean;
  onDuplicate?: (asset: Asset) => void;
  onOrganize?: (asset: Asset) => void;
  onRetry?: (asset: Asset) => void;
  onArchive?: (asset: Asset) => void;
  onRestore?: (asset: Asset) => void;
  onDelete?: (asset: Asset) => void;
  selectedIds?: Set<string>;
  onToggle?: (id: string) => void;
  folderNames?: Map<string, string>;
  archived?: boolean;
}) {
  const { t } = useTranslation(["content", "common"]);
  // Every action is also reachable from a visible control, so the menus stay a
  // shortcut rather than the only route to duplication or deletion.
  const actionsFor = (asset: Asset): StudioActionGroup[] => {
    if (selectedIds.size > 0) return [];
    const primary: StudioAction[] = archived
      ? []
      : [
          {
            id: "open",
            label: canEdit
              ? t("media.action.editDetails")
              : t("media.card.openMenu"),
            icon: "edit",
            onSelect: () => onSelect(asset),
          },
        ];
    if (!archived && asset.processingStatus === "failed" && onRetry)
      primary.push({
        id: "retry-processing",
        label: t("media.details.retryProcessing"),
        icon: "refresh",
        onSelect: () => onRetry(asset),
      });
    if (!archived && onOrganize)
      primary.push({
        id: "organize",
        label: t("media.action.organize"),
        icon: "organize",
        onSelect: () => onOrganize(asset),
      });
    // Only Widgets have a duplicate endpoint; uploaded media has no server-side copy.
    if (canManage && onDuplicate && asset.type === "widget")
      primary.push({
        id: "duplicate",
        label: t("media.card.duplicate"),
        icon: "duplicate",
        onSelect: () => onDuplicate(asset),
      });
    if (archived && onRestore)
      primary.push({
        id: "restore",
        label: t("media.card.restoreToLibrary"),
        icon: "restore",
        onSelect: () => onRestore(asset),
      });
    if (!archived && onToggle)
      primary.push({
        id: "select",
        label: t("media.card.selectItem"),
        icon: "select",
        surface: "context",
        onSelect: () => onToggle(asset.id),
      });
    const groups: StudioActionGroup[] = [{ actions: primary }];
    if (!archived && onArchive)
      groups.push({
        actions: [
          {
            id: "archive",
            label: t("media.card.archive"),
            icon: "archive",
            onSelect: () => onArchive(asset),
          },
        ],
      });
    if (archived && onDelete)
      groups.push({
        actions: [
          {
            id: "delete",
            label: t("media.action.deletePermanently"),
            icon: "trash",
            role: "destructive",
            onSelect: () => onDelete(asset),
          },
        ],
      });
    return groups;
  };
  const toggleFor =
    canManage && onToggle ? (id: string) => onToggle(id) : undefined;
  if (view === "list") {
    return (
      <ItemGroup data-density-surface="collection">
        {items.map((asset) => (
          <ActionContextMenu
            key={asset.id}
            label={t("media.card.actionsFor", { name: asset.name })}
            title={asset.name}
            actions={actionsFor(asset)}
            className="contents"
          >
            <MediaAssetListRow
              asset={asset}
              archived={archived}
              selected={selectedIds.has(asset.id)}
              onSelect={() => onSelect(asset)}
              onToggle={toggleFor ? () => toggleFor(asset.id) : undefined}
              actions={actionsFor(asset)}
            />
          </ActionContextMenu>
        ))}
      </ItemGroup>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {items.map((asset) => (
        <MediaAssetCard
          key={asset.id}
          asset={asset}
          archived={archived}
          canManage={canManage}
          folderNames={folderNames}
          selected={selectedIds.has(asset.id)}
          selectionActive={selectedIds.size > 0}
          showMenu={archived || !(asset.type === "widget" && canManage)}
          onSelect={() => onSelect(asset)}
          onToggle={toggleFor ? () => toggleFor(asset.id) : undefined}
          onDuplicate={
            onDuplicate && asset.type === "widget"
              ? () => onDuplicate(asset)
              : undefined
          }
          onArchive={onArchive ? () => onArchive(asset) : undefined}
          actions={actionsFor(asset)}
        />
      ))}
    </div>
  );
}

function assetStatusBadge(
  asset: Asset,
  archived: boolean,
  t: TFunction<["content", "common"]>,
): {
  label: string;
  variant: "secondary" | "destructive" | "outline";
} {
  if (archived && isExpiredAsset(asset))
    return { label: t("media.badge.expired"), variant: "outline" };
  if (archived) return { label: t("media.badge.archived"), variant: "outline" };
  if (asset.processingStatus === "failed")
    return { label: t("media.status.failed"), variant: "destructive" };
  return {
    label: statusLabel(asset.processingStatus, t),
    variant: "secondary",
  };
}

function AssetSummary({ asset }: { asset: Asset }) {
  return (
    <>
      {asset.type === "video" && formatDurationClock(asset.durationSeconds)}
      {asset.type === "widget" &&
        (asset.widget?.provider === "youtube"
          ? // i18n-ignore: brand name stays Latin in every language
            "YouTube"
          : asset.widget?.provider
            ? asset.widget.provider.toUpperCase()
            : asset.website?.displayUrl)}
      {asset.width && asset.height
        ? `${asset.type === "video" ? " · " : ""}${asset.width} × ${asset.height}`
        : ""}
    </>
  );
}

function AssetOrganizationChips({
  asset,
  folderNames,
}: {
  asset: Asset;
  folderNames?: Map<string, string>;
}) {
  const folderLabel = asset.folderId
    ? folderNames?.get(asset.folderId)
    : undefined;
  if (!folderLabel && !asset.tags?.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {folderLabel && (
        <Badge variant="outline">
          <Folder size={11} aria-hidden="true" />
          {folderLabel}
        </Badge>
      )}
      {asset.tags?.map((tag) => (
        <Badge key={tag.id} variant="outline">
          <span
            className="size-1.5 rounded-full"
            style={{ backgroundColor: tag.color }}
            aria-hidden="true"
          />
          {tag.name}
        </Badge>
      ))}
    </span>
  );
}

function MediaAssetCard({
  asset,
  archived,
  canManage,
  folderNames,
  selected,
  selectionActive,
  showMenu,
  onSelect,
  onToggle,
  onDuplicate,
  onArchive,
  actions,
}: {
  asset: Asset;
  archived: boolean;
  canManage: boolean;
  folderNames?: Map<string, string>;
  selected: boolean;
  selectionActive: boolean;
  showMenu: boolean;
  onSelect: () => void;
  onToggle?: () => void;
  onDuplicate?: () => void;
  onArchive?: () => void;
  actions: StudioActionGroup[];
}) {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const status = assetStatusBadge(asset, archived, t);
  const openLabel = archived
    ? t("media.card.viewAsset", { name: asset.name })
    : t("media.card.editAsset", { name: asset.name });
  // The card root is the right-click target itself, so assisted-technology and
  // test hooks keep working: `asset-card` stays a stable structural hook.
  return (
    <ActionContextMenu
      label={t("media.card.actionsFor", { name: asset.name })}
      title={asset.name}
      actions={actions}
      render={
        <article
          className={`asset-card group relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-foreground/20 ${selected ? "border-primary ring-2 ring-ring/30" : "border-border"}`}
        />
      }
    >
      {onToggle && (
        <Checkbox
          aria-label={t("media.card.selectAsset", { name: asset.name })}
          checked={selected}
          onCheckedChange={() => onToggle()}
          className="absolute top-2 left-2 z-10 bg-background/90"
        />
      )}
      {showMenu && (
        <ActionMenuButton
          label={t("media.card.actionsFor", { name: asset.name })}
          actions={actions}
          variant="ghost"
          size="icon-sm"
          triggerClassName="absolute top-2 right-2 z-10 bg-background/90"
          triggerIcon={<EllipsisVertical aria-hidden="true" />}
        />
      )}
      <Button
        type="button"
        variant="ghost"
        onClick={onSelect}
        aria-label={openLabel}
        className="grid h-auto w-full grid-cols-1 justify-items-stretch gap-2 p-3 pt-10 text-left whitespace-normal focus-visible:ring-inset"
      >
        <AspectRatio
          ratio={16 / 9}
          className="grid w-full place-items-center overflow-hidden rounded-xl bg-muted [&_img]:h-full [&_img]:w-full [&_img]:object-cover"
        >
          <AssetPreview asset={asset} />
        </AspectRatio>
        <span className="grid min-w-0 gap-0.5">
          <span className="truncate text-sm font-medium">{asset.name}</span>
          <span className="text-xs text-muted-foreground">
            <AssetSummary asset={asset} />
          </span>
          <span className="text-xs text-muted-foreground">
            {formatBytes(asset.originalSize, locale)}
          </span>
          <AssetOrganizationChips asset={asset} folderNames={folderNames} />
        </span>
        <Badge variant={status.variant} className="w-fit">
          {status.label}
        </Badge>
      </Button>
      {asset.type === "widget" && !archived && (
        <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-2">
          <span className="text-xs text-muted-foreground">
            {t("media.card.playlistUsage", {
              count: asset.playlistUsage ?? 0,
            })}
            {t("media.card.layoutUsage", {
              count: asset.layoutUsage?.length ?? 0,
            })}
          </span>
          {canManage && !selectionActive && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onSelect}
              >
                {t("common:actions.edit")}
              </Button>
              {onDuplicate && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onDuplicate}
                  aria-label={t("media.card.duplicateAsset", {
                    name: asset.name,
                  })}
                >
                  <Copy size={14} aria-hidden="true" />{" "}
                  {t("media.card.duplicate")}
                </Button>
              )}
              {onArchive && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onArchive}
                  aria-label={t("media.card.archiveAsset", {
                    name: asset.name,
                  })}
                >
                  <Archive size={14} aria-hidden="true" />{" "}
                  {t("media.card.archive")}
                </Button>
              )}
            </>
          )}
        </footer>
      )}
    </ActionContextMenu>
  );
}

function MediaAssetListRow({
  asset,
  archived,
  selected,
  onSelect,
  onToggle,
  actions,
}: {
  asset: Asset;
  archived: boolean;
  selected: boolean;
  onSelect: () => void;
  onToggle?: () => void;
  actions: StudioActionGroup[];
}) {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const status = assetStatusBadge(asset, archived, t);
  return (
    <Item size="sm">
      {onToggle && (
        <Checkbox
          aria-label={t("media.card.selectAsset", { name: asset.name })}
          checked={selected}
          onCheckedChange={() => onToggle()}
        />
      )}
      <ItemContent>
        <ItemTitle>
          <Button
            type="button"
            variant="link"
            size="sm"
            onClick={onSelect}
            aria-label={
              archived
                ? t("media.card.viewAsset", { name: asset.name })
                : t("media.card.editAsset", { name: asset.name })
            }
            className="h-auto min-w-0 max-w-full justify-start p-0 text-left font-medium whitespace-normal"
          >
            {asset.name}
          </Button>
        </ItemTitle>
        <ItemDescription>
          <AssetSummary asset={asset} /> ·{" "}
          {formatBytes(asset.originalSize, locale)}
        </ItemDescription>
      </ItemContent>
      <Badge variant={status.variant}>{status.label}</Badge>
      {actions.some((group) => group.actions.length > 0) && (
        <ItemActions>
          <ActionMenuButton
            label={t("media.card.actionsFor", { name: asset.name })}
            actions={actions}
            variant="ghost"
            size="icon-sm"
            triggerIcon={<EllipsisVertical aria-hidden="true" />}
          />
        </ItemActions>
      )}
    </Item>
  );
}

export type OrganizerKind = "folder" | "collection" | "tag";

export const organizerCopy = {
  folder: {
    titleKey: "media.organizer.folderTitle",
    labelKey: "media.organizer.folderLabel",
    hintKey: "media.organizer.folderHint",
    createdKey: "media.organizer.folderCreated",
    createErrorKey: "media.organizer.folderCreateError",
  },
  collection: {
    titleKey: "media.organizer.collectionTitle",
    labelKey: "media.organizer.collectionLabel",
    hintKey: "media.organizer.collectionHint",
    createdKey: "media.organizer.collectionCreated",
    createErrorKey: "media.organizer.collectionCreateError",
  },
  tag: {
    titleKey: "media.organizer.tagTitle",
    labelKey: "media.organizer.tagLabel",
    hintKey: "media.organizer.tagHint",
    createdKey: "media.organizer.tagCreated",
    createErrorKey: "media.organizer.tagCreateError",
  },
} as const satisfies Record<
  OrganizerKind,
  {
    titleKey: string;
    labelKey: string;
    hintKey: string;
    createdKey: string;
    createErrorKey: string;
  }
>;

export function CreateOrganizerDialog({
  embedded = false,
  kind,
  csrf,
  open = true,
  onClose,
  onOpenChangeComplete,
  onCreated,
}: {
  embedded?: boolean;
  kind: OrganizerKind;
  csrf: string;
  open?: boolean;
  onClose: () => void;
  onOpenChangeComplete?: (open: boolean) => void;
  onCreated: () => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const [name, setName] = useState("");
  const [color, setColor] = useState("#64748b");
  const copy = organizerCopy[kind];
  const create = useMutation({
    mutationFn: (): Promise<unknown> =>
      kind === "folder"
        ? api.createContentFolder({ name, description: "" }, csrf)
        : kind === "collection"
          ? api.createContentCollection({ name, description: "" }, csrf)
          : api.createContentTag({ name, color }, csrf),
    onSuccess: () => {
      toast.add({
        title: t(copy.createdKey),
        type: "success",
      });
      onCreated();
      onClose();
    },
  });
  return (
    <WorkflowDialog
      embedded={embedded}
      title={t(copy.titleKey)}
      busy={create.isPending}
      open={open}
      onOpenChange={(open) => {
        if (!open && !create.isPending) onClose();
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <WorkflowContent>
        <WorkflowHeader>
          <WorkflowTitle>{t(copy.titleKey)}</WorkflowTitle>
          <WorkflowDescription>{t(copy.hintKey)}</WorkflowDescription>
        </WorkflowHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field>
            <FieldLabel htmlFor={`organizer-${kind}-name`}>
              {t(copy.labelKey)}
            </FieldLabel>
            <Input
              id={`organizer-${kind}-name`}
              autoFocus
              required
              value={name}
              maxLength={kind === "tag" ? 60 : 120}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {kind === "tag" && (
            <Field>
              <FieldLabel htmlFor="organizer-tag-color">
                {t("media.organizer.colorLabel")}
              </FieldLabel>
              <Input
                id="organizer-tag-color"
                type="color"
                className="h-8 w-16 cursor-pointer p-1"
                value={color}
                onChange={(event) => setColor(event.target.value)}
              />
            </Field>
          )}
          {create.isError && (
            <Alert variant="destructive">
              <AlertTitle>{t(copy.createErrorKey)}</AlertTitle>
              <AlertDescription>
                {apiErrorMessage(create.error)}
              </AlertDescription>
            </Alert>
          )}
          <WorkflowFooter>
            <Button
              variant="outline"
              type="button"
              disabled={create.isPending}
              onClick={onClose}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending && <Spinner aria-hidden="true" />}
              {t(copy.titleKey)}
            </Button>
          </WorkflowFooter>
        </form>
      </WorkflowContent>
    </WorkflowDialog>
  );
}

function ManageOrganizerRow({
  name,
  count,
  confirmDescription,
  onRename,
  onDelete,
}: {
  name: string;
  count: number;
  confirmDescription: string;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const { t } = useTranslation(["content", "common"]);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: () => void | Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      setEditing(false);
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const { confirm, dialog: confirmDialog } = useConfirm();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
      {editing ? (
        <form
          className="flex flex-1 flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) void run(() => onRename(value));
          }}
        >
          <Input
            autoFocus
            required
            aria-label={t("media.manage.newNameFor", { name })}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            className="min-w-32 flex-1"
          />
          <Button type="submit" size="sm" disabled={busy}>
            {t("common:actions.save")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setEditing(false);
              setValue(name);
              setError("");
            }}
          >
            {t("common:actions.cancel")}
          </Button>
        </form>
      ) : (
        <>
          <span className="text-sm font-medium">
            {name}{" "}
            <span className="font-normal text-muted-foreground">({count})</span>
          </span>
          <span className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setEditing(true)}
            >
              <Pencil size={13} aria-hidden="true" /> {t("media.manage.rename")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => {
                void confirm({
                  title: t("media.manage.deleteTitle", { name }),
                  body: confirmDescription,
                  action: t("common:actions.delete"),
                  cancel: t("media.manage.keep"),
                  destructive: true,
                }).then((confirmed) => {
                  if (confirmed) void run(onDelete);
                });
              }}
            >
              <Trash2 size={13} aria-hidden="true" />{" "}
              {t("common:actions.delete")}
            </Button>
          </span>
          {confirmDialog}
        </>
      )}
      {error && <FieldError>{error}</FieldError>}
    </li>
  );
}

export function ManageOrganizationDialog({
  embedded = false,
  folders,
  collections,
  tags,
  csrf,
  open,
  onChanged,
  onClose,
}: {
  embedded?: boolean;
  folders: ContentFolder[];
  collections: ContentCollection[];
  tags: ContentTag[];
  csrf: string;
  open: boolean;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const sections: {
    title: string;
    empty: string;
    rows: {
      id: string;
      name: string;
      count: number;
      rename: (name: string) => Promise<unknown>;
      remove: () => Promise<unknown>;
      confirmText: string;
    }[];
  }[] = [
    {
      title: t("media.manage.foldersTitle"),
      empty: t("media.manage.noFolders"),
      rows: folders.map((folder) => ({
        id: folder.id,
        name: folder.name,
        count: folder.assetCount,
        rename: (name) =>
          api.updateContentFolder(
            folder.id,
            {
              name,
              description: folder.description,
              parentId: folder.parentId,
            },
            csrf,
          ),
        remove: () => api.deleteContentFolder(folder.id, csrf),
        confirmText: t("media.manage.deleteFolderConfirm", {
          name: folder.name,
        }),
      })),
    },
    {
      title: t("media.manage.collectionsTitle"),
      empty: t("media.manage.noCollections"),
      rows: collections.map((collection) => ({
        id: collection.id,
        name: collection.name,
        count: collection.assetCount,
        rename: (name) =>
          api.updateContentCollection(
            collection.id,
            { name, description: collection.description },
            csrf,
          ),
        remove: () => api.deleteContentCollection(collection.id, csrf),
        confirmText: t("media.manage.deleteCollectionConfirm", {
          name: collection.name,
        }),
      })),
    },
    {
      title: t("media.manage.tagsTitle"),
      empty: t("media.manage.noTags"),
      rows: tags.map((tag) => ({
        id: tag.id,
        name: tag.name,
        count: tag.assetCount ?? 0,
        rename: (name) =>
          api.updateContentTag(tag.id, { name, color: tag.color }, csrf),
        remove: () => api.deleteContentTag(tag.id, csrf),
        confirmText: t("media.manage.deleteTagConfirm", {
          name: tag.name,
        }),
      })),
    },
  ];
  return (
    <WorkflowDialog
      embedded={embedded}
      title={t("media.manage.title")}
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <WorkflowContent className="max-h-[85dvh] overflow-y-auto">
        <WorkflowHeader>
          <WorkflowTitle>{t("media.manage.title")}</WorkflowTitle>
          <WorkflowDescription>
            {t("media.manage.description")}
          </WorkflowDescription>
        </WorkflowHeader>
        <div className="grid gap-5">
          {sections.map((section) => (
            <section key={section.title} className="grid gap-2">
              <h3 className="text-sm font-medium">{section.title}</h3>
              {section.rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{section.empty}</p>
              ) : (
                <ul className="grid gap-2">
                  {section.rows.map((row) => (
                    <ManageOrganizerRow
                      key={row.id}
                      name={row.name}
                      count={row.count}
                      confirmDescription={row.confirmText}
                      onRename={async (name) => {
                        await row.rename(name);
                        toast.add({
                          title: "Organization name updated.",
                          type: "success",
                        });
                        onChanged();
                      }}
                      onDelete={async () => {
                        await row.remove();
                        toast.add({
                          title: "Organization item deleted.",
                          type: "success",
                        });
                        onChanged();
                      }}
                    />
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      </WorkflowContent>
    </WorkflowDialog>
  );
}

export function ContentOrganizer({
  permissions,
  csrf,
  folders,
  collections,
  tags,
  assetIds,
  onApplied,
  onCatalogChanged,
  onSelectAll,
  onClear,
  archiveMode,
  onArchive,
  onRestore,
  onDelete,
  organizeRequested = false,
  onOrganizeClosed,
}: {
  /** What the signed-in account may do; each control follows it. */
  permissions: MediaPermissions;
  csrf: string;
  folders: ContentFolder[];
  collections: ContentCollection[];
  tags: ContentTag[];
  assetIds: string[];
  onApplied: () => void;
  onCatalogChanged: () => void;
  onSelectAll: () => void;
  onClear: () => void;
  archiveMode: boolean;
  onArchive: () => void | Promise<void>;
  onRestore: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
  organizeRequested?: boolean;
  onOrganizeClosed?: () => void;
}) {
  const [folderId, setFolderId] = useState("");
  const [tagId, setTagId] = useState("");
  const [collectionId, setCollectionId] = useState("");
  const [creating, setCreating] = useState<OrganizerKind>();
  const [createOpen, setCreateOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const { t } = useTranslation(["content", "common"]);
  const [organizing, setOrganizing] = useState(false);
  const openNativeWorkflow = useOpenNativeWorkflow();
  const createOrganizer = (kind: OrganizerKind) => {
    openNativeWorkflow(
      {
        path: presentationPath("media-organizer-create", kind),
        title: t(organizerCopy[kind].titleKey),
        size: "compact",
      },
      () => {
        setCreating(kind);
        setCreateOpen(true);
      },
    );
  };
  const manageOrganization = () => {
    openNativeWorkflow(
      {
        path: presentationPath("media-organizer-manage"),
        title: t("media.manage.title"),
        size: "full",
      },
      () => setManaging(true),
    );
  };
  const [busy, setBusy] = useState(false);
  const reportError = (cause: unknown) =>
    toast.add({ title: apiErrorMessage(cause), type: "error" });
  const run = async (action: () => void | Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!assetIds.length) return;
    try {
      const [tagAction, selectedTagId] = tagId.split(":");
      const [collectionAction, selectedCollectionId] = collectionId.split(":");
      await api.bulkOrganize(
        {
          assetIds,
          ...(folderId
            ? {
                setFolder: true,
                ...(folderId === "unfiled" ? {} : { folderId }),
              }
            : {}),
          ...(selectedTagId
            ? tagAction === "remove"
              ? { removeTagIds: [selectedTagId] }
              : { addTagIds: [selectedTagId] }
            : {}),
          ...(selectedCollectionId
            ? collectionAction === "remove"
              ? { removeCollectionIds: [selectedCollectionId] }
              : { addCollectionIds: [selectedCollectionId] }
            : {}),
        },
        csrf,
      );
      setFolderId("");
      setTagId("");
      setCollectionId("");
      toast.add({ title: "Selected content organized.", type: "success" });
      setOrganizing(false);
      onApplied();
    } catch (cause) {
      reportError(cause);
    }
  };
  // Renders inline into whatever action cluster the caller places it in: the
  // trigger and selection toolbar belong to the workspace band, while the
  // dialogs are portalled.
  return (
    <>
      {!archiveMode &&
        assetIds.length === 0 &&
        (permissions.createFolders ||
          permissions.createCollections ||
          permissions.createTags) && (
          <ActionMenuButton
            label={t("media.organize.sectionLabel")}
            actions={[
              {
                actions: [
                  ...(permissions.createFolders
                    ? [
                        {
                          id: "folder",
                          label: t("media.organizer.folderTitle"),
                          icon: "folder",
                          onSelect: () => createOrganizer("folder"),
                        },
                      ]
                    : []),
                  ...(permissions.createCollections
                    ? [
                        {
                          id: "collection",
                          label: t("media.organizer.collectionTitle"),
                          icon: "collection",
                          onSelect: () => createOrganizer("collection"),
                        },
                      ]
                    : []),
                  ...(permissions.createTags
                    ? [
                        {
                          id: "tag",
                          label: t("media.organizer.tagTitle"),
                          icon: "tag",
                          onSelect: () => createOrganizer("tag"),
                        },
                      ]
                    : []),
                ],
              },
              {
                actions:
                  folders.length > 0 ||
                  collections.length > 0 ||
                  tags.length > 0
                    ? [
                        {
                          id: "manage",
                          label: t("media.organize.manage"),
                          icon: "rename",
                          onSelect: manageOrganization,
                        },
                      ]
                    : [],
              },
            ]}
          >
            <FolderPlus size={16} aria-hidden="true" />
            {t("media.organize.organize")}
            <ChevronDown size={14} aria-hidden="true" />
          </ActionMenuButton>
        )}
      {assetIds.length > 0 && (
        <div
          className="w-full min-w-0 rounded-lg border border-border bg-card"
          role="toolbar"
          aria-label={t("picker.tray.selectedCount", {
            count: assetIds.length,
          })}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
            <Badge variant="secondary" className="h-auto whitespace-normal">
              {t("picker.tray.selectedCount", { count: assetIds.length })}
            </Badge>
            <span className="flex min-w-0 flex-wrap items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onSelectAll}
              >
                {t("media.organize.selectLoaded")}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onClear}>
                {t("media.organize.clear")}
              </Button>
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-1">
              {!archiveMode && (permissions.organize || permissions.tag) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setOrganizing(true)}
                >
                  <Folder size={15} aria-hidden="true" />{" "}
                  {t("media.organize.organize")}
                </Button>
              )}
              {permissions.archive && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void run(archiveMode ? onRestore : onArchive)}
                >
                  {archiveMode ? (
                    <ArchiveRestore size={15} aria-hidden="true" />
                  ) : (
                    <Archive size={15} aria-hidden="true" />
                  )}
                  {archiveMode
                    ? t("media.organize.restore")
                    : t("media.card.archive")}
                </Button>
              )}
              {archiveMode && permissions.remove && (
                <ActionMenuButton
                  label={t("common:a11y.more")}
                  size="sm"
                  disabled={busy}
                  actions={[
                    {
                      actions: [
                        {
                          id: "delete",
                          label: t("media.action.deletePermanently"),
                          icon: "delete",
                          role: "destructive",
                          onSelect: () => void run(onDelete),
                        },
                      ],
                    },
                  ]}
                >
                  {t("common:a11y.more")} <ChevronDown aria-hidden="true" />
                </ActionMenuButton>
              )}
            </span>
          </div>
        </div>
      )}
      {creating && (
        <CreateOrganizerDialog
          kind={creating}
          csrf={csrf}
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          onOpenChangeComplete={(open) => {
            if (!open) setCreating(undefined);
          }}
          onCreated={onCatalogChanged}
        />
      )}
      <ManageOrganizationDialog
        folders={folders}
        collections={collections}
        tags={tags}
        csrf={csrf}
        open={managing}
        onChanged={onCatalogChanged}
        onClose={() => setManaging(false)}
      />
      <Dialog
        open={organizing || organizeRequested}
        onOpenChange={(open) => {
          if (!open) {
            setOrganizing(false);
            onOrganizeClosed?.();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("media.organize.dialogTitle", {
                count: assetIds.length,
              })}
            </DialogTitle>
            <DialogDescription>
              {t("media.organize.dialogDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            {permissions.organize && (
              <Field>
                <FieldLabel htmlFor="bulk-folder">
                  {t("media.organize.moveToFolder")}
                </FieldLabel>
                <FilterSelect
                  id="bulk-folder"
                  label={t("media.organize.moveToFolder")}
                  value={folderId}
                  onChange={setFolderId}
                  options={[
                    { value: "", label: t("media.organize.leaveFolder") },
                    // Unfiled media is outside every restricted account's
                    // reach, so only the whole library may move media there.
                    ...(permissions.libraryAll
                      ? [
                          {
                            value: "unfiled",
                            label: t("media.organize.moveToUnfiled"),
                          },
                        ]
                      : []),
                    ...uploadFolders(permissions, folders).map((folder) => ({
                      value: folder.id,
                      label: folder.name,
                    })),
                  ]}
                />
              </Field>
            )}
            {permissions.tag && (
              <Field>
                <FieldLabel htmlFor="bulk-tag">
                  {t("media.organize.tagChange")}
                </FieldLabel>
                <FilterSelect
                  id="bulk-tag"
                  label={t("media.organize.tagChange")}
                  value={tagId}
                  onChange={setTagId}
                  options={[
                    { value: "", label: t("media.organize.leaveTags") },
                    // Only the tags this account may apply are offered.
                    ...tags
                      .filter((tag) => tag.assignable !== false)
                      .flatMap((tag) => [
                        {
                          value: `add:${tag.id}`,
                          label: t("media.organize.addTag", {
                            name: tag.name,
                          }),
                        },
                        {
                          value: `remove:${tag.id}`,
                          label: t("media.organize.removeTag", {
                            name: tag.name,
                          }),
                        },
                      ]),
                  ]}
                />
              </Field>
            )}
            {permissions.collect && (
              <Field>
                <FieldLabel htmlFor="bulk-collection">
                  {t("media.organize.collectionChange")}
                </FieldLabel>
                <FilterSelect
                  id="bulk-collection"
                  label={t("media.organize.collectionChange")}
                  value={collectionId}
                  onChange={setCollectionId}
                  options={[
                    {
                      value: "",
                      label: t("media.organize.leaveCollections"),
                    },
                    ...collections.flatMap((collection) => [
                      {
                        value: `add:${collection.id}`,
                        label: t("media.organize.addToCollection", {
                          name: collection.name,
                        }),
                      },
                      {
                        value: `remove:${collection.id}`,
                        label: t("media.organize.removeFromCollection", {
                          name: collection.name,
                        }),
                      },
                    ]),
                  ]}
                />
              </Field>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              onClick={() => {
                setOrganizing(false);
                onOrganizeClosed?.();
              }}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              disabled={!folderId && !tagId && !collectionId}
              onClick={() => void apply()}
            >
              {t("media.organize.apply")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function AssetDetails(props: {
  asset: Asset;
  canManage: boolean;
  csrf: string;
  open: boolean;
  onClose: () => void;
  onDismiss: () => void;
  onRequestClose: () => void;
  onOpenChangeComplete: (open: boolean) => void;
  onChanged: (asset: Asset) => void;
}) {
  // Widgets edit in the Widget editor; an archived Widget only shows its
  // details here, where it can be restored.
  return <MediaAssetDetails {...props} />;
}
export function AssetOrganization({
  asset,
  canManage,
  csrf,
  onChanged,
}: {
  asset: Asset;
  canManage: boolean;
  csrf: string;
  onChanged: (asset: Asset) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const queryClient = useQueryClient();
  const folders = useQuery({
    ...contentQueries.folders(),
  });
  const collections = useQuery({
    ...contentQueries.collections(),
  });
  const tags = useQuery({
    ...contentQueries.tags(),
  });
  const organize = useMutation({
    mutationFn: async (input: Omit<BulkOrganizeInput, "assetIds">) => {
      await api.bulkOrganize({ assetIds: [asset.id], ...input }, csrf);
      return api.asset(asset.id);
    },
    onSuccess: (latest) => {
      toast.add({
        title: t("media.details.organizationUpdated"),
        type: "success",
      });
      onChanged(latest);
      void queryClient.invalidateQueries({ queryKey: contentKeys.folders });
      void queryClient.invalidateQueries({
        queryKey: contentKeys.collections,
      });
      void queryClient.invalidateQueries({ queryKey: contentKeys.tags });
    },
    onError: (error: unknown) => {
      toast.add({
        title: t("media.details.organizationFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
    },
  });
  const assetTagIds = new Set((asset.tags ?? []).map((tag) => tag.id));
  const assetCollectionIds = new Set(asset.collectionIds ?? []);
  if (
    !canManage &&
    !asset.folderId &&
    assetTagIds.size === 0 &&
    assetCollectionIds.size === 0
  )
    return null;
  return (
    <section
      className="grid gap-4"
      aria-label={t("media.details.organization")}
    >
      <h3 className="text-sm font-medium">{t("media.details.organization")}</h3>
      <Field>
        <FieldLabel htmlFor="asset-folder">
          {t("media.details.folder")}
        </FieldLabel>
        <FilterSelect
          id="asset-folder"
          label={t("media.details.folder")}
          value={asset.folderId ?? ""}
          disabled={!canManage || organize.isPending}
          onChange={(value) =>
            organize.mutate({
              setFolder: true,
              ...(value ? { folderId: value } : {}),
            })
          }
          options={[
            { value: "", label: t("media.details.unfiled") },
            ...(folders.data?.map((folder) => ({
              value: folder.id,
              label: folder.name,
            })) ?? []),
          ]}
        />
      </Field>
      <Field>
        <span className="text-sm leading-none font-medium">
          {t("media.details.tags")}
        </span>
        {(tags.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("media.details.noTags")}
          </p>
        ) : (
          <ToggleGroup
            multiple
            aria-label={t("media.details.tags")}
            value={[...assetTagIds]}
            disabled={!canManage || organize.isPending}
            onValueChange={(next) => {
              const nextSet = new Set(next);
              const added = [...nextSet].find((id) => !assetTagIds.has(id));
              const removed = [...assetTagIds].find(
                (id) =>
                  tags.data?.some((tag) => tag.id === id) && !nextSet.has(id),
              );
              if (added) organize.mutate({ addTagIds: [added] });
              else if (removed) organize.mutate({ removeTagIds: [removed] });
            }}
          >
            {tags.data?.map((tag) => (
              <ToggleGroupItem
                key={tag.id}
                value={tag.id}
                aria-label={tag.name}
              >
                <span
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: tag.color }}
                  aria-hidden="true"
                />
                {tag.name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </Field>
      <Field>
        <span className="text-sm leading-none font-medium">
          {t("media.details.collections")}
        </span>
        {(collections.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("media.details.noCollections")}
          </p>
        ) : (
          <ToggleGroup
            multiple
            aria-label={t("media.details.collections")}
            value={[...assetCollectionIds]}
            disabled={!canManage || organize.isPending}
            onValueChange={(next) => {
              const nextSet = new Set(next);
              const added = [...nextSet].find(
                (id) => !assetCollectionIds.has(id),
              );
              const removed = [...assetCollectionIds].find(
                (id) =>
                  collections.data?.some(
                    (collection) => collection.id === id,
                  ) && !nextSet.has(id),
              );
              if (added) organize.mutate({ addCollectionIds: [added] });
              else if (removed)
                organize.mutate({ removeCollectionIds: [removed] });
            }}
          >
            {collections.data?.map((collection) => (
              <ToggleGroupItem
                key={collection.id}
                value={collection.id}
                aria-label={collection.name}
              >
                {collection.name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </Field>
      {organize.isError && (
        <Alert variant="destructive">
          <AlertTitle>{t("media.details.organizeError")}</AlertTitle>
          <AlertDescription>{apiErrorMessage(organize.error)}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

/**
 * The parts of a media asset's details: the fields, the actions, and the
 * archive confirmation. The web Sheet and Drawer, and the native
 * presentation, each arrange the same three parts in their own frame.
 */
export function useMediaAssetDetails({
  asset,
  canManage,
  csrf,
  onRequestClose,
  onChanged,
}: {
  asset: Asset;
  canManage: boolean;
  csrf: string;
  onRequestClose: () => void;
  onChanged: (asset: Asset) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const queryClient = useQueryClient();
  const [name, setName] = useState(asset.name);
  const [description, setDescription] = useState(asset.description);
  const [availableFrom, setAvailableFrom] = useState(() =>
    rfc3339ToLocalDateTime(asset.availableFrom),
  );
  const [expiresAt, setExpiresAt] = useState(() =>
    rfc3339ToLocalDateTime(asset.expiresAt),
  );
  const mutation = useMutation({
    mutationFn: () =>
      api.updateAsset(
        asset.id,
        {
          name,
          description,
          availabilitySet: true,
          ...(availableFrom
            ? { availableFrom: new Date(availableFrom).toISOString() }
            : {}),
          ...(expiresAt
            ? { expiresAt: new Date(expiresAt).toISOString() }
            : {}),
        },
        csrf,
      ),
    onSuccess: (saved) => {
      toast.add({ title: t("media.details.saved"), type: "success" });
      onChanged(saved);
    },
    onError: (error: unknown) => {
      toast.add({
        title: t("media.details.saveFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
    },
  });
  const { confirm, dialog: archiveConfirmation } = useConfirm();
  const details = (
    <div className="grid gap-4">
      {asset.thumbnailUrl && (
        <AspectRatio
          ratio={16 / 9}
          className="overflow-hidden rounded-xl border border-border"
        >
          <img
            className="size-full object-cover"
            src={asset.thumbnailUrl}
            alt=""
            draggable={false}
          />
        </AspectRatio>
      )}
      <Field>
        <FieldLabel htmlFor="asset-name">
          {t("media.details.nameField")}
        </FieldLabel>
        <Input
          id="asset-name"
          value={name}
          disabled={!canManage}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="asset-available-from">
            {t("media.details.availableFrom")}
          </FieldLabel>
          <DateTimeInput
            id="asset-available-from"
            aria-label={t("media.details.availableFrom")}
            timeLabel={t("media.details.availableFromTime")}
            value={availableFrom}
            disabled={!canManage}
            onChange={setAvailableFrom}
          />
          <p className="text-sm text-muted-foreground">
            {t("media.details.availableHint")}
          </p>
        </Field>
        <Field>
          <FieldLabel htmlFor="asset-expires-at">
            {t("media.details.expiresAt")}
          </FieldLabel>
          <DateTimeInput
            id="asset-expires-at"
            aria-label={t("media.details.expiresAt")}
            timeLabel={t("media.details.expiresAtTime")}
            value={expiresAt}
            disabled={!canManage}
            onChange={setExpiresAt}
          />
          <p className="text-sm text-muted-foreground">
            {t("media.details.expiresHint")}
          </p>
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="asset-description">
          {t("media.details.descriptionField")}
        </FieldLabel>
        <Textarea
          id="asset-description"
          value={description}
          disabled={!canManage}
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>
      <AssetOrganization
        asset={asset}
        canManage={canManage}
        csrf={csrf}
        onChanged={onChanged}
      />
      <dl className="grid gap-2 text-sm">
        <div className="flex flex-wrap justify-between gap-2">
          <dt className="text-muted-foreground">
            {t("media.details.statusField")}
          </dt>
          <dd className="font-medium">
            {statusLabel(asset.processingStatus, t)}
          </dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <dt className="text-muted-foreground">
            {t("media.details.originalFile")}
          </dt>
          <dd className="font-medium">{asset.originalFilename}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <dt className="text-muted-foreground">
            {t("media.details.detectedType")}
          </dt>
          <dd className="font-medium">{asset.detectedMimeType}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          {/* i18n-ignore: hash algorithm name stays English */}
          <dt className="text-muted-foreground">SHA-256</dt>
          <dd className="font-mono text-xs break-all">{asset.sha256}</dd>
        </div>
      </dl>
      <UsedByPanel
        emptyMessage={t("media.details.noUsage")}
        groups={[
          {
            label: t("media.details.playlistsGroup"),
            items: asset.playlistsUsing ?? [],
            to: (playlistId) => `/playlists/${playlistId}`,
          },
          {
            label: t("media.details.layoutsGroup"),
            items: (asset.layoutUsage ?? []).map((usage) => ({
              id: usage.id,
              name: usage.name,
              hint: usage.published
                ? t("media.details.publishedHint")
                : t("media.details.draftHint"),
            })),
            to: (layoutId) => `/layouts/${layoutId}`,
          },
        ]}
      />
      {asset.errorMessage && (
        <Alert variant="destructive">
          <AlertDescription>{asset.errorMessage}</AlertDescription>
        </Alert>
      )}
    </div>
  );
  const archive = async () => {
    const confirmed = await confirm({
      title: t("media.archiveDialog.title", { name: asset.name }),
      body: t("media.archiveDialog.description"),
      action: t("media.archiveDialog.moveToArchive"),
    });
    if (!confirmed) return;
    try {
      await api.archiveAssets([asset.id], csrf);
    } catch (error: unknown) {
      toast.add({
        title: t("media.errors.archiveFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
      return;
    }
    toast.add({ title: t("media.archiveDialog.archived"), type: "success" });
    void queryClient.invalidateQueries({ queryKey: contentKeys.assets });
    onRequestClose();
  };
  const actions = canManage && (
    <>
      <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
        {mutation.isPending && <Spinner aria-hidden="true" />}
        {t("common:actions.saveChanges")}
      </Button>
      {asset.processingStatus === "failed" && (
        <Button
          variant="outline"
          onClick={() =>
            void api.retryAsset(asset.id, csrf).then(
              (next) => {
                toast.add({
                  title: t("media.details.retryStarted"),
                  type: "success",
                });
                onChanged(next);
              },
              (error: unknown) => {
                toast.add({
                  title: t("media.details.retryFailed"),
                  description: apiErrorMessage(error),
                  type: "error",
                });
              },
            )
          }
        >
          {t("media.details.retryProcessing")}
        </Button>
      )}
      <Button variant="outline" onClick={() => void archive()}>
        <Archive size={15} aria-hidden="true" />{" "}
        {t("media.details.archiveAsset")}
      </Button>
    </>
  );
  return { details, actions, archiveConfirmation };
}

function MediaAssetDetails({
  asset,
  canManage,
  csrf,
  open,
  onRequestClose,
  onOpenChangeComplete,
  onChanged,
}: {
  asset: Asset;
  canManage: boolean;
  csrf: string;
  open: boolean;
  onRequestClose: () => void;
  onOpenChangeComplete: (open: boolean) => void;
  onChanged: (asset: Asset) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const { details, actions, archiveConfirmation } = useMediaAssetDetails({
    asset,
    canManage,
    csrf,
    onRequestClose,
    onChanged,
  });
  const phone = usePhoneLayout();
  const header = !phone ? (
    <SheetHeader>
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t("media.details.eyebrow")}
      </p>
      <SheetTitle>{asset.name}</SheetTitle>
    </SheetHeader>
  ) : (
    <DrawerHeader>
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t("media.details.eyebrow")}
      </p>
      <DrawerTitle>{asset.name}</DrawerTitle>
      <DrawerDescription className="sr-only">
        {t("media.details.detailsFor", { name: asset.name })}
      </DrawerDescription>
    </DrawerHeader>
  );
  const onOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) onRequestClose();
  };

  return !phone ? (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <SheetContent
        side="right"
        aria-label={t("media.details.detailsFor", { name: asset.name })}
        className="overflow-y-auto"
      >
        {header}
        <div className="grid gap-4 px-4">{details}</div>
        {actions && (
          <SheetFooter className="flex-col items-stretch gap-2">
            {actions}
          </SheetFooter>
        )}
        {archiveConfirmation}
      </SheetContent>
    </Sheet>
  ) : (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
      showSwipeHandle
    >
      <DrawerContent
        aria-label={t("media.details.detailsFor", { name: asset.name })}
        className="max-h-[calc(100dvh-2rem)]"
      >
        {header}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {details}
        </div>
        {actions && (
          <DrawerFooter className="border-t border-border">
            {actions}
          </DrawerFooter>
        )}
        {archiveConfirmation}
      </DrawerContent>
    </Drawer>
  );
}
