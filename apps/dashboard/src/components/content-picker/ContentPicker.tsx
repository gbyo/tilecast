import { contentKeys, contentQueries } from "../../data/content";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { AlertCircle, LibraryBig, Plus, SearchX, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import type { Asset, WidgetProvider } from "../../api/types";
import { useAuth } from "@/auth/AuthProvider";
import { apiErrorMessage } from "../../i18n";
import {
  presentationPath,
  useNativePresentationResultsAvailable,
  useOpenNativePresentationForResult,
} from "../../native-presentation/openNativePresentation";
import {
  useNativePresentation,
  usePresentationChrome,
} from "../../native-presentation/presentationContext";
import {
  ContentLibraryGrid,
  ContentLibraryList,
  ContentLibraryLoading,
} from "./ContentLibraryGrid";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  ContentPickerToolbar,
  type ContentPickerFilter,
} from "./ContentPickerToolbar";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Spinner } from "../ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { useUploadCloseGuard } from "./MediaUploadDialog";
import { MediaUploadPanel } from "./MediaUploadPanel";
import { SelectedContentTray } from "./SelectedContentTray";
import {
  contentPickerInput,
  resolveContentSelection,
  type ContentPickerInput,
} from "./contentPickerSelection";
import { SelectionUnavailableError } from "./playlistPickerSelection";

export type ContentPickerResult = {
  failures: { id: string; name: string; message: string }[];
};

export type ContentPickerProps = {
  open: boolean;
  mode: "single" | "multiple";
  csrf: string;
  allowedTypes?: Array<"image" | "video" | "widget">;
  allowedProviders?: WidgetProvider[];
  disabledItemIds?: string[];
  selectedIds?: string[];
  confirmLabel?: string;
  /** Overrides the dialog heading so a scoped picker can say what it is scoped to. */
  title?: string;
  description?: string;
  onConfirm: (items: Asset[]) => Promise<void | ContentPickerResult> | void;
  onClose: () => void;
  onCloseComplete?: () => void;
  /**
   * Leaves the picker to build a new Widget. The caller owns the round trip,
   * because only it knows where the author should land afterwards; the create
   * action is hidden when no caller provides one.
   */
  onCreateWidget?: () => void;
  /**
   * The caller only takes the selection: onConfirm closes the picker and
   * reports no failures. In the iOS app such a picker opens as a native
   * sheet that returns the selection.
   */
  selectionOnly?: boolean;
};

type SurfaceProps = Omit<ContentPickerProps, "selectionOnly"> & {
  /** Shown in a native presentation, under native chrome. */
  embedded?: boolean;
  /** A message from an earlier native session, shown with the selection. */
  notice?: string;
};

// Stable defaults: an inline `= []` is a new array on every render.
const DEFAULT_ALLOWED_TYPES: Array<"image" | "video" | "widget"> = [
  "image",
  "video",
  "widget",
];
const NO_IDS: string[] = [];

function ContentPickerSurface({
  embedded = false,
  notice,
  open,
  mode,
  csrf,
  allowedTypes = DEFAULT_ALLOWED_TYPES,
  allowedProviders,
  disabledItemIds = NO_IDS,
  selectedIds = NO_IDS,
  confirmLabel,
  title,
  description,
  onConfirm,
  onClose,
  onCloseComplete,
  onCreateWidget,
}: SurfaceProps) {
  const { t } = useTranslation(["content", "common"]);
  const queryClient = useQueryClient();
  const resolvedConfirmLabel = confirmLabel ?? t("picker.dialog.addContent");
  const resolvedTitle = title ?? t("picker.dialog.chooseContent");
  const resolvedDescription =
    description ?? t("picker.dialog.chooseDescription");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ContentPickerFilter>("all");
  const [folderFilter, setFolderFilter] = useState("");
  const [collectionFilter, setCollectionFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [sort, setSort] = useState("updated");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [selected, setSelected] = useState<Map<string, Asset>>(new Map());
  const [created, setCreated] = useState<Map<string, Asset>>(new Map());
  const [highlighted, setHighlighted] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<"library" | "upload">("library");
  const initialIds = useRef(new Set<string>());
  const deselected = useRef(new Set<string>());
  const seen = useRef(new Set<string>());
  const wasOpen = useRef(false);
  const uploads = useUploadCloseGuard();
  const [uploadsActive, setUploadsActive] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failures, setFailures] = useState<ContentPickerResult["failures"]>([]);
  const folders = useQuery({
    ...contentQueries.folders(),
    enabled: open,
  });
  const collections = useQuery({
    ...contentQueries.collections(),
    enabled: open,
  });
  const tags = useQuery({
    ...contentQueries.tags(),
    enabled: open,
  });
  // Selection and newly uploaded assets belong to one picker session. The
  // dialog stays mounted between openings, so reset session-only state when it
  // transitions closed -> open while preserving browsing preferences.
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opening) return;
    initialIds.current = new Set(selectedIds);
    deselected.current.clear();
    setTab("library");
    setSelected(new Map());
    setCreated(new Map());
    setHighlighted(new Set());
    seen.current.clear();
    setFailures([]);
  }, [open, selectedIds]);
  // Narrow the request to what the caller accepts. Without this an "All" page of 48
  // mixed items can be filtered down to a handful client-side, so a widgets-only picker
  // looks nearly empty while the library scrolls on.
  const scopeType = [...allowedTypes].sort().join(",");
  const defaultType =
    scopeType === "widget"
      ? "widget"
      : scopeType === "image"
        ? "image"
        : scopeType === "video"
          ? "video"
          : scopeType === "image,video"
            ? "media"
            : "";
  const params = new URLSearchParams({
    pageSize: "48",
    sort,
  });
  if (search) params.set("search", search);
  if (filter === "all" && defaultType) params.set("type", defaultType);
  if (["image", "video", "widget"].includes(filter)) params.set("type", filter);
  if (filter === "website" || filter === "youtube") {
    params.set("type", "widget");
    params.set("provider", filter);
  }
  if (folderFilter) params.set("folderId", folderFilter);
  if (collectionFilter) params.set("collectionId", collectionFilter);
  if (tagFilter) params.set("tagId", tagFilter);
  const library = useInfiniteQuery(contentQueries.assetPages(params));

  const loaded = useMemo(
    () => library.data?.pages.flatMap((page) => page.items) ?? [],
    [library.data],
  );
  useEffect(() => {
    if (!open || initialIds.current.size === 0) return;
    setSelected((current) => {
      const next = new Map(current);
      for (const asset of loaded) {
        if (
          initialIds.current.has(asset.id) &&
          !deselected.current.has(asset.id)
        ) {
          next.set(asset.id, asset);
        }
        if (mode === "single" && next.size > 0) break;
      }
      return next;
    });
  }, [loaded, mode, open]);
  // The upload panel follows each new asset until processing settles and
  // reports every change here. A new upload joins the selection at once; later
  // reports refresh it in place so it becomes confirmable when ready.
  const trackUpload = (asset: Asset) => {
    const first = !seen.current.has(asset.id);
    seen.current.add(asset.id);
    setCreated((current) => new Map(current).set(asset.id, asset));
    if (first) {
      setHighlighted((current) => new Set(current).add(asset.id));
      setSelected((current) =>
        mode === "single"
          ? new Map([[asset.id, asset]])
          : new Map([...current, [asset.id, asset]]),
      );
    } else {
      setSelected((current) => {
        if (!current.has(asset.id)) return current;
        const next = new Map(current);
        // A failed upload can never be confirmed, so it leaves the selection
        // instead of holding the confirm action disabled.
        if (asset.processingStatus === "failed") next.delete(asset.id);
        else next.set(asset.id, asset);
        return next;
      });
    }
    if (first || asset.processingStatus === "ready") {
      void queryClient.invalidateQueries({ queryKey: contentKeys.assets });
    }
  };
  const allowed = new Set(allowedTypes);
  const providers = allowedProviders ? new Set(allowedProviders) : undefined;
  const combined = [...created.values(), ...loaded].filter(
    (asset, index, values) =>
      values.findIndex((candidate) => candidate.id === asset.id) === index &&
      allowed.has(asset.type) &&
      (asset.type !== "widget" ||
        !providers ||
        (asset.widget != null && providers.has(asset.widget.provider))),
  );
  const disabled = new Set(disabledItemIds);
  const chosen = [...selected.values()];
  const selectionPreparing =
    uploadsActive || chosen.some((asset) => asset.processingStatus !== "ready");
  const canUpload = allowed.has("image") || allowed.has("video");
  const filtered =
    search !== "" ||
    filter !== "all" ||
    folderFilter !== "" ||
    collectionFilter !== "" ||
    tagFilter !== "";
  const clearFilters = () => {
    setSearch("");
    setFilter("all");
    setFolderFilter("");
    setCollectionFilter("");
    setTagFilter("");
  };
  const close = () => uploads.guard(onClose);
  const toggle = (asset: Asset) => {
    setFailures([]);
    // The bookkeeping runs here, not in the state updater, which React may
    // call more than once.
    const selectedNow = selected.has(asset.id);
    if (mode === "single" && !selectedNow) {
      for (const id of initialIds.current) {
        if (id !== asset.id) deselected.current.add(id);
      }
      for (const id of selected.keys()) deselected.current.add(id);
    }
    if (selectedNow) deselected.current.add(asset.id);
    else deselected.current.delete(asset.id);
    const next =
      mode === "single" ? new Map<string, Asset>() : new Map(selected);
    if (selectedNow) next.delete(asset.id);
    else next.set(asset.id, asset);
    setSelected(next);
  };
  const confirm = async () => {
    setConfirming(true);
    setFailures([]);
    try {
      const result = await onConfirm(chosen);
      if (result?.failures?.length) {
        setFailures(result.failures);
        const failed = new Set(result.failures.map((failure) => failure.id));
        for (const asset of chosen) {
          if (!failed.has(asset.id)) deselected.current.add(asset.id);
        }
        setSelected(
          (current) => new Map([...current].filter(([id]) => failed.has(id))),
        );
      }
    } catch (error) {
      setFailures([
        {
          id: "picker",
          name: t("picker.errors.selectionName"),
          message:
            error instanceof Error
              ? apiErrorMessage(error)
              : t("picker.errors.addError"),
        },
      ]);
    } finally {
      setConfirming(false);
    }
  };
  const libraryProps = {
    items: combined,
    selectedIds: new Set(selected.keys()),
    disabledIds: disabled,
    highlightedIds: highlighted,
    onToggle: toggle,
  };
  const confirmText =
    chosen.length > 0
      ? t("picker.footer.confirmWithCount", {
          label: resolvedConfirmLabel,
          count: chosen.length,
        })
      : resolvedConfirmLabel;
  const canConfirm = chosen.length > 0 && !selectionPreparing && !confirming;
  const shownFailures = notice
    ? [
        {
          id: "native",
          name: t("picker.errors.selectionName"),
          message: notice,
        },
        ...failures,
      ]
    : failures;
  const tabs = (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(value as "library" | "upload")}
      className="min-h-0 flex-1 gap-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 sm:flex-nowrap sm:gap-3 sm:px-6">
        <TabsList variant="line" className="min-w-0">
          <TabsTrigger value="library">
            <LibraryBig aria-hidden="true" />
            {t("picker.tabs.library")}
          </TabsTrigger>
          {canUpload && (
            <TabsTrigger value="upload">
              <Upload aria-hidden="true" />
              {t("picker.tabs.upload")}
            </TabsTrigger>
          )}
        </TabsList>
        {allowed.has("widget") && onCreateWidget && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onCreateWidget}
          >
            <Plus aria-hidden="true" />
            {t("picker.dialog.createWidget")}
          </Button>
        )}
      </div>
      <TabsContent
        value="library"
        className="flex min-h-0 flex-1 flex-col data-hidden:hidden"
      >
        <div className="border-b px-4 py-3 sm:px-6">
          <ContentPickerToolbar
            search={search}
            filter={filter}
            allowedTypes={allowedTypes}
            sort={sort}
            view={view}
            folders={folders.data ?? []}
            collections={collections.data ?? []}
            tags={tags.data ?? []}
            folderFilter={folderFilter}
            collectionFilter={collectionFilter}
            tagFilter={tagFilter}
            onSearch={setSearch}
            onFilter={setFilter}
            onFolderFilter={setFolderFilter}
            onCollectionFilter={setCollectionFilter}
            onTagFilter={setTagFilter}
            onSort={setSort}
            onView={setView}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          {library.isLoading ? (
            <ContentLibraryLoading view={view} />
          ) : library.isError ? (
            <Alert variant="destructive">
              <AlertCircle aria-hidden="true" />
              <AlertTitle>{t("picker.library.loadError")}</AlertTitle>
              <AlertDescription>
                {t("picker.library.loadErrorHint")}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void library.refetch()}
                >
                  {t("picker.errors.tryAgain")}
                </Button>
              </AlertAction>
            </Alert>
          ) : combined.length === 0 ? (
            <Empty className="h-full">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SearchX aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>
                  {filtered
                    ? t("picker.library.noMatch")
                    : t("picker.library.emptyTitle")}
                </EmptyTitle>
                <EmptyDescription>
                  {filtered
                    ? t("picker.library.noMatchClearHint")
                    : canUpload
                      ? t("picker.library.emptyUploadHint")
                      : t("picker.library.emptyWidgetHint")}
                </EmptyDescription>
              </EmptyHeader>
              {(filtered || canUpload) && (
                <EmptyContent className="flex-row justify-center">
                  {filtered && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={clearFilters}
                    >
                      {t("picker.library.clearFilters")}
                    </Button>
                  )}
                  {canUpload && (
                    <Button type="button" onClick={() => setTab("upload")}>
                      <Upload aria-hidden="true" />
                      {t("picker.upload.uploadMedia")}
                    </Button>
                  )}
                </EmptyContent>
              )}
            </Empty>
          ) : (
            <div className="grid gap-6">
              {view === "grid" ? (
                <ContentLibraryGrid {...libraryProps} />
              ) : (
                <ContentLibraryList {...libraryProps} />
              )}
              {library.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  className="justify-self-center"
                  disabled={library.isFetchingNextPage}
                  onClick={() => void library.fetchNextPage()}
                >
                  {library.isFetchingNextPage && <Spinner aria-hidden="true" />}
                  {t("picker.library.loadMore")}
                </Button>
              )}
            </div>
          )}
        </div>
      </TabsContent>
      {canUpload && (
        // Kept mounted so switching back to the library never drops an
        // upload that is still transferring or processing.
        <TabsContent
          value="upload"
          keepMounted
          className="min-h-0 flex-1 overflow-y-auto px-4 py-4 data-hidden:hidden sm:px-6"
        >
          <MediaUploadPanel
            csrf={csrf}
            onAsset={trackUpload}
            onActiveChange={(active) => {
              setUploadsActive(active);
              uploads.setActive(active);
            }}
          />
          {created.size > 0 && (
            <p className="mt-4 text-sm text-muted-foreground">
              <Trans
                i18nKey="picker.upload.newUploadsHint"
                ns="content"
                components={{
                  libraryLink: (
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto p-0"
                      onClick={() => setTab("library")}
                    />
                  ),
                }}
              />
            </p>
          )}
        </TabsContent>
      )}
    </Tabs>
  );
  const failureAlert = shownFailures.length > 0 && (
    <div className="px-4 pb-3 sm:px-6">
      <Alert variant="destructive">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>{t("picker.errors.addFailed")}</AlertTitle>
        <AlertDescription>
          <ul className="list-disc pl-4">
            {shownFailures.map((failure) => (
              <li key={failure.id}>
                <b>{failure.name}:</b> {failure.message}
              </li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    </div>
  );
  const tray = (
    <SelectedContentTray
      items={chosen}
      preparing={selectionPreparing}
      onRemove={(id) => {
        deselected.current.add(id);
        setSelected(
          (current) => new Map([...current].filter(([key]) => key !== id)),
        );
      }}
      onClear={() => {
        for (const id of initialIds.current) deselected.current.add(id);
        for (const id of selected.keys()) deselected.current.add(id);
        setSelected(new Map());
      }}
    />
  );
  if (embedded) {
    return (
      <div className="flex h-svh min-h-0 flex-col">
        {uploads.dialog}
        <EmbeddedChrome
          title={resolvedTitle}
          confirmLabel={confirmText}
          canConfirm={canConfirm}
          busy={confirming}
          dismissible={!uploadsActive && !confirming}
          onConfirm={() => void confirm()}
          onCancel={close}
        />
        <header className="px-4 pt-3 pb-2">
          <h1 className="sr-only">{resolvedTitle}</h1>
          <p className="text-sm text-muted-foreground">{resolvedDescription}</p>
        </header>
        {tabs}
        {failureAlert}
        <footer className="border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {tray}
        </footer>
      </div>
    );
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) close();
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onCloseComplete?.();
      }}
    >
      {uploads.dialog}
      <DialogContent className="flex h-[min(54rem,calc(100dvh-2rem))] w-[min(74rem,calc(100vw-2rem))] max-w-none flex-col gap-0 overflow-hidden p-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-screen max-sm:rounded-none sm:max-w-none">
        <DialogHeader className="gap-1 px-4 pt-4 pb-3 pr-14 sm:px-6 sm:pt-5">
          <DialogTitle className="text-base">{resolvedTitle}</DialogTitle>
          <DialogDescription>{resolvedDescription}</DialogDescription>
        </DialogHeader>
        {tabs}
        {failureAlert}
        <DialogFooter className="m-0 gap-3 rounded-none border-t px-4 py-3 sm:items-center sm:justify-between sm:px-6">
          {tray}
          <div className="flex shrink-0 items-center justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              disabled={!canConfirm}
              onClick={() => void confirm()}
            >
              {confirming && <Spinner aria-hidden="true" />}
              {confirmText}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const CONFIRM = "confirm";

function EmbeddedChrome({
  title,
  confirmLabel,
  canConfirm,
  busy,
  dismissible,
  onConfirm,
  onCancel,
}: {
  title: string;
  confirmLabel: string;
  canConfirm: boolean;
  busy: boolean;
  dismissible: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("common");
  usePresentationChrome(
    {
      header: {
        title,
        navigation: "cancel",
        navigationLabel: t("actions.cancel"),
        actions: [
          {
            id: CONFIRM,
            role: "primary",
            label: confirmLabel,
            icon: "media",
            disabled: !canConfirm,
            busy,
          },
        ],
      },
      size: "full",
      // While an upload runs, Cancel comes back here and asks first.
      dismissible,
    },
    (actionId) => {
      if (actionId === CONFIRM) onConfirm();
      else if (actionId === "cancel") onCancel();
    },
  );
  return null;
}

/** web: the dialog. native: a native sheet shows the picker. resolving: the
 * sheet returned a selection that is loading. */
type Frame = "web" | "native" | "resolving";

/**
 * Chooses library content or uploads new media. In the iOS app, a caller
 * that sets selectionOnly gets a native sheet that returns the selection; the
 * main page reloads each asset before it hands them to onConfirm. A caller
 * that keeps the picker open to report failures keeps the web dialog, which
 * is also the browser path.
 */
export function ContentPicker({
  selectionOnly = false,
  ...props
}: ContentPickerProps) {
  const { t } = useTranslation(["content", "common"]);
  const client = useQueryClient();
  const resultsAvailable = useNativePresentationResultsAvailable();
  const openForResult = useOpenNativePresentationForResult();
  const { open, onCloseComplete } = props;
  const [frame, setFrame] = useState<Frame>("web");
  const [nativeEnded, setNativeEnded] = useState(false);
  const [notice, setNotice] = useState("");
  const [wasOpen, setWasOpen] = useState(false);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setNotice("");
      setNativeEnded(false);
      setFrame(resultsAvailable && selectionOnly ? "native" : "web");
    }
  }
  const allowedTypes = props.allowedTypes ?? DEFAULT_ALLOWED_TYPES;
  const input: ContentPickerInput = {
    mode: props.mode,
    allowedTypes: [...allowedTypes],
    ...(props.allowedProviders
      ? { allowedProviders: [...props.allowedProviders] }
      : {}),
    ...(props.selectedIds?.length ? { selectedIds: props.selectedIds } : {}),
    ...(props.disabledItemIds?.length
      ? { disabledItemIds: props.disabledItemIds }
      : {}),
    ...(props.title ? { title: props.title } : {}),
    ...(props.description ? { description: props.description } : {}),
    ...(props.confirmLabel ? { confirmLabel: props.confirmLabel } : {}),
    ...(props.onCreateWidget && allowedTypes.includes("widget")
      ? { createWidget: true }
      : {}),
  };
  // What the next native session needs, read when it starts and when it
  // ends, so a re-render does not open a second sheet.
  const session = useRef({ input, props, client, openForResult, t });
  useEffect(() => {
    session.current = { input, props, client, openForResult, t };
  });
  const nativeRequest = open && frame === "native";
  useEffect(() => {
    if (!nativeRequest) return;
    let current = true;
    const { input, props, openForResult, t } = session.current;
    // Not read-only: the sheet can upload media, so the main page refetches
    // when it ends.
    void openForResult({
      path: presentationPath("content-picker"),
      title: props.title ?? t("picker.dialog.chooseContent"),
      size: "full",
      result: "content-selection",
      input,
    }).then(async (outcome) => {
      if (!current) return;
      const { props } = session.current;
      if (outcome.status === "unavailable") {
        setFrame("web");
        return;
      }
      if (outcome.status !== "completed") {
        setNativeEnded(true);
        props.onClose();
        return;
      }
      if (outcome.value.kind === "create-widget") {
        setNativeEnded(true);
        if (props.onCreateWidget) props.onCreateWidget();
        else props.onClose();
        return;
      }
      setFrame("resolving");
      try {
        const assets = await resolveContentSelection(
          session.current.client,
          outcome.value,
          {
            mode: input.mode,
            allowedTypes: input.allowedTypes,
            allowedProviders: input.allowedProviders,
            disabledItemIds: input.disabledItemIds ?? [],
          },
        );
        if (!current) return;
        setNativeEnded(true);
        await session.current.props.onConfirm(assets);
      } catch (error) {
        if (!current) return;
        // An asset is gone or no longer offerable: say so in the picker
        // instead of adding nothing without a word.
        setNotice(
          error instanceof SelectionUnavailableError
            ? session.current.t("picker.errors.selectionUnavailable")
            : apiErrorMessage(error),
        );
        setNativeEnded(false);
        setFrame("web");
      }
    });
    return () => {
      current = false;
    };
  }, [nativeRequest]);

  // The web dialog reports its own close completion. A native sheet is
  // already gone when the caller closes the picker.
  useEffect(() => {
    if (!open && nativeEnded) {
      setNativeEnded(false);
      onCloseComplete?.();
    }
  }, [open, nativeEnded, onCloseComplete]);

  return (
    <ContentPickerSurface
      {...props}
      open={open && frame === "web"}
      notice={notice || undefined}
    />
  );
}

/**
 * The content picker in a native sheet. It returns the selection to the main
 * page, which reloads and applies it. Uploads made here go to the library as
 * they would from the web dialog.
 */
export function ContentPickerPresentation() {
  const { t } = useTranslation(["content", "common"]);
  const presentation = useNativePresentation();
  const auth = useAuth();
  const parsed = contentPickerInput.safeParse(presentation?.input ?? null);
  // Input is untrusted: the route also opens without one, from a link.
  if (
    !presentation ||
    presentation.resultType !== "content-selection" ||
    !parsed.success
  ) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertDescription>
            {t("picker.errors.pickerUnavailable")}
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  const input = parsed.data;
  const refused = () => {
    throw new Error(t("picker.errors.selectionNotReturned"));
  };
  return (
    <ContentPickerSurface
      embedded
      open
      mode={input.mode}
      csrf={auth.status?.csrfToken ?? ""}
      allowedTypes={input.allowedTypes}
      allowedProviders={input.allowedProviders}
      selectedIds={input.selectedIds}
      disabledItemIds={input.disabledItemIds}
      title={input.title}
      description={input.description}
      confirmLabel={input.confirmLabel}
      onConfirm={async (items) => {
        const accepted = await presentation.complete("content-selection", {
          kind: "assets",
          ids: items.map((item) => item.id),
        });
        // An accepted result ends the sheet. A refused one leaves it open,
        // so the person can try again or cancel.
        if (!accepted) refused();
      }}
      onClose={() => presentation.close()}
      onCreateWidget={
        input.createWidget
          ? () =>
              void presentation
                .complete("content-selection", { kind: "create-widget" })
                .then((accepted) => {
                  if (!accepted) presentation.close();
                })
          : undefined
      }
    />
  );
}
