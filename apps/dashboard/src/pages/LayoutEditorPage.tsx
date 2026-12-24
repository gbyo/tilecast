import { newUuid } from "../lib/uuid";
import { contentQueries } from "../data/content";
import { isAppleControlClick } from "../lib/pointer";
import { cn } from "cn";
import { useSaveAsTemplate } from "../components/layout-templates/useSaveAsTemplate";
import { layoutKeys, layoutQueries } from "../data/layouts";
import { ContentPicker, PlaylistPicker } from "../components/content-picker";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "../components/ui/alert";
import { Button, buttonVariants } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { Toggle } from "../components/ui/toggle";
import { EditorSaveStatus } from "../components/studio/EditorSaveStatus";
import {
  EditorHeaderPortal,
  useEditorHeaderRename,
} from "../components/studio/EditorHeaderSlots";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "../components/ui/command";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../components/ui/context-menu";
import { ButtonGroup, ButtonGroupText } from "../components/ui/button-group";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../components/ui/empty";
import { Input } from "../components/ui/input";
import { Field, FieldLabel } from "../components/ui/field";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Kbd } from "../components/ui/kbd";
import { Separator } from "../components/ui/separator";
import { Skeleton } from "../components/ui/skeleton";
import { Spinner } from "../components/ui/spinner";
import {
  Menubar,
  MenubarCheckboxItem,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from "../components/ui/menubar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "../components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { useDesktopLayout } from "../hooks/use-desktop-layout";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import { useNarrowHeader } from "../components/content/widget-editor/header/useNarrowHeader";
import {
  isEditorCommandShortcutTarget,
  isInteractiveShortcutTarget,
} from "../lib/keyboard";
import { localDateInputValue } from "../lib/dateTime";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { CanvasInspector } from "../components/layout-editor/CanvasInspector";
import { PlacementInspector } from "../components/layout-editor/PlacementInspector";
import { PageMapDialog } from "../components/layout-editor/PageMapDialog";
import { TapActionFields } from "../components/layout-editor/TapActionFields";
import {
  hasTapActions,
  tapActionLabelKeys,
  tapActionOwner,
  tapKindOf,
} from "../components/layout-editor/tapActions";
import { toast } from "../components/ui/toast";
import { LayoutPlacementView as PlacementView } from "../components/layout-editor/LayoutPlacementView";
import { LayoutSelectionLayer } from "../components/layout-editor/LayoutSelectionLayer";
import {
  copyLayers,
  layerReferences,
  pastedLayers,
  useLayoutClipboard,
  type LayerReference,
} from "../components/layout-editor/layoutClipboard";
import {
  playEntrances,
  staggerEntrances,
} from "../components/layout-editor/layoutEntrances";
import {
  providerOf,
  swapContent,
  swapPicker,
} from "../components/layout-editor/swapContent";
import { VersionHistoryDialog } from "../components/layout-editor/VersionHistoryDialog";
import { LayersPanel } from "../components/layout-editor/LayersPanel";
import { CanvasTextEditor } from "../components/layout-editor/CanvasTextEditor";
import {
  MediaCropEditor,
  MediaCropToolbar,
} from "../components/layout-editor/MediaCropEditor";
import {
  canCrop,
  useMediaCrop,
} from "../components/layout-editor/useMediaCrop";
import { layoutFill } from "@tilecast/player-runtime/layout-effects";
import { canvasUnit } from "../components/layout-editor/layoutPrimitiveStyle";
import {
  boundsOf,
  canRotate,
  coveredBox,
  guidesFor,
  keepOnCanvas,
  moveLayers,
  NO_GUIDES,
  placementsInArea,
  rotationAt,
  snapTargets,
  withDescendants,
  type ResizeHandle,
  type SnapGuides,
} from "../components/layout-editor/placementGeometry";
import { moveBy, resizeBy } from "../components/layout-editor/placementDrag";
import {
  playlistZoneIssue,
  playlistZoneQueryKey,
  usePlaylistZoneIssues,
} from "../components/layout-editor/playlistZoneIssues";
import {
  LayoutCaptureCoordinator,
  LAYOUT_CAPTURE_SETTLE_TIMEOUT_MS,
  layoutPreviewNeedsCapture,
} from "../components/layout-editor/layoutCaptureReadiness";
import {
  recordFields,
  recordSources,
  sourcePreviewQuery,
  widgetUsesSource,
} from "../components/layout-editor/sourceRecords";
import { studioPreviewComponent } from "../content/studioWidgets";
import { previewToDataDocument } from "../content/widgetPreviewResources";
import {
  placementSizeForFrame,
  recommendedFrameForAsset,
  type WidgetFrame,
} from "../content/widgetGeometry";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AppWindow,
  Blocks,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  MonitorCog,
  Square,
  SquareDashed,
  X,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  BoxSelect,
  Circle,
  ClipboardPaste,
  Copy,
  Crop,
  CopyPlus,
  Eye,
  EyeOff,
  Group,
  History,
  Image as ImageIcon,
  Keyboard,
  Layers,
  Lock,
  LockOpen,
  ListVideo,
  Magnet,
  Maximize2,
  Minus,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Redo2,
  Replace,
  RectangleHorizontal,
  Save,
  Scan,
  Settings,
  Trash2,
  TriangleAlert,
  TextCursorInput,
  Type,
  Undo2,
  Waypoints,
  Ungroup,
  ZoomIn,
  ZoomOut,
  LayoutTemplate,
} from "lucide-react";
import {
  type DragEvent as ReactDragEvent,
  Fragment,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useEffectEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useLibraryFonts } from "../fonts/libraryFonts";
import { fontQueries } from "../data/fonts";
import {
  presentationPath,
  useNativePresentationAvailable,
  useOpenNativePresentation,
} from "../native-presentation/openNativePresentation";
import { Link, useNavigate, useParams } from "react-router";
import { api, ApiError } from "../api/client";
import type {
  Asset,
  LayoutDocument,
  LayoutPlacement,
  LayoutPrimitive,
  Playlist,
} from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { UsedByPanel } from "../content/UsedByPanel";
import { apiErrorMessage } from "../i18n";
import { captureLayoutPreview } from "../content/widgetPreviewCapture";
import { hasCapability } from "../auth/capabilities";

// Room the canvas keeps clear of the floating chrome: the dock on the left
// (12px inset + 46px wide) and the zoom bar at the bottom (12px inset + 32px
// tall), each plus a 16px gap. Also the stage padding, so fit and layout agree.
const STAGE_PADDING = { top: 48, right: 48, bottom: 60, left: 74 };
// The stacked layout docks the tools along the top, so only the top is reserved
// and the canvas can use the full width.
const STACKED_STAGE_PADDING = { top: 72, right: 16, bottom: 60, left: 16 };
// Reserve the floating desktop inspector (280px + 12px inset) and 28px
// for the resize target and focus ring, even before a layer is selected.
const DESKTOP_STAGE_PADDING_RIGHT = 320;
const MAX_ZOOM = 4;
const MIN_ZOOM = 0.1;
/** At least this much of the canvas stays inside the viewport while panning. */
const PAN_MARGIN = 80;
const VIEW_ANIMATION_MS = 180;
/** How near an edge comes to a target, on the display, before it snaps. */
const SNAP_REACH_PIXELS = 6;
const NO_ITEMS: LayoutPlacement[] = [];
type Viewport = { zoom: number; panX: number; panY: number };

type SaveState = "saved" | "unsaved" | "saving" | "conflict" | "error";
type LayoutLibrarySection = "widgets" | "media" | "playlists";
type LayoutLibraryItem =
  | { kind: "asset"; createdAt: string; asset: Asset }
  | { kind: "playlist"; createdAt: string; playlist: Playlist };

export function recentLayoutLibraryItems(
  section: LayoutLibrarySection,
  assets: Asset[],
  playlists: Playlist[],
): LayoutLibraryItem[] {
  const matchingAssets = assets
    .filter((asset) =>
      section === "widgets"
        ? asset.type === "widget"
        : section === "media"
          ? asset.type === "image" || asset.type === "video"
          : false,
    )
    .map((asset) => ({
      kind: "asset" as const,
      createdAt: asset.createdAt,
      asset,
    }));
  const matchingPlaylists =
    section === "playlists"
      ? playlists.map((playlist) => ({
          kind: "playlist" as const,
          createdAt: playlist.createdAt,
          playlist,
        }))
      : [];
  return [...matchingAssets, ...matchingPlaylists]
    .sort(
      (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
    )
    .slice(0, 20);
}

const clone = <T,>(value: T): T => structuredClone(value);

export async function flushLatestLayoutDraft(
  read: () => {
    changeVersion: number;
    savedChangeVersion: number;
    revision: number;
    document: LayoutDocument;
  },
  persist: (
    revision: number,
    document: LayoutDocument,
  ) => Promise<{ draftRevision: number }>,
  applied: (changeVersion: number, draftRevision: number) => void,
) {
  while (true) {
    const snapshot = read();
    if (snapshot.savedChangeVersion === snapshot.changeVersion) return;
    // Each save needs the revision the previous one returned, so they run in
    // order.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    const saved = await persist(snapshot.revision, clone(snapshot.document));
    applied(snapshot.changeVersion, saved.draftRevision);
  }
}
/** The draft with the text that is still being typed on the canvas. */
function withTypedText(
  document: LayoutDocument,
  edit: { id: string; text: string } | null,
): LayoutDocument {
  if (!edit) return document;
  const next = clone(document);
  const target = next.placements.find((item) => item.id === edit.id);
  if (target?.primitive) target.primitive.text = edit.text;
  return next;
}
const selectedPlacements = (document: LayoutDocument, selection: Set<string>) =>
  document.placements.filter((item) => selection.has(item.id));

/**
 * Default geometry for anything dropped in from the library: 40% of the canvas, centred
 * on the pointer when there is one, otherwise centred on the canvas. A Widget that declares
 * a recommended frame passes the size that keeps its shape (placementSizeForFrame).
 */
function placementBox(
  canvas: LayoutDocument["canvas"],
  position?: { x: number; y: number },
  size?: { width: number; height: number },
) {
  const width = size?.width ?? canvas.width * 0.4;
  const height = size?.height ?? canvas.height * 0.4;
  return {
    width,
    height,
    x: position
      ? Math.max(0, Math.min(canvas.width - width, position.x - width / 2))
      : (canvas.width - width) / 2,
    y: position
      ? Math.max(0, Math.min(canvas.height - height, position.y - height / 2))
      : (canvas.height - height) / 2,
  };
}

/** `layer` is left at 0; callers stack it against the document they are pushing into. */
export function createContentPlacement(
  asset: Asset,
  canvas: LayoutDocument["canvas"],
  position?: { x: number; y: number },
  /** The Widget's recommended frame, when its definition declares one. */
  frame?: WidgetFrame | null,
): LayoutPlacement {
  const isApp = asset.type === "widget";
  const variantId = isApp
    ? undefined
    : asset.variants
        ?.filter((variant) => variant.playerCompatible)
        .sort((a, b) =>
          a.kind === "playback" ? -1 : b.kind === "playback" ? 1 : 0,
        )[0]?.id;
  return {
    id: newUuid(),
    type: isApp ? "widget" : "asset",
    name: asset.name,
    ...placementBox(
      canvas,
      position,
      isApp && frame ? placementSizeForFrame(frame, canvas) : undefined,
    ),
    layer: 0,
    opacity: 1,
    visible: true,
    locked: false,
    widgetId: isApp ? asset.id : undefined,
    assetId: isApp ? undefined : asset.id,
    variantId,
    playback: !isApp
      ? {
          fit: "contain",
          muted: true,
          loop: true,
          fallback: "hide",
          cornerRadius: 0,
        }
      : undefined,
  };
}

export function createPlaylistZonePlacement(
  playlist: Playlist,
  canvas: LayoutDocument["canvas"],
  position?: { x: number; y: number },
): LayoutPlacement {
  return {
    id: newUuid(),
    type: "playlistZone",
    name: playlist.name,
    ...placementBox(canvas, position),
    layer: 0,
    opacity: 1,
    visible: true,
    locked: false,
    playlistId: playlist.id,
    playback: {
      fit: "contain",
      muted: true,
      loop: true,
      fallback: "background",
      cornerRadius: 0,
    },
  };
}

/** Where a right-click landed: on a placement, or on the empty canvas behind them. */
type LayoutMenuTarget =
  { kind: "placement"; item: LayoutPlacement } | { kind: "canvas" };

type LayoutMenuEntry = {
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  separated?: boolean;
  danger?: boolean;
  submenu?: LayoutMenuEntry[];
  onSelect?: () => void;
};

function LayoutEditorMenuEntries({ items }: { items: LayoutMenuEntry[] }) {
  const visible = items.flatMap((entry) => {
    if (entry.disabled) return [];
    if (!entry.submenu) return [entry];
    const submenu = entry.submenu.filter((child) => !child.disabled);
    return submenu.length ? [{ ...entry, submenu }] : [];
  });
  return (
    <>
      {visible.map((entry, index) => (
        <Fragment key={`${entry.label}-${index}`}>
          {index > 0 && entry.separated && <ContextMenuSeparator />}
          {entry.submenu ? (
            <ContextMenuSub>
              <ContextMenuSubTrigger disabled={entry.disabled}>
                {entry.icon}
                {entry.label}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent aria-label={entry.label}>
                <LayoutEditorMenuEntries items={entry.submenu} />
              </ContextMenuSubContent>
            </ContextMenuSub>
          ) : (
            <ContextMenuItem
              variant={entry.danger ? "destructive" : "default"}
              disabled={entry.disabled}
              onClick={entry.onSelect}
            >
              {entry.icon}
              {entry.label}
            </ContextMenuItem>
          )}
        </Fragment>
      ))}
    </>
  );
}

export type LayoutArrangeMode = "front" | "forward" | "backward" | "back";
export type LayoutAlignMode =
  "left" | "hcenter" | "right" | "top" | "vmiddle" | "bottom";

/**
 * Restacks the document so `layer` is a dense 0..n-1 sequence with the selection moved
 * as one block. Renumbering rather than adding/subtracting keeps repeated "bring
 * forward" presses meaningful even when a document arrives with duplicate layers.
 */
export function arrangePlacements(
  placements: LayoutPlacement[],
  selection: Set<string>,
  mode: LayoutArrangeMode,
) {
  const ordered = [...placements].sort((a, b) => a.layer - b.layer);
  const isSelected = (item: LayoutPlacement) => selection.has(item.id);
  if (mode === "front" || mode === "back") {
    const moving = ordered.filter(isSelected);
    const rest = ordered.filter((item) => !isSelected(item));
    const next = mode === "front" ? [...rest, ...moving] : [...moving, ...rest];
    next.forEach((item, index) => {
      item.layer = index;
    });
    return;
  }
  const swapPast = (at: number, neighbour: number) => {
    const item = ordered[at];
    const other = ordered[neighbour];
    if (!item || !other) return;
    if (!isSelected(item) || isSelected(other)) return;
    ordered[at] = other;
    ordered[neighbour] = item;
  };
  // Walk from the end the selection is heading toward so a block of selected items
  // shuffles past its neighbour intact instead of collapsing onto itself.
  if (mode === "forward")
    for (let index = ordered.length - 2; index >= 0; index -= 1)
      swapPast(index, index + 1);
  else
    for (let index = 1; index < ordered.length; index += 1)
      swapPast(index, index - 1);
  ordered.forEach((item, index) => {
    item.layer = index;
  });
}

/**
 * Moves the named placements by the given offsets, clamped to the canvas, carrying the
 * children of any group by whatever offset its box actually took.
 */
export function offsetPlacements(
  document: LayoutDocument,
  moves: Map<string, { dx: number; dy: number }>,
) {
  const byID = new Map(document.placements.map((item) => [item.id, item]));
  moves.forEach(({ dx, dy }, id) => {
    const item = byID.get(id);
    if (!item) return;
    const before = { x: item.x, y: item.y };
    item.x += dx;
    item.y += dy;
    keepOnCanvas(item, document.canvas);
    const appliedX = item.x - before.x;
    const appliedY = item.y - before.y;
    if (!appliedX && !appliedY) return;
    document.placements.forEach((child) => {
      if (child.groupId !== id) return;
      child.x += appliedX;
      child.y += appliedY;
      keepOnCanvas(child, document.canvas);
    });
  });
}

/**
 * Offsets that align every item to a shared edge or centre line. `box` is the selection's
 * own bounds when several items are selected, or the canvas when only one is.
 */
export function alignOffsets(
  items: LayoutPlacement[],
  box: { left: number; top: number; right: number; bottom: number },
  mode: LayoutAlignMode,
) {
  return new Map(
    items.map((item) => {
      const target =
        mode === "left"
          ? box.left
          : mode === "hcenter"
            ? box.left + (box.right - box.left - item.width) / 2
            : mode === "right"
              ? box.right - item.width
              : mode === "top"
                ? box.top
                : mode === "vmiddle"
                  ? box.top + (box.bottom - box.top - item.height) / 2
                  : box.bottom - item.height;
      const horizontal =
        mode === "left" || mode === "hcenter" || mode === "right";
      return [
        item.id,
        horizontal
          ? { dx: target - item.x, dy: 0 }
          : { dx: 0, dy: target - item.y },
      ] as const;
    }),
  );
}

/** Offsets that spread the middle items so every centre-to-centre gap is equal. */
export function distributeOffsets(
  items: LayoutPlacement[],
  axis: "horizontal" | "vertical",
) {
  const centerOf = (item: LayoutPlacement) =>
    axis === "horizontal" ? item.x + item.width / 2 : item.y + item.height / 2;
  const sorted = [...items].sort((a, b) => centerOf(a) - centerOf(b));
  const head = sorted[0];
  const tail = sorted[sorted.length - 1];
  // Fewer than two items have no gap to even out; callers already guard on three.
  if (!head || !tail || sorted.length < 2)
    return new Map<string, { dx: number; dy: number }>();
  const first = centerOf(head);
  const step = (centerOf(tail) - first) / (sorted.length - 1);
  return new Map(
    sorted.map((item, index) => {
      const delta = first + step * index - centerOf(item);
      return [
        item.id,
        axis === "horizontal" ? { dx: delta, dy: 0 } : { dx: 0, dy: delta },
      ] as const;
    }),
  );
}

export function createPrimitivePlacement(
  kind: LayoutPrimitive["kind"],
  canvas: LayoutDocument["canvas"],
): LayoutPlacement {
  const isLine = kind === "line";
  const isGroup = kind === "group";
  return {
    id: newUuid(),
    type: "primitive",
    name: kind === "text" ? "Text" : kind[0]!.toUpperCase() + kind.slice(1),
    x: canvas.width * 0.25,
    y: canvas.height * 0.25,
    width: isLine
      ? canvas.width * 0.3
      : isGroup
        ? canvas.width * 0.4
        : canvas.width * 0.25,
    height: isLine ? 8 : isGroup ? canvas.height * 0.3 : canvas.height * 0.16,
    layer: 1,
    opacity: 1,
    visible: true,
    locked: false,
    primitive: {
      kind,
      text: kind === "text" ? "New text" : undefined,
      fontFamily: "Inter",
      fontSize: 64,
      fontWeight: 600,
      textAlign: "left",
      verticalAlign: "center",
      color: "#FFFFFF",
      backgroundColor: "#00000000",
      lineHeight: 1.2,
      letterSpacing: 0,
      padding: 12,
      borderWidth: 0,
      borderColor: "#FFFFFF",
      cornerRadius: 0,
      maximumLines: 4,
      overflow: "ellipsis",
      autoFit: false,
      minimumFontSize: 18,
      fillColor:
        kind === "circle" || kind === "rectangle" ? "#2D7FF9" : "#00000000",
      strokeColor: "#FFFFFF",
      strokeWidth: kind === "line" ? 6 : 0,
    },
  };
}

/**
 * One editor for each Layout. A link from one Layout to another keeps the
 * route, and a reused editor would save the first draft over the second.
 */
export function LayoutEditorPage() {
  const { id = "" } = useParams();
  return <LayoutEditor key={id} id={id} />;
}

function LayoutEditor({ id }: { id: string }) {
  const navigate = useNavigate();
  const { t } = useTranslation(["layouts", "common"]);
  const { t: tReview } = useTranslation("review");
  const nativePresentations = useNativePresentationAvailable();
  // Library faces must be registered before Layout text can draw in them.
  useLibraryFonts();
  const openNativePresentation = useOpenNativePresentation();
  const { t: tContent } = useTranslation("content");
  const auth = useAuth();
  const userId = auth.status?.user?.id;
  const csrf = auth.status?.csrfToken ?? "";
  // Publishing directly needs layout.publish; an author without it submits
  // the draft for review instead.
  const canPublish = hasCapability(auth.status, "layout.publish");
  const canEdit = hasCapability(auth.status, "layout.edit");
  const canSubmit = canPublish || canEdit;
  const queryClient = useQueryClient();
  const layoutQuery = useQuery(layoutQueries.detail(id));
  const contentQuery = useQuery({
    queryKey: ["layout-content-library"],
    queryFn: () =>
      api.assets(
        new URLSearchParams({
          status: "ready",
          page: "1",
          pageSize: "100",
          sort: "name",
        }),
      ),
  });
  // Recent-shelf pools, one per asset section. No sort parameter: the assets
  // endpoint defaults to newest-first by creation, so each pool holds the
  // genuinely most recent eligible items instead of the newest slice of an
  // alphabetic page. Kept separate from the resolution page above on purpose.
  const recentWidgetsQuery = useQuery({
    queryKey: ["layout-recent-widgets"],
    queryFn: () =>
      api.assets(
        new URLSearchParams({
          status: "ready",
          type: "widget",
          page: "1",
          pageSize: "20",
        }),
      ),
  });
  const recentMediaQuery = useQuery({
    queryKey: ["layout-recent-media"],
    queryFn: () =>
      api.assets(
        new URLSearchParams({
          status: "ready",
          type: "media",
          page: "1",
          pageSize: "20",
        }),
      ),
  });
  const playlistsQuery = useQuery({
    queryKey: ["layout-playlists"],
    queryFn: () => api.playlists(""),
  });
  const dataSourcesQuery = useQuery({
    queryKey: ["layout-data-sources"],
    queryFn: () =>
      api.listDataSources(
        new URLSearchParams({ page: "1", pageSize: "100", sort: "name" }),
      ),
  });
  // One capture-readiness coordinator per editor instance. Live V2 zones on
  // the canvas register by placement id; thumbnail triggers wait through it
  // instead of racing Widget loads with an arbitrary delay.
  const captureCoordinator = useMemo(() => new LayoutCaptureCoordinator(), []);
  const definitionsQuery = useQuery({
    ...contentQueries.definitions(),
  });
  // Placement ids whose V2 Widgets a thumbnail must wait for: visible,
  // directly placed Widgets with a migrated component. Playlist zones join
  // the wait through the coordinator when they currently show a V2 Widget.
  const captureZoneIds = useCallback(
    (doc: LayoutDocument): string[] => {
      const assets = new Map(
        (contentQuery.data?.items ?? []).map((asset) => [asset.id, asset]),
      );
      return doc.placements
        .filter((item) => item.visible !== false && item.type === "widget")
        .filter((item) => {
          const provider = item.widgetId
            ? assets.get(item.widgetId)?.widget?.provider
            : undefined;
          return (
            provider != null &&
            studioPreviewComponent(definitionsQuery.data, provider) != null
          );
        })
        .map((item) => item.id);
    },
    [contentQuery.data?.items, definitionsQuery.data],
  );
  const [document, setDocument] = useState<LayoutDocument>();
  const recordSourceId = document?.interaction?.record?.dataSourceId;
  const recordFieldsQuery = useQuery({
    ...sourcePreviewQuery(recordSourceId ?? ""),
    enabled: Boolean(recordSourceId),
    select: (preview) =>
      recordFields(previewToDataDocument(preview)).map((field) => field.key),
  });
  // The background can be older than the first page of the library.
  const backgroundAssetId = document?.canvas.backgroundAssetId;
  const backgroundQuery = useQuery({
    ...contentQueries.asset(backgroundAssetId ?? ""),
    enabled:
      Boolean(backgroundAssetId) &&
      contentQuery.isSuccess &&
      !contentQuery.data.items.some((asset) => asset.id === backgroundAssetId),
  });
  // Playlist zones whose Playlist holds items a zone cannot play. Checked
  // against the Playlist as it is now, so a later Playlist edit shows up too.
  const zoneIssues = usePlaylistZoneIssues(document);
  const [selection, setSelection] = useState(new Set<string>());
  const [past, setPast] = useState<LayoutDocument[]>([]);
  const [future, setFuture] = useState<LayoutDocument[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [serverRevision, setServerRevision] = useState(0);
  const [view, setViewState] = useState<Viewport>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const viewRef = useRef(view);
  const worldRef = useRef<HTMLDivElement>(null);
  const commitFrame = useRef(0);
  const viewAnimation = useRef(0);
  const spaceHeld = useRef(false);
  const [panMode, setPanMode] = useState<"idle" | "ready" | "dragging">("idle");
  const zoom = view.zoom;
  const desktop = useDesktopLayout();
  const phone = usePhoneLayout();
  // The Layout menubar has more command families than the other editors.
  const narrowHeader = useNarrowHeader(1000);
  const fullHeader = desktop && !narrowHeader;
  const [snap, setSnap] = useState(true);
  const [safeArea, setSafeArea] = useState(true);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [addMenuQuery, setAddMenuQuery] = useState("");
  const [activeTool, setActiveTool] = useState<LayoutPrimitive["kind"] | null>(
    null,
  );
  const [layersOpen, setLayersOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const mobileInspectorBody = useRef<HTMLDivElement>(null);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  // Kept here so that a section stays open while the author moves between items.
  const [inspectorSections, setInspectorSections] = useState(["position"]);
  const [toolDraft, setToolDraft] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pageMapOpen, setPageMapOpen] = useState(false);
  const [picker, setPicker] = useState<
    | "media"
    | "widgets"
    | "playlists"
    | "background"
    | "swapMedia"
    | "swapWidget"
    | "swapPlaylist"
  >();
  /** The layer that gets other content. */
  const swapTarget = useRef<string>(undefined);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<
    | { kind: "placement"; id: string; name: string }
    | { kind: "layout"; name: string }
    | null
  >(null);
  const [renameValue, setRenameValue] = useState("");
  // Anything chosen through a picker can live outside the shelf query's first page, so
  // it is cached here and merged into the lookups the canvas renders from.
  const [pickedAssets, setPickedAssets] = useState<Asset[]>([]);
  const [pickedPlaylists, setPickedPlaylists] = useState<Playlist[]>([]);
  const [guides, setGuides] = useState<SnapGuides>(NO_GUIDES);
  /** The text that is being typed on the canvas. It is stored when done. */
  const [textEdit, setTextEdit] = useState<{ id: string; text: string } | null>(
    null,
  );
  const textEditRef = useRef(textEdit);
  const canvasRef = useRef<HTMLDivElement>(null);
  // History opens from a menu item that unmounts, so focus returns to the
  // menu's trigger when the dialog closes.
  const fileMenuTrigger = useRef<HTMLButtonElement>(null);
  const canvasWidth = document ? document.canvas.width : undefined;
  const canvasHeight = document?.canvas.height;
  const getViewport = useCallback(
    () =>
      canvasRef.current?.closest<HTMLElement>(".layout-stage-scroll") ?? null,
    [],
  );
  const clampView = useCallback(
    (next: Viewport): Viewport => {
      const viewport = getViewport();
      const zoomValue = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next.zoom));
      if (!viewport || !canvasWidth || !canvasHeight)
        return { ...next, zoom: zoomValue };
      const w = canvasWidth * zoomValue;
      const h = canvasHeight * zoomValue;
      const clampAxis = (pan: number, size: number, extent: number) =>
        Math.min(
          Math.max(pan, Math.min(PAN_MARGIN, size) - size),
          extent - Math.min(PAN_MARGIN, size),
        );
      return {
        zoom: zoomValue,
        panX: clampAxis(next.panX, w, viewport.clientWidth),
        panY: clampAxis(next.panY, h, viewport.clientHeight),
      };
    },
    [canvasWidth, canvasHeight, getViewport],
  );
  // Pan and zoom write the transform straight to the DOM so they never wait
  // on a React render of the whole editor; React state only follows, coalesced
  // to one commit per frame, for the zoom readout and the selection chrome.
  const applyView = useCallback((next: Viewport) => {
    viewRef.current = next;
    const world = worldRef.current;
    if (world) {
      world.style.transform = `translate(${next.panX}px, ${next.panY}px) scale(${next.zoom})`;
      world.style.setProperty("--tc-zoom", String(next.zoom));
    }
    if (!commitFrame.current) {
      commitFrame.current = window.requestAnimationFrame(() => {
        commitFrame.current = 0;
        setViewState(viewRef.current);
      });
    }
  }, []);
  const setViewport = useCallback(
    (next: Viewport) => {
      window.cancelAnimationFrame(viewAnimation.current);
      applyView(clampView(next));
    },
    [clampView, applyView],
  );
  /** Eases to `target` over 180ms; jumps when the user prefers reduced motion. */
  const animateViewport = useCallback(
    (target: Viewport) => {
      window.cancelAnimationFrame(viewAnimation.current);
      const end = clampView(target);
      const reduce =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduce) {
        applyView(end);
        return;
      }
      const from = viewRef.current;
      const startTime = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - startTime) / VIEW_ANIMATION_MS);
        const eased = 1 - (1 - t) ** 3;
        const frame = {
          zoom: from.zoom + (end.zoom - from.zoom) * eased,
          panX: from.panX + (end.panX - from.panX) * eased,
          panY: from.panY + (end.panY - from.panY) * eased,
        };
        applyView(frame);
        if (t < 1) viewAnimation.current = window.requestAnimationFrame(step);
      };
      viewAnimation.current = window.requestAnimationFrame(step);
    },
    [clampView, applyView],
  );
  /** Zoom keeping the viewport point (px, py) fixed on the canvas. */
  const viewAt = useCallback(
    (zoomValue: number, px: number, py: number): Viewport => {
      const current = viewRef.current;
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoomValue));
      const wx = (px - current.panX) / current.zoom;
      const wy = (py - current.panY) / current.zoom;
      return {
        zoom: nextZoom,
        panX: px - wx * nextZoom,
        panY: py - wy * nextZoom,
      };
    },
    [],
  );
  const viewCenter = useCallback(() => {
    const viewport = getViewport();
    return {
      x: (viewport?.clientWidth ?? 0) / 2,
      y: (viewport?.clientHeight ?? 0) / 2,
    };
  }, [getViewport]);
  const zoomTo = useCallback(
    (zoomValue: number, animate = true) => {
      const { x, y } = viewCenter();
      const next = viewAt(zoomValue, x, y);
      if (animate) animateViewport(next);
      else setViewport(next);
    },
    [animateViewport, setViewport, viewAt, viewCenter],
  );
  const zoomIn = useCallback(
    () => zoomTo(viewRef.current.zoom + 0.1),
    [zoomTo],
  );
  const zoomOut = useCallback(
    () => zoomTo(viewRef.current.zoom - 0.1),
    [zoomTo],
  );
  // Fit centers the whole canvas in the space the floating dock and zoom bar
  // leave free, and never scales above 100%. Skipped before the viewport has
  // a size (first layout, tests) so the canvas is not collapsed to nothing.
  const fitZoom = useCallback(
    (animate = true) => {
      const viewport = getViewport();
      if (!viewport || !canvasWidth || !canvasHeight) return;
      if (!viewport.clientWidth || !viewport.clientHeight) return;
      const padding = desktop ? STAGE_PADDING : STACKED_STAGE_PADDING;
      const rightPadding = desktop
        ? DESKTOP_STAGE_PADDING_RIGHT
        : padding.right;
      const availW = Math.max(
        1,
        viewport.clientWidth - padding.left - rightPadding,
      );
      const availH = Math.max(
        1,
        viewport.clientHeight - padding.top - padding.bottom,
      );
      const fitValue = Math.max(
        MIN_ZOOM,
        Math.min(1, availW / canvasWidth, availH / canvasHeight),
      );
      const next = {
        zoom: fitValue,
        panX: padding.left + (availW - canvasWidth * fitValue) / 2,
        panY: padding.top + (availH - canvasHeight * fitValue) / 2,
      };
      if (animate) animateViewport(next);
      else setViewport(next);
    },
    [
      canvasWidth,
      canvasHeight,
      animateViewport,
      setViewport,
      getViewport,
      desktop,
    ],
  );
  // Fit on load, when the pane or window resizes, and when the canvas
  // orientation or size changes. Other edits keep the user's zoom and pan.
  useEffect(() => {
    const viewport = getViewport();
    if (!viewport) return;
    const refit = () => fitZoom(false);
    refit();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", refit);
      return () => window.removeEventListener("resize", refit);
    }
    const observer = new ResizeObserver(refit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [fitZoom, getViewport]);
  // Wheel: pinch (ctrlKey) or Cmd + wheel zooms about the cursor; a plain
  // wheel or two-finger scroll pans and leaves inertia to the OS. Safari
  // reports pinch as gesture events instead.
  useEffect(() => {
    const viewport = getViewport();
    if (!viewport) return;
    const origin = (event: { clientX: number; clientY: number }) => {
      const rect = viewport.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    const onWheel = (event: WheelEvent) => {
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      let dx = event.deltaX * unit;
      let dy = event.deltaY * unit;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const { x, y } = origin(event);
        setViewport(viewAt(viewRef.current.zoom * Math.exp(-dy * 0.01), x, y));
        return;
      }
      if (!dx && !dy) return;
      event.preventDefault();
      if (event.shiftKey && !dx) {
        dx = dy;
        dy = 0;
      }
      const current = viewRef.current;
      setViewport({
        ...current,
        panX: current.panX - dx,
        panY: current.panY - dy,
      });
    };
    let gestureStartZoom = 1;
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      gestureStartZoom = viewRef.current.zoom;
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const gesture = event as Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      const { x, y } = origin(gesture);
      setViewport(viewAt(gestureStartZoom * gesture.scale, x, y));
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    viewport.addEventListener("gesturestart", onGestureStart);
    viewport.addEventListener("gesturechange", onGestureChange);
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      viewport.removeEventListener("gesturestart", onGestureStart);
      viewport.removeEventListener("gesturechange", onGestureChange);
    };
  }, [setViewport, viewAt, canvasWidth, getViewport]);
  // Cmd/Ctrl 0 fits, 1 is 100%, +/- zoom about the center; Space arms panning.
  const onViewportKey = useEffectEvent((event: KeyboardEvent) => {
    const controlCommand =
      (event.ctrlKey || event.metaKey) &&
      isEditorCommandShortcutTarget(event.target);
    if (
      event.defaultPrevented ||
      (isInteractiveShortcutTarget(event.target) && !controlCommand)
    )
      return;
    if (event.code === "Space") {
      event.preventDefault();
      if (!spaceHeld.current) {
        spaceHeld.current = true;
        setPanMode((mode) => (mode === "idle" ? "ready" : mode));
      }
      return;
    }
    if (!event.ctrlKey && !event.metaKey) return;
    if (event.key === "=" || event.key === "+") {
      event.preventDefault();
      zoomIn();
    } else if (event.key === "-") {
      event.preventDefault();
      zoomOut();
    } else if (event.key === "0") {
      event.preventDefault();
      fitZoom();
    } else if (event.key === "1") {
      event.preventDefault();
      zoomTo(1);
    }
  });
  const onViewportKeyUp = useEffectEvent((event: KeyboardEvent) => {
    if (event.code !== "Space") return;
    spaceHeld.current = false;
    setPanMode((mode) => (mode === "ready" ? "idle" : mode));
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onViewportKey(event);
    const onKeyUp = (event: KeyboardEvent) => onViewportKeyUp(event);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);
  /**
   * Middle-button or Space + primary drag pans. Touch can opt in when the
   * gesture starts on the canvas (or a locked placement), so one-finger
   * navigation does not steal direct manipulation from unlocked placements.
   */
  const beginPan = (event: ReactPointerEvent, allowTouch = false) => {
    const touchPan =
      allowTouch && event.pointerType === "touch" && event.button === 0;
    if (!(
      touchPan ||
      event.button === 1 ||
      (event.button === 0 && spaceHeld.current)
    ))
      return false;
    event.preventDefault();
    event.stopPropagation();
    const startPointer = { x: event.clientX, y: event.clientY };
    const startView = viewRef.current;
    setPanMode("dragging");
    const move = (e: PointerEvent) =>
      setViewport({
        ...startView,
        panX: startView.panX + e.clientX - startPointer.x,
        panY: startView.panY + e.clientY - startPointer.y,
      });
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setPanMode(spaceHeld.current ? "ready" : "idle");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return true;
  };
  const clipboard = useLayoutClipboard(userId);
  const playing = useRef<ReturnType<typeof playEntrances>>(null);
  const initialized = useRef(false);
  const documentRef = useRef<LayoutDocument | undefined>(undefined);
  // History lives in refs as well as state so undo, redo, and commit read the
  // latest stacks without nesting state updates inside an updater function.
  const pastRef = useRef<LayoutDocument[]>([]);
  const futureRef = useRef<LayoutDocument[]>([]);
  const replaceHistory = useCallback(
    (nextPast: LayoutDocument[], nextFuture: LayoutDocument[]) => {
      pastRef.current = nextPast;
      futureRef.current = nextFuture;
      setPast(nextPast);
      setFuture(nextFuture);
    },
    [],
  );
  const activeToolRef = useRef<LayoutPrimitive["kind"] | null>(null);
  const revisionRef = useRef(0);
  const savingRef = useRef(false);
  const changeVersionRef = useRef(0);
  const savedChangeVersionRef = useRef(0);
  const initialPreviewAttemptedRef = useRef(false);
  useEffect(() => {
    if (!layoutQuery.data || initialized.current) return;
    initialized.current = true;
    const next = clone(layoutQuery.data.draft);
    setDocument(next);
    documentRef.current = next;
    setServerRevision(layoutQuery.data.draftRevision);
    revisionRef.current = layoutQuery.data.draftRevision;
  }, [layoutQuery.data]);
  useEffect(() => {
    documentRef.current = document;
  }, [document]);
  useEffect(() => {
    revisionRef.current = serverRevision;
  }, [serverRevision]);
  useEffect(() => {
    if (
      initialPreviewAttemptedRef.current ||
      !document ||
      contentQuery.isLoading ||
      definitionsQuery.isLoading ||
      playlistsQuery.isLoading ||
      !layoutQuery.data
    )
      return;
    // A failed metadata query means the canvas may still contain placeholder
    // zones. Keep the preview stale until a retry can identify them safely.
    if (
      contentQuery.isError ||
      definitionsQuery.isError ||
      playlistsQuery.isError
    )
      return;
    // Regenerate missing previews and ones stored by an older capture
    // pipeline (stale generations may show blank Widget zones). Fresh
    // previews are trusted; lists never trigger regeneration.
    if (
      !layoutPreviewNeedsCapture(
        layoutQuery.data.previewImageUrl,
        layoutQuery.data.previewCaptureVersion,
      )
    )
      return;
    // Wait for embedded V2 Widgets to settle (ready, intentional empty, or
    // an explicitly handled failure) instead of capturing after a fixed
    // delay. A failure or timeout skips the capture: the Layout keeps its
    // missing-preview state instead of a half-rendered thumbnail.
    // The attempt flag is set only when the async attempt runs to
    // completion. If the inputs change mid-attempt, cleanup cancels it and
    // leaves the flag unset so the effect retries with the current zones
    // instead of suppressing the capture forever.
    const revision = revisionRef.current;
    const zones = captureZoneIds(document);
    const { width, height } = document.canvas;
    let cancelled = false;
    void (async () => {
      try {
        const { ok } = await captureCoordinator.waitForSettled(
          zones,
          LAYOUT_CAPTURE_SETTLE_TIMEOUT_MS,
        );
        if (cancelled || !ok) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const image = await captureLayoutPreview(
          canvas,
          width,
          height,
          tContent,
        ).catch(() => undefined);
        if (!image || cancelled) return;
        // The draft may have been edited or saved while the Widgets settled;
        // never let a stale capture overwrite a newer revision's thumbnail.
        if (revision !== revisionRef.current) return;
        await api
          .uploadLayoutPreview(id, revision, image, csrf)
          .catch(() => undefined);
        if (cancelled) return;
        void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
      } finally {
        if (!cancelled) initialPreviewAttemptedRef.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    captureCoordinator,
    captureZoneIds,
    contentQuery.isError,
    contentQuery.isLoading,
    csrf,
    definitionsQuery.isError,
    definitionsQuery.isLoading,
    document,
    id,
    layoutQuery.data,
    playlistsQuery.isError,
    playlistsQuery.isLoading,
    queryClient,
    tContent,
  ]);
  const markUnsaved = useCallback(() => {
    changeVersionRef.current += 1;
    setSaveState("unsaved");
  }, []);
  const commit = useCallback(
    (next: LayoutDocument) => {
      const previous = documentRef.current;
      documentRef.current = next;
      setDocument(next);
      replaceHistory(
        previous
          ? [...pastRef.current.slice(-79), clone(previous)]
          : pastRef.current,
        [],
      );
      markUnsaved();
    },
    [markUnsaved, replaceHistory],
  );
  const update = useCallback(
    (change: (draft: LayoutDocument) => void) => {
      if (!documentRef.current) return;
      const next = clone(documentRef.current);
      change(next);
      commit(next);
    },
    [commit],
  );
  const changeTextEdit = useCallback((next: typeof textEdit) => {
    textEditRef.current = next;
    setTextEdit(next);
  }, []);
  const beginTextEdit = useCallback(
    (placementId: string) => {
      const item = documentRef.current?.placements.find(
        (placement) => placement.id === placementId,
      );
      if (item?.primitive?.kind !== "text" || item.locked || !item.visible)
        return;
      setSelection(new Set([placementId]));
      // The words of a bound text belong to its data, so show that instead.
      if (item.primitive.binding)
        setInspectorSections((open) => [...new Set([...open, "data"])]);
      else changeTextEdit({ id: placementId, text: item.primitive.text ?? "" });
    },
    [changeTextEdit],
  );
  /** Typing is unsaved work before it becomes a step in the history. */
  const typeText = useCallback(
    (placementId: string, text: string) => {
      changeTextEdit({ id: placementId, text });
      markUnsaved();
    },
    [changeTextEdit, markUnsaved],
  );
  const crop = useMediaCrop(documentRef, update);
  const { session: cropSession, sessionRef: cropRef } = crop;
  /**
   * A menu that starts typing or a crop must not take the focus back when it
   * closes.
   */
  const focusAfterMenu = useCallback(
    () => textEditRef.current === null && cropRef.current === null,
    [cropRef],
  );
  /** Stores the typed text as one step in the history. */
  const finishTextEdit = useCallback(() => {
    const edit = textEditRef.current;
    if (!edit) return;
    changeTextEdit(null);
    const stored = documentRef.current?.placements.find(
      (placement) => placement.id === edit.id,
    )?.primitive;
    if (!stored || (stored.text ?? "") === edit.text) return;
    update((draft) => {
      const target = draft.placements.find(
        (placement) => placement.id === edit.id,
      );
      if (target?.primitive) target.primitive.text = edit.text;
    });
  }, [changeTextEdit, update]);
  const undo = useCallback(() => {
    const prior = pastRef.current.at(-1);
    if (!prior) return;
    const current = documentRef.current;
    const restored = clone(prior);
    documentRef.current = restored;
    setDocument(restored);
    replaceHistory(
      pastRef.current.slice(0, -1),
      current ? [clone(current), ...futureRef.current] : futureRef.current,
    );
    markUnsaved();
  }, [markUnsaved, replaceHistory]);
  const redo = useCallback(() => {
    const next = futureRef.current[0];
    if (!next) return;
    const current = documentRef.current;
    const restored = clone(next);
    documentRef.current = restored;
    setDocument(restored);
    replaceHistory(
      current ? [...pastRef.current, clone(current)] : pastRef.current,
      futureRef.current.slice(1),
    );
    markUnsaved();
  }, [markUnsaved, replaceHistory]);
  const save = useCallback(async () => {
    if (!documentRef.current) return false;
    if (savingRef.current) return false;
    if (savedChangeVersionRef.current === changeVersionRef.current) return true;
    savingRef.current = true;
    try {
      setSaveState("saving");
      await flushLatestLayoutDraft(
        () => ({
          changeVersion: changeVersionRef.current,
          savedChangeVersion: savedChangeVersionRef.current,
          revision: revisionRef.current,
          document: withTypedText(documentRef.current!, textEditRef.current),
        }),
        (revision, snapshot) =>
          api.saveLayoutDraft(id, revision, snapshot, csrf),
        (savedVersion, draftRevision) => {
          revisionRef.current = draftRevision;
          setServerRevision(draftRevision);
          savedChangeVersionRef.current = savedVersion;
          void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
        },
      );
      setSaveState("saved");

      // A preview is useful library artwork, but it is not the draft. Generate it
      // after releasing the save lock so a slow browser capture cannot strand an
      // edit made while the thumbnail is rendering.
      const previewVersion = changeVersionRef.current;
      const previewRevision = revisionRef.current;
      const previewDocument = clone(documentRef.current);
      const zones = captureZoneIds(previewDocument);
      // The canvas does not show the text that is being typed, so wait with
      // the thumbnail until the save after it.
      const canvas = textEditRef.current ? null : canvasRef.current;
      if (canvas) {
        void (async () => {
          // Settle first: an edit saved while a Widget is still loading must
          // not be immortalized as a half-rendered thumbnail. Failure and
          // timeout skip the upload; the saved draft is unaffected and the
          // next save retries.
          const { ok } = await captureCoordinator.waitForSettled(
            zones,
            LAYOUT_CAPTURE_SETTLE_TIMEOUT_MS,
          );
          if (!ok) return;
          const previewImage = await captureLayoutPreview(
            canvas,
            previewDocument.canvas.width,
            previewDocument.canvas.height,
            tContent,
          ).catch(() => undefined);
          if (!previewImage) return;
          if (
            previewVersion !== changeVersionRef.current ||
            previewRevision !== revisionRef.current
          )
            return;
          await api
            .uploadLayoutPreview(id, previewRevision, previewImage, csrf)
            // Thumbnail capture can fail because of browser canvas/CORS support. The
            // server draft is already safely persisted, so do not report this as a
            // draft-save failure or prevent publishing.
            .catch(() => undefined);
          void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
        })();
      }
      return true;
    } catch (error) {
      setSaveState(
        error instanceof ApiError && error.code === "layout_revision_conflict"
          ? "conflict"
          : "error",
      );
      return false;
    } finally {
      savingRef.current = false;
    }
  }, [captureCoordinator, captureZoneIds, csrf, id, queryClient, tContent]);
  useEffect(() => {
    if (saveState !== "unsaved") return;
    const timer = window.setTimeout(() => void save(), 900);
    return () => window.clearTimeout(timer);
  }, [document, save, saveState, textEdit]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (
        savedChangeVersionRef.current !== changeVersionRef.current ||
        savingRef.current
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  const publish = useMutation<
    Awaited<ReturnType<typeof api.publishLayout>>,
    ApiError
  >({
    mutationFn: () =>
      canPublish
        ? api.publishLayout(id, revisionRef.current, csrf)
        : api.submitContent("layout", id, csrf, undefined, revisionRef.current),
    onSuccess: async (result) => {
      // The direct legacy path returns a LayoutRevision; the editorial path
      // can instead return a submission awaiting review.
      const submission =
        "submission" in result
          ? result.submission
          : "status" in result
            ? result
            : undefined;
      const published = !submission || submission.status === "published";
      toast.add({
        title: published
          ? t("editor.toastPublished")
          : t("editor.toastSubmitted"),
        description: submission
          ? tReview("submissions.detail.coverage", {
              screens: submission.affectedScreenCount,
              locations: submission.affectedLocationCount,
            })
          : undefined,
        type: "success",
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: layoutKeys.all }),
        queryClient.invalidateQueries({ queryKey: ["content-submissions"] }),
        queryClient.invalidateQueries({
          queryKey: ["content-history", "layout", id],
        }),
      ]);
    },
    onError: (error) => {
      toast.add({
        title: canPublish
          ? t("editor.toastPublishFailed")
          : t("editor.toastSubmitFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
    },
  });
  const saveAsTemplate = useSaveAsTemplate();
  const startFromTemplate = useMutation({
    mutationFn: async () => {
      if (!(await saveNow())) throw new Error(t("editor.saveFailed"));
      return api.duplicateLayout(id, csrf, {
        name: layoutQuery.data?.name ?? "",
        template: false,
      });
    },
    onSuccess: (layout) => {
      toast.add({ title: t("library.toastCreated"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
      void navigate(`/layouts/${layout.id}`);
    },
    onError: (error) =>
      toast.add({
        title: t("templates.createFailed"),
        description: apiErrorMessage(error),
        type: "error",
      }),
  });
  const rename = useMutation({
    mutationFn: (name: string) =>
      api.updateLayout(
        id,
        { name, description: layoutQuery.data?.description ?? "" },
        csrf,
      ),
    onSuccess: () => {
      toast.add({ title: t("editor.toastRenamed"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
    },
    onError: (error) => {
      toast.add({
        title: t("editor.toastRenameFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
    },
  });
  const restore = useMutation({
    mutationFn: async (revisionId: string) => {
      // The draft is stored first, so that Undo can bring all of it back.
      if (!(await saveNow())) throw new Error(t("editor.saveFailed"));
      return api.restoreLayoutRevision(
        id,
        revisionId,
        revisionRef.current,
        csrf,
      );
    },
    onSuccess: (saved) => {
      const previous = documentRef.current;
      toast.add({
        title: t("editor.toastRestored"),
        description: t("editor.restoredHint"),
        type: "success",
      });
      const next = clone(saved.draft);
      setDocument(next);
      documentRef.current = next;
      setServerRevision(saved.draftRevision);
      revisionRef.current = saved.draftRevision;
      changeVersionRef.current = 0;
      savedChangeVersionRef.current = 0;
      replaceHistory(
        previous ? [...pastRef.current.slice(-79), previous] : [],
        [],
      );
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
      setSaveState("saved");
      setHistoryOpen(false);
      // The cached Layout still holds the pre-restore draft. Replace it
      // before refetching so a remounted editor cannot initialize from it.
      queryClient.setQueryData(layoutKeys.detail(id), saved);
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
    },
    onError: (error) => {
      toast.add({
        title: t("editor.toastRestoreFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
    },
  });
  const selected = useMemo(
    () => (document ? selectedPlacements(document, selection) : []),
    [document, selection],
  );
  const recentLibraryItems = useMemo(() => {
    const recentAssets = [
      ...(recentWidgetsQuery.data?.items ?? []),
      ...(recentMediaQuery.data?.items ?? []),
    ];
    return (["media", "widgets", "playlists"] as const)
      .flatMap((section) =>
        recentLayoutLibraryItems(
          section,
          recentAssets,
          playlistsQuery.data?.items ?? [],
        ),
      )
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 4);
  }, [
    recentWidgetsQuery.data?.items,
    recentMediaQuery.data?.items,
    playlistsQuery.data?.items,
  ]);
  const primary = selected.at(-1);
  useEffect(() => {
    if (desktop || (!primary && !settingsOpen)) setMobileInspectorOpen(false);
  }, [desktop, primary, settingsOpen]);
  const mutateSelected = useCallback(
    (change: (item: LayoutPlacement) => void) =>
      update((draft) =>
        draft.placements.forEach((item) => {
          if (selection.has(item.id)) change(item);
        }),
      ),
    [selection, update],
  );
  const addPrimitive = (kind: LayoutPrimitive["kind"]) => {
    if (!document) return;
    const item = createPrimitivePlacement(kind, document.canvas);
    // update() runs this once, outside React; it is not a state updater.
    // react-doctor-disable-next-line react-doctor/no-impure-state-updater
    update((draft) => {
      item.layer = Math.max(0, ...draft.placements.map((x) => x.layer)) + 1;
      draft.placements.push(item);
    });
    setSelection(new Set([item.id]));
  };
  useEffect(() => {
    activeToolRef.current = activeTool;
  }, [activeTool]);
  const canvasPoint = (event: { clientX: number; clientY: number }) => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    const current = documentRef.current;
    if (!bounds || !current || !bounds.width) return undefined;
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * current.canvas.width,
      y: ((event.clientY - bounds.top) / bounds.height) * current.canvas.height,
    };
  };
  /** Armed tool: a click drops the default size at the pointer, a drag draws the box. */
  const beginToolDraw = (event: ReactPointerEvent) => {
    const kind = activeTool;
    const start = canvasPoint(event);
    const current = documentRef.current;
    if (!kind || !start || !current || event.button !== 0) return false;
    event.preventDefault();
    const startClient = { x: event.clientX, y: event.clientY };
    setToolDraft({ x0: start.x, y0: start.y, x1: start.x, y1: start.y });
    const move = (e: PointerEvent) => {
      const point = canvasPoint(e);
      if (point)
        setToolDraft({ x0: start.x, y0: start.y, x1: point.x, y1: point.y });
    };
    const finish = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      setToolDraft(null);
      const end = canvasPoint(e) ?? start;
      const item = createPrimitivePlacement(kind, current.canvas);
      const dragged =
        Math.hypot(e.clientX - startClient.x, e.clientY - startClient.y) > 6;
      if (dragged) {
        item.x = Math.min(start.x, end.x);
        item.y = Math.min(start.y, end.y);
        item.width = Math.max(16, Math.abs(end.x - start.x));
        item.height =
          kind === "line"
            ? item.height
            : Math.max(16, Math.abs(end.y - start.y));
      } else {
        item.x = start.x - item.width / 2;
        item.y = start.y - item.height / 2;
      }
      item.x = Math.max(0, Math.min(current.canvas.width - item.width, item.x));
      item.y = Math.max(
        0,
        Math.min(current.canvas.height - item.height, item.y),
      );
      // update() runs this once, outside React; it is not a state updater.
      // react-doctor-disable-next-line react-doctor/no-impure-state-updater
      update((draft) => {
        item.layer = Math.max(0, ...draft.placements.map((x) => x.layer)) + 1;
        draft.placements.push(item);
      });
      setSelection(new Set([item.id]));
      setActiveTool(null);
      if (kind === "text") beginTextEdit(item.id);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    return true;
  };
  /** A drag from an empty part of the stage selects what it touches. */
  const beginAreaSelect = (event: ReactPointerEvent) => {
    const start = canvasPoint(event);
    if (!start || event.button !== 0) return;
    const before = event.shiftKey ? selection : new Set<string>();
    const startClient = { x: event.clientX, y: event.clientY };
    let dragged = false;
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      setToolDraft(null);
    };
    const move = (pointer: PointerEvent) => {
      const point = canvasPoint(pointer);
      dragged ||=
        Math.hypot(
          pointer.clientX - startClient.x,
          pointer.clientY - startClient.y,
        ) > 4;
      if (point && dragged)
        setToolDraft({ x0: start.x, y0: start.y, x1: point.x, y1: point.y });
    };
    const finish = (pointer: PointerEvent) => {
      stop();
      const current = documentRef.current;
      const point = canvasPoint(pointer);
      if (!dragged || !current || !point) {
        setSelection(before);
        return;
      }
      setSelection(
        new Set([
          ...before,
          ...placementsInArea(
            current.placements,
            {
              x: Math.min(start.x, point.x),
              y: Math.min(start.y, point.y),
              width: Math.abs(point.x - start.x),
              height: Math.abs(point.y - start.y),
            },
            current.canvas,
          ),
        ]),
      );
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
  };
  const rememberAssets = (assets: Asset[]) =>
    setPickedAssets((current) => [
      ...current.filter(
        (item) => !assets.some((asset) => asset.id === item.id),
      ),
      ...assets,
    ]);
  const rememberPlaylists = (playlists: Playlist[]) =>
    setPickedPlaylists((current) => [
      ...current.filter(
        (item) => !playlists.some((playlist) => playlist.id === item.id),
      ),
      ...playlists,
    ]);
  const stack = (item: LayoutPlacement) =>
    // update() runs this once, outside React; it is not a state updater.
    // react-doctor-disable-next-line react-doctor/no-impure-state-updater
    update((draft) => {
      item.layer = Math.max(0, ...draft.placements.map((x) => x.layer)) + 1;
      draft.placements.push(item);
    });
  const announceAdded = (name: string) =>
    toast.add({
      title: t("editor.addedToast", { name }),
      description: t("editor.addedToastHint"),
      type: "success",
      actionProps: { children: t("editor.menuUndo"), onClick: () => undo() },
    });
  const addContent = (asset: Asset, position?: { x: number; y: number }) => {
    if (!document) return;
    rememberAssets([asset]);
    const item = createContentPlacement(
      asset,
      document.canvas,
      position,
      recommendedFrameForAsset(definitionsQuery.data, asset),
    );
    stack(item);
    setSelection(new Set([item.id]));
    announceAdded(asset.name);
  };
  /** Adds everything chosen in one trip through the picker, cascaded so nothing hides. */
  const addContentBatch = (assets: Asset[]) => {
    const current = documentRef.current;
    if (!current || !assets.length) return;
    rememberAssets(assets);
    const created = assets.map((asset, index) => {
      const item = createContentPlacement(
        asset,
        current.canvas,
        undefined,
        recommendedFrameForAsset(definitionsQuery.data, asset),
      );
      item.x += index * 24;
      item.y += index * 24;
      keepOnCanvas(item, current.canvas);
      return item;
    });
    update((draft) => {
      const base = Math.max(0, ...draft.placements.map((x) => x.layer)) + 1;
      created.forEach((item, index) => {
        item.layer = base + index;
      });
      draft.placements.push(...created);
    });
    setSelection(new Set(created.map((item) => item.id)));
    announceAdded(
      assets.length === 1
        ? assets[0]!.name
        : t("editor.addedMany", { count: assets.length }),
    );
  };
  /** The playlist with its items, or nothing when a zone cannot play it. */
  const checkedPlaylist = async (
    playlist: Playlist,
  ): Promise<Playlist | undefined> => {
    // The library list carries no item detail; the zone rule needs it.
    let detail: Playlist;
    try {
      detail = await queryClient.fetchQuery({
        queryKey: playlistZoneQueryKey(playlist.id),
        queryFn: () => api.playlist(playlist.id),
        staleTime: 10_000,
      });
    } catch {
      // Without the items the zone rule can't be checked, so don't add it unchecked.
      toast.add({
        title: t("zoneIssue.checkFailedTitle"),
        description: t("zoneIssue.checkFailedDescription", {
          playlist: playlist.name,
        }),
        type: "error",
      });
      return undefined;
    }
    const issue = playlistZoneIssue({ id: "", name: playlist.name }, detail);
    if (issue) {
      toast.add({
        title: t("zoneIssue.addRefusedTitle"),
        description: t("zoneIssue.addRefusedDescription", {
          playlist: playlist.name,
          items: issue.items
            .slice(0, 5)
            .map((item) => `${item.name} (${t(`zoneIssue.kind.${item.kind}`)})`)
            .join(", "),
        }),
        type: "error",
      });
      return undefined;
    }
    rememberPlaylists([detail]);
    return detail;
  };
  const addPlaylistZone = async (
    playlist: Playlist,
    position?: { x: number; y: number },
  ) => {
    const detail = await checkedPlaylist(playlist);
    if (!detail || !document) return;
    const item = createPlaylistZonePlacement(detail, document.canvas, position);
    stack(item);
    setSelection(new Set([item.id]));
    announceAdded(playlist.name);
  };
  const duplicateSelection = useCallback(() => {
    const current = documentRef.current;
    if (!current) return;
    const source = selectedPlacements(current, selection);
    if (!source.length) return;
    const mapping = new Map(source.map((item) => [item.id, newUuid()]));
    const copies = source.map((item) => {
      const copy = {
        ...clone(item),
        id: mapping.get(item.id)!,
        name: `${item.name} copy`,
        x: item.x + 20,
        y: item.y + 20,
        groupId: item.groupId && mapping.get(item.groupId),
      };
      keepOnCanvas(copy, current.canvas);
      return copy;
    });
    update((draft) => draft.placements.push(...copies));
    setSelection(new Set(copies.map((item) => item.id)));
  }, [selection, update]);
  const groupSelection = useCallback(() => {
    if (!documentRef.current || selection.size < 2) return;
    const items = selectedPlacements(documentRef.current, selection);
    const x = Math.min(...items.map((i) => i.x)),
      y = Math.min(...items.map((i) => i.y)),
      right = Math.max(...items.map((i) => i.x + i.width)),
      bottom = Math.max(...items.map((i) => i.y + i.height));
    const group = createPrimitivePlacement("group", documentRef.current.canvas);
    group.x = x;
    group.y = y;
    group.width = right - x;
    group.height = bottom - y;
    group.name = "Group";
    group.layer = Math.max(...items.map((i) => i.layer));
    update((draft) => {
      draft.placements.push(group);
      draft.placements.forEach((item) => {
        if (selection.has(item.id)) item.groupId = group.id;
      });
    });
    setSelection(new Set([group.id]));
  }, [selection, update]);
  const ungroupSelection = useCallback(() => {
    const groups = new Set(
      selected.filter((i) => i.primitive?.kind === "group").map((i) => i.id),
    );
    if (!groups.size) return;
    // update() runs this once, outside React; it is not a state updater.
    // react-doctor-disable-next-line react-doctor/no-impure-state-updater
    update((draft) => {
      draft.placements = draft.placements.filter(
        (item) => !groups.has(item.id),
      );
      draft.placements.forEach((item) => {
        if (item.groupId && groups.has(item.groupId)) delete item.groupId;
      });
    });
    setSelection(new Set());
  }, [selected, update]);
  const deleteSelection = useCallback(() => {
    if (!selection.size) return;
    // update() runs this once, outside React; it is not a state updater.
    // react-doctor-disable-next-line react-doctor/no-impure-state-updater
    update((draft) => {
      draft.placements = draft.placements.filter(
        (item) => !selection.has(item.id),
      );
      draft.placements.forEach((item) => {
        if (item.groupId && selection.has(item.groupId)) delete item.groupId;
      });
    });
    setSelection(new Set());
  }, [selection, update]);
  const copySelection = () => {
    if (documentRef.current && userId)
      copyLayers(documentRef.current, selection, { userId, layoutId: id });
  };
  const pasteClipboard = async () => {
    if (!clipboard) return;
    // Copied layers can name things that are not loaded here, or that were
    // deleted or changed after the copy, so the loaded lists are not proof.
    // Only what the saved draft already uses needs no check.
    const known = new Set(
      (documentRef.current?.placements.flatMap(layerReferences) ?? []).map(
        (reference) => reference.id,
      ),
    );
    const missing = new Map(
      clipboard.items
        .flatMap(layerReferences)
        .filter((reference) => !known.has(reference.id))
        .map((reference) => [reference.id, reference.kind]),
    );
    const refused = new Set<string>();
    const assets: Asset[] = [];
    const playlists: Playlist[] = [];
    const checks: Record<
      LayerReference["kind"],
      (wanted: string) => Promise<unknown>
    > = {
      asset: async (wanted) => {
        const asset = await api.asset(wanted);
        // The Server accepts only ready assets and Widgets in a draft.
        if (asset.processingStatus !== "ready")
          throw new Error("asset is not ready");
        assets.push(asset);
      },
      playlist: async (wanted) => playlists.push(await api.playlist(wanted)),
      layout: (wanted) => api.layout(wanted),
      dataSource: (wanted) => api.getDataSource(wanted),
      font: async (wanted) => {
        const families = await queryClient.fetchQuery({
          ...fontQueries.library(),
          staleTime: 0,
        });
        if (!families.some((family) => family.id === wanted))
          throw new Error("font is not in the library");
      },
    };
    await Promise.all(
      [...missing].map(async ([wanted, kind]) => {
        try {
          await checks[kind](wanted);
        } catch {
          refused.add(wanted);
        }
      }),
    );
    const current = documentRef.current;
    if (!current) return;
    rememberAssets(assets);
    rememberPlaylists(playlists);
    const pasted = pastedLayers(
      {
        ...clipboard,
        items: clipboard.items.filter(
          (item) =>
            !layerReferences(item).some((reference) =>
              refused.has(reference.id),
            ),
        ),
      },
      current,
      id,
    );
    const left = clipboard.items.length - pasted.length;
    if (left) toast.add({ title: t("editor.pasteMissing", { count: left }) });
    if (!pasted.length) return;
    update((draft) => draft.placements.push(...pasted));
    setSelection(new Set(pasted.map((item) => item.id)));
  };
  const selectAll = useCallback(() => {
    const current = documentRef.current;
    if (current)
      setSelection(new Set(current.placements.map((item) => item.id)));
  }, []);
  const arrangeSelection = useCallback(
    (mode: LayoutArrangeMode) => {
      if (!selection.size) return;
      update((draft) => arrangePlacements(draft.placements, selection, mode));
    },
    [selection, update],
  );
  // A group box already carries its children, so a selected child of a selected group
  // would otherwise be moved twice.
  const movablePlacements = useCallback(() => {
    const current = documentRef.current;
    if (!current) return [];
    return selectedPlacements(current, selection).filter(
      (item) => !item.locked && !(item.groupId && selection.has(item.groupId)),
    );
  }, [selection]);
  const alignSelection = useCallback(
    (mode: LayoutAlignMode) => {
      const current = documentRef.current;
      const items = movablePlacements();
      if (!current || !items.length) return;
      // One item aligns against the canvas; several align against their shared bounds.
      const box =
        items.length > 1
          ? {
              left: Math.min(...items.map((item) => item.x)),
              top: Math.min(...items.map((item) => item.y)),
              right: Math.max(...items.map((item) => item.x + item.width)),
              bottom: Math.max(...items.map((item) => item.y + item.height)),
            }
          : {
              left: 0,
              top: 0,
              right: current.canvas.width,
              bottom: current.canvas.height,
            };
      const moves = alignOffsets(items, box, mode);
      update((draft) => offsetPlacements(draft, moves));
    },
    [movablePlacements, update],
  );
  const distributeSelection = useCallback(
    (axis: "horizontal" | "vertical") => {
      const items = movablePlacements();
      if (items.length < 3) return;
      const moves = distributeOffsets(items, axis);
      update((draft) => offsetPlacements(draft, moves));
    },
    [movablePlacements, update],
  );
  const fillCanvas = useCallback(() => {
    update((draft) =>
      draft.placements.forEach((item) => {
        // Groups are skipped: resizing the box here would strand its children.
        if (
          !selection.has(item.id) ||
          item.locked ||
          item.primitive?.kind === "group"
        )
          return;
        delete item.rotation;
        item.x = 0;
        item.y = 0;
        item.width = draft.canvas.width;
        item.height = draft.canvas.height;
      }),
    );
  }, [selection, update]);
  const openRename = useCallback(
    (
      target:
        | { kind: "placement"; id: string; name: string }
        | { kind: "layout"; name: string },
    ) => {
      setRenameTarget(target);
      setRenameValue(target.name);
    },
    [],
  );
  const layoutName = layoutQuery.data?.name;
  useEditorHeaderRename(
    useCallback(
      () => openRename({ kind: "layout", name: layoutName ?? "" }),
      [openRename, layoutName],
    ),
  );
  const saveRename = useCallback(() => {
    const name = renameValue.trim();
    if (!renameTarget || !name || name === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    if (renameTarget.kind === "layout") rename.mutate(name);
    else {
      const id = renameTarget.id;
      update((draft) => {
        const item = draft.placements.find((one) => one.id === id);
        if (item) item.name = name;
      });
    }
    setRenameTarget(null);
  }, [rename, renameTarget, renameValue, update]);
  const renamePlacement = useCallback(
    (target: LayoutPlacement) => {
      openRename({ kind: "placement", id: target.id, name: target.name });
    },
    [openRename],
  );
  // One switch for the whole selection rather than a per-item toggle, so a mixed
  // selection resolves to a single predictable state.
  const toggleSelectionFlag = useCallback(
    (flag: "locked" | "visible") => {
      const current = documentRef.current;
      if (!current) return;
      const items = selectedPlacements(current, selection);
      if (!items.length) return;
      const next =
        flag === "locked"
          ? !items.some((item) => item.locked)
          : !items.every((item) => item.visible);
      update((draft) =>
        draft.placements.forEach((item) => {
          if (selection.has(item.id)) item[flag] = next;
        }),
      );
    },
    [selection, update],
  );
  // Right-click target for the canvas menu. Capture-phase handlers set this
  // before the Base UI trigger opens, so the content always matches the pointer.
  const [menuTarget, setMenuTarget] = useState<LayoutMenuTarget | null>(null);
  const openContextMenus = useRef(new Set<string>());
  const trackContextMenu = (id: string, open: boolean) => {
    if (open) openContextMenus.current.add(id);
    else openContextMenus.current.delete(id);
  };
  const openPlacementMenu = (
    _event: ReactMouseEvent<HTMLElement>,
    item: LayoutPlacement,
  ) => {
    // Right-clicking outside the current selection retargets it, so the commands in the
    // menu always act on what the user just pointed at.
    if (!selection.has(item.id)) setSelection(new Set([item.id]));
    setMenuTarget({ kind: "placement", item });
  };
  /** Plays the entrances on the canvas, as a screen does. */
  const playLayout = () => {
    playing.current?.cancel();
    if (canvasRef.current && documentRef.current)
      playing.current = playEntrances(canvasRef.current, documentRef.current);
  };
  const openSwap = (item: LayoutPlacement) => {
    const kind = swapPicker(item);
    if (!kind) return;
    swapTarget.current = item.id;
    setPicker(kind);
    setPickerOpen(true);
  };
  const applySwap = (
    previousName: string | undefined,
    make: (canvas: LayoutDocument["canvas"]) => LayoutPlacement,
    providers?: { before?: string; after?: string },
  ) =>
    update((draft) => {
      const target = draft.placements.find(
        (item) => item.id === swapTarget.current,
      );
      if (target)
        swapContent(target, make(draft.canvas), previousName, providers);
    });
  const libraryAssets = [...(contentQuery.data?.items ?? []), ...pickedAssets];
  const contentByID = new Map(
    libraryAssets.map((asset) => [asset.id, asset] as const),
  );
  /** Types a text or crops a picture where it is. */
  const editOnCanvas = (item: LayoutPlacement) => {
    const asset = item.assetId ? contentByID.get(item.assetId) : undefined;
    if (crop.begin(item, asset)) setSelection(new Set([item.id]));
    else beginTextEdit(item.id);
  };
  // A shape has nothing to edit, and it can be a shade over a photo. A
  // double-click then goes to the first layer below it that is not a shape.
  const editAtPoint = (
    item: LayoutPlacement,
    point: { clientX: number; clientY: number },
  ) => {
    const isShape = ({ primitive }: LayoutPlacement) =>
      Boolean(primitive && primitive.kind !== "text");
    const below = isShape(item)
      ? window.document
          .elementsFromPoint(point.clientX, point.clientY)
          .flatMap((element) => {
            const id = element
              .closest("[data-layout-placement]")
              ?.getAttribute("data-layout-placement");
            const placement = documentRef.current?.placements.find(
              (candidate) => candidate.id === id,
            );
            return placement && !isShape(placement) ? [placement] : [];
          })[0]
      : undefined;
    editOnCanvas(below ?? item);
  };
  const placementMenuItems = (
    target: LayoutPlacement,
    onCanvas = true,
  ): LayoutMenuEntry[] => {
    const scope = selection.has(target.id) ? selected : [target];
    const many = scope.length > 1;
    const locked = scope.some((item) => item.locked);
    const hidden = scope.some((item) => !item.visible);
    const alignable = scope.filter(
      (item) => !item.locked && !(item.groupId && selection.has(item.groupId)),
    ).length;
    return [
      ...(onCanvas &&
      target.primitive?.kind === "text" &&
      !target.primitive.binding
        ? [
            {
              label: t("editor.menuEditText"),
              icon: <TextCursorInput size={14} />,
              disabled: many || locked || hidden,
              onSelect: () => beginTextEdit(target.id),
            },
          ]
        : []),
      ...(onCanvas && target.type === "asset"
        ? [
            {
              label: t("crop.action"),
              icon: <Crop size={14} />,
              disabled: many || locked || hidden,
              onSelect: () => editOnCanvas(target),
            },
          ]
        : []),
      ...(swapPicker(target)
        ? [
            {
              label: t("swap.action"),
              icon: <Replace size={14} />,
              disabled: many || locked,
              onSelect: () => openSwap(target),
            },
          ]
        : []),
      {
        label: t("editor.menuRename"),
        icon: <Pencil size={14} />,
        disabled: many,
        onSelect: () => renamePlacement(target),
      },
      {
        label: t("editor.menuCopy"),
        icon: <Copy size={14} />,
        onSelect: copySelection,
      },
      {
        label: t("editor.menuDuplicate"),
        icon: <CopyPlus size={14} />,
        onSelect: duplicateSelection,
      },
      {
        label: t("editor.menuArrange"),
        icon: <Layers size={14} />,
        separated: true,
        submenu: [
          {
            label: t("editor.menuBringToFront"),
            icon: <ArrowUpToLine size={14} />,
            onSelect: () => arrangeSelection("front"),
          },
          {
            label: t("editor.menuBringForward"),
            icon: <ArrowUp size={14} />,
            onSelect: () => arrangeSelection("forward"),
          },
          {
            label: t("editor.menuSendBackward"),
            icon: <ArrowDown size={14} />,
            onSelect: () => arrangeSelection("backward"),
          },
          {
            label: t("editor.menuSendToBack"),
            icon: <ArrowDownToLine size={14} />,
            onSelect: () => arrangeSelection("back"),
          },
        ],
      },
      {
        label: many ? t("editor.menuAlign") : t("editor.menuAlignToCanvas"),
        icon: <AlignCenterHorizontal size={14} />,
        disabled: !alignable,
        submenu: [
          {
            label: t("editor.menuAlignLeft"),
            icon: <AlignStartVertical size={14} />,
            onSelect: () => alignSelection("left"),
          },
          {
            label: t("editor.menuAlignHCenter"),
            icon: <AlignCenterVertical size={14} />,
            onSelect: () => alignSelection("hcenter"),
          },
          {
            label: t("editor.menuAlignRight"),
            icon: <AlignEndVertical size={14} />,
            onSelect: () => alignSelection("right"),
          },
          {
            label: t("editor.menuAlignTop"),
            icon: <AlignStartHorizontal size={14} />,
            separated: true,
            onSelect: () => alignSelection("top"),
          },
          {
            label: t("editor.menuAlignVCenter"),
            icon: <AlignCenterHorizontal size={14} />,
            onSelect: () => alignSelection("vmiddle"),
          },
          {
            label: t("editor.menuAlignBottom"),
            icon: <AlignEndHorizontal size={14} />,
            onSelect: () => alignSelection("bottom"),
          },
          {
            label: t("editor.menuFillCanvas"),
            icon: <Maximize2 size={14} />,
            separated: true,
            onSelect: fillCanvas,
          },
        ],
      },
      {
        label: t("editor.menuDistribute"),
        icon: <AlignHorizontalDistributeCenter size={14} />,
        disabled: alignable < 3,
        submenu: [
          {
            label: t("editor.menuDistributeH"),
            onSelect: () => distributeSelection("horizontal"),
          },
          {
            label: t("editor.menuDistributeV"),
            onSelect: () => distributeSelection("vertical"),
          },
        ],
      },
      {
        label: t("editor.menuGroup"),
        icon: <Group size={14} />,
        disabled:
          scope.length < 2 ||
          scope.some((item) => item.primitive?.kind === "group"),
        onSelect: groupSelection,
      },
      {
        label: t("editor.menuUngroup"),
        icon: <Ungroup size={14} />,
        disabled: !scope.some((item) => item.primitive?.kind === "group"),
        onSelect: ungroupSelection,
      },
      {
        label: locked ? t("editor.menuUnlock") : t("editor.menuLock"),
        icon: locked ? <LockOpen size={14} /> : <Lock size={14} />,
        separated: true,
        onSelect: () => toggleSelectionFlag("locked"),
      },
      {
        label: hidden ? t("editor.menuShow") : t("editor.menuHide"),
        icon: hidden ? <Eye size={14} /> : <EyeOff size={14} />,
        onSelect: () => toggleSelectionFlag("visible"),
      },
      {
        label: t("editor.menuLayerSettings"),
        icon: <Settings size={14} />,
        onSelect: () => setLayersOpen(true),
      },
      {
        label: many
          ? t("editor.menuDeleteCount", { count: scope.length })
          : t("editor.menuDelete"),
        icon: <Trash2 size={14} />,
        separated: true,
        danger: true,
        onSelect: deleteSelection,
      },
    ];
  };
  const canvasMenuItems = (): LayoutMenuEntry[] => [
    {
      label: t("editor.menuAddElement"),
      icon: <Plus size={14} />,
      submenu: [
        {
          label: t("elementKinds.text"),
          icon: <Type size={14} />,
          onSelect: () => addPrimitive("text"),
        },
        {
          label: t("elementKinds.rectangle"),
          icon: <RectangleHorizontal size={14} />,
          onSelect: () => addPrimitive("rectangle"),
        },
        {
          label: t("elementKinds.circle"),
          icon: <Circle size={14} />,
          onSelect: () => addPrimitive("circle"),
        },
        {
          label: t("elementKinds.line"),
          icon: <Minus size={14} />,
          onSelect: () => addPrimitive("line"),
        },
      ],
    },
    {
      label: t("editor.menuPaste"),
      icon: <ClipboardPaste size={14} />,
      disabled: !clipboard,
      onSelect: () => void pasteClipboard(),
    },
    ...(document?.placements.some((item) => item.entrance)
      ? [
          {
            label: t("editor.menuPlayEntrances"),
            icon: <Play size={14} />,
            onSelect: playLayout,
          },
        ]
      : []),
    {
      label: t("editor.menuSelectAll"),
      icon: <BoxSelect size={14} />,
      separated: true,
      disabled: !document?.placements.length,
      onSelect: selectAll,
    },
    {
      label: t("editor.sectionSettings"),
      icon: <Settings size={14} />,
      separated: true,
      onSelect: () => setSettingsOpen(true),
    },
  ];
  /** Follows the pointer and stores what it did as one step in the history. */
  const trackPointer = (
    before: LayoutDocument,
    change: (next: LayoutDocument, pointer: PointerEvent) => boolean,
  ) => {
    let changed = false;
    const drag = (pointer: PointerEvent) => {
      const next = clone(before);
      if (!change(next, pointer) && !changed) return;
      changed = true;
      documentRef.current = next;
      setDocument(next);
    };
    const stop = () => {
      window.removeEventListener("pointermove", drag);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      setGuides(NO_GUIDES);
    };
    const finish = () => {
      stop();
      if (!changed) return;
      replaceHistory([...pastRef.current.slice(-79), before], []);
      markUnsaved();
    };
    const cancel = () => {
      stop();
      if (!changed) return;
      documentRef.current = before;
      setDocument(before);
    };
    window.addEventListener("pointermove", drag);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
  };
  /** Turns a placement around its center from the handle above it. */
  const beginRotate = (event: ReactPointerEvent, item: LayoutPlacement) => {
    if (event.button !== 0 || !documentRef.current) return;
    event.stopPropagation();
    event.preventDefault();
    const center = {
      x: item.x + item.width / 2,
      y: item.y + item.height / 2,
    };
    trackPointer(clone(documentRef.current), (next, pointer) => {
      const point = canvasPoint(pointer);
      const target = next.placements.find((p) => p.id === item.id);
      if (!point || !target) return false;
      const angle = rotationAt(center, point, {
        snap: snap && !pointer.ctrlKey && !pointer.metaKey,
        steps: pointer.shiftKey,
      });
      if (angle) target.rotation = angle;
      else delete target.rotation;
      keepOnCanvas(target, next.canvas);
      return angle !== (item.rotation ?? 0);
    });
  };
  const beginMove = (
    event: ReactPointerEvent,
    item: LayoutPlacement,
    handle?: ResizeHandle,
  ) => {
    if (isAppleControlClick(event)) return;
    if (beginPan(event)) return;
    event.stopPropagation();
    if (activeTool) {
      beginToolDraw(event);
      return;
    }
    // Right- and middle-clicks must not start a drag: their pointerup would otherwise
    // push an undo entry and mark the layout dirty without anything having moved.
    if (event.button !== 0) return;
    if (item.locked) {
      // A locked layer acts as part of the stage, so a locked background does
      // not get in the way of a selection.
      if (event.pointerType === "touch") beginPan(event, true);
      else beginAreaSelect(event);
      return;
    }
    event.preventDefault();
    const sourceDocument = documentRef.current;
    if (!sourceDocument || !canvasRef.current) return;
    const active = selection.has(item.id)
      ? new Set(selection)
      : new Set(event.shiftKey ? [...selection, item.id] : [item.id]);
    if (!selection.has(item.id)) setSelection(active);
    const startPointer = { x: event.clientX, y: event.clientY };
    const { canvas } = sourceDocument;
    const beforeDocument = clone(sourceDocument);
    const initial = new Map(beforeDocument.placements.map((p) => [p.id, p]));
    const before = initial.get(item.id) ?? item;
    const bounds = canvasRef.current.getBoundingClientRect();
    const unitsPerPixel = canvas.width / bounds.width;
    const reach = SNAP_REACH_PIXELS * unitsPerPixel;
    // A resize changes the dragged item and the members of its group only. A
    // move carries every selected item with the members of every selected group,
    // so a group box never leaves its members behind.
    const moving = withDescendants(
      beforeDocument.placements,
      handle ? [item.id] : active,
    );
    const targets = snapTargets(beforeDocument, moving, safeArea);
    const move = handle
      ? resizeBy(beforeDocument, before, handle, moving)
      : moveBy(beforeDocument, before, active);
    trackPointer(beforeDocument, (next, pointer) => {
      const dx = (pointer.clientX - startPointer.x) * unitsPerPixel;
      const dy = (pointer.clientY - startPointer.y) * unitsPerPixel;
      // Holding Ctrl or Cmd places an item freely for this drag.
      const snapping = snap && !pointer.ctrlKey && !pointer.metaKey;
      const box = move(
        next,
        { dx, dy },
        {
          keepRatio: pointer.shiftKey,
          snap: snapping ? { targets, reach } : undefined,
        },
      );
      setGuides(
        // The sides of a turned box do not line up with anything.
        snapping && !(handle && before.rotation)
          ? guidesFor(box, targets, handle)
          : NO_GUIDES,
      );
      return dx !== 0 || dy !== 0;
    });
  };
  const onEditorKey = useEffectEvent((event: KeyboardEvent) => {
    // Base UI owns the keyboard for the lifetime of an open context menu.
    if (openContextMenus.current.size > 0) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void save();
      return;
    }
    const controlCommand =
      (event.ctrlKey || event.metaKey) &&
      isEditorCommandShortcutTarget(event.target);
    if (
      event.defaultPrevented ||
      (isInteractiveShortcutTarget(event.target) && !controlCommand)
    )
      return;
    if (event.key === "Escape" && activeToolRef.current) {
      setActiveTool(null);
      return;
    }
    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.key === "/" || event.key.toLowerCase() === "a") &&
      !window.document.querySelector('[role="dialog"]')
    ) {
      event.preventDefault();
      setAddMenuOpen(true);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") {
      event.preventDefault();
      duplicateSelection();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
      copySelection();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
      void pasteClipboard();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectAll();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g") {
      event.preventDefault();
      if (event.shiftKey) ungroupSelection();
      else groupSelection();
      return;
    }
    // The bracket shortcuts mirror the Arrange submenu, with Shift for the extremes.
    // Shift rewrites the key on most layouts, so both faces of the bracket count.
    if (event.ctrlKey || event.metaKey) {
      const forward = event.key === "]" || event.key === "}";
      const backward = event.key === "[" || event.key === "{";
      if (forward || backward) {
        event.preventDefault();
        arrangeSelection(
          event.shiftKey
            ? forward
              ? "front"
              : "back"
            : forward
              ? "forward"
              : "backward",
        );
        return;
      }
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      deleteSelection();
      return;
    }
    if (event.key === "Enter" && selection.size === 1) {
      const [selectedId] = selection;
      event.preventDefault();
      const target = documentRef.current?.placements.find(
        (item) => item.id === selectedId,
      );
      if (target) editOnCanvas(target);
      return;
    }
    const delta = event.shiftKey ? 10 : 1;
    if (
      ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
    ) {
      event.preventDefault();
      // update() runs this once, outside React; it is not a state updater.
      // react-doctor-disable-next-line react-doctor/no-impure-state-updater
      mutateSelected((item) => {
        const current = documentRef.current;
        if (!current) return;
        if (item.locked) return;
        if (event.key === "ArrowLeft") item.x -= delta;
        if (event.key === "ArrowRight") item.x += delta;
        if (event.key === "ArrowUp") item.y -= delta;
        if (event.key === "ArrowDown") item.y += delta;
        keepOnCanvas(item, current.canvas);
      });
    }
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => onEditorKey(event);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (layoutQuery.isError)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t("editor.unavailableTitle")}</EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <Link
            className={buttonVariants({ variant: "secondary" })}
            to="/layouts"
          >
            {t("editor.unavailableBack")}
          </Link>
        </EmptyContent>
      </Empty>
    );
  if (layoutQuery.isLoading || !document)
    return (
      <div
        className="grid gap-3"
        aria-busy="true"
        aria-label={t("editor.loadingLabel")}
      >
        <Skeleton className="h-12" />
        <Skeleton className="h-[60vh]" />
      </div>
    );
  const publishedRevision = layoutQuery.data?.publishedRevision;
  const publicationLabel = layoutQuery.data?.isTemplate
    ? t("templates.badge")
    : !publishedRevision
      ? t("library.publicationDraft")
      : layoutQuery.data?.hasUnpublishedChanges || saveState !== "saved"
        ? t("library.publicationChanges")
        : t("library.publicationPublished", { revision: publishedRevision });
  const isTemplate = Boolean(layoutQuery.data?.isTemplate);
  const publishDisabled =
    isTemplate ||
    saveState !== "saved" ||
    publish.isPending ||
    zoneIssues.issues.length > 0;
  const requestPublish = () => {
    if (
      canSubmit &&
      !publishDisabled &&
      !savingRef.current &&
      savedChangeVersionRef.current === changeVersionRef.current
    ) {
      publish.mutate();
    }
  };
  const libraryPlaylists = [
    ...(playlistsQuery.data?.items ?? []),
    ...pickedPlaylists,
  ];
  const playlistByID = new Map(
    libraryPlaylists.map((playlist) => [playlist.id, playlist] as const),
  );
  const openChooser = (kind: NonNullable<typeof picker>) => {
    setAddMenuOpen(false);
    setPicker(kind);
    setPickerOpen(true);
  };
  const backgroundAsset = document.canvas.backgroundAssetId
    ? (contentByID.get(document.canvas.backgroundAssetId) ??
      backgroundQuery.data)
    : undefined;
  const dataSources = dataSourcesQuery.data?.items ?? [];
  const addLibraryItem = (
    item: LayoutLibraryItem,
    position?: { x: number; y: number },
  ) => {
    if (item.kind === "asset") addContent(item.asset, position);
    else void addPlaylistZone(item.playlist, position);
  };

  const dropLibraryItem = (event: ReactDragEvent<HTMLDivElement>) => {
    const serialized = event.dataTransfer.getData(
      "application/x-tilecast-layout-library",
    );
    if (!serialized || !document || !canvasRef.current) return;
    event.preventDefault();
    let reference: { kind: LayoutLibraryItem["kind"]; id: string };
    try {
      reference = JSON.parse(serialized) as typeof reference;
    } catch {
      return;
    }
    const item = recentLibraryItems.find((candidate) =>
      candidate.kind === "asset"
        ? reference.kind === "asset" && candidate.asset.id === reference.id
        : reference.kind === "playlist" &&
          candidate.playlist.id === reference.id,
    );
    if (!item) return;
    const bounds = canvasRef.current.getBoundingClientRect();
    addLibraryItem(item, {
      x: ((event.clientX - bounds.left) / bounds.width) * document.canvas.width,
      y:
        ((event.clientY - bounds.top) / bounds.height) * document.canvas.height,
    });
  };
  const openPreview = () => {
    if (nativePresentations) {
      // Save first, as the popup does, so the preview shows this draft.
      void (async () => {
        if (!(await save())) return;
        await openNativePresentation({
          path:
            presentationPath("layout-preview", id) +
            "?date=" +
            encodeURIComponent(localDateInputValue()),
          title: t("layouts:editor.previewTitle", {
            name: layoutQuery.data?.name ?? "",
          }),
          size: "full",
        });
      })();
      return;
    }
    const popup = window.open(
      "about:blank",
      "tilecast-layout-preview-" + id,
      "popup=yes,width=1280,height=800,resizable=yes,scrollbars=no",
    );
    if (!popup) return;
    popup.opener = null;
    void (async () => {
      const saved = await save();
      if (!saved) {
        popup.close();
        return;
      }
      const date = localDateInputValue();
      popup.location.replace(
        (__PUBLIC_DEMO__ ? "/demo/#/layouts/" : "/layouts/") +
          encodeURIComponent(id) +
          "/preview?date=" +
          encodeURIComponent(date),
      );
      popup.focus();
    })();
  };
  const openHistory = () => {
    setHistoryOpen(true);
  };
  /** Saves the pending edits, after the save that is running. */
  const saveNow = async () => {
    while (savingRef.current)
      // Each check waits for the save that is running.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    return save();
  };
  const saveTemplate = async () => {
    if (await saveNow())
      saveAsTemplate.mutate({ id, name: layoutQuery.data?.name ?? "" });
  };
  const openEditor = async (path: string) => {
    if (await saveNow()) void navigate(path);
  };
  const hasLinks = Boolean(document && hasTapActions(document));
  // The Server reads the links from the saved draft.
  const openPageMap = async () => {
    if (await saveNow()) setPageMapOpen(true);
  };
  const layoutUsage = layoutQuery.data && (
    <UsedByPanel
      emptyMessage={t("editor.usageEmpty")}
      groups={[
        {
          label: t("editor.usageScreens"),
          items: layoutQuery.data.usage.screens,
          to: (screenId) => `/screens/${screenId}`,
        },
        {
          label: t("editor.usageSchedules"),
          items: layoutQuery.data.usage.schedules,
          to: (scheduleId) => `/schedules/${scheduleId}`,
        },
        {
          label: t("editor.usageCampaigns"),
          items: layoutQuery.data.usage.campaigns,
          to: (campaignId) => `/campaigns/${campaignId}`,
        },
        {
          label: t("tap.linkedFrom"),
          items: layoutQuery.data.usage.linkedFrom,
          to: (layoutId) => `/layouts/${layoutId}`,
        },
        {
          label: t("tap.startPageOf"),
          items: layoutQuery.data.usage.startPageOf,
          to: (playlistId) => `/playlists/${playlistId}`,
        },
      ]}
    />
  );
  const primaryProvider = primary?.widgetId
    ? contentByID.get(primary.widgetId)?.widget?.provider
    : undefined;
  const tapOwner =
    primary && document ? tapActionOwner(document, primary) : undefined;
  const itemKind = (item: LayoutPlacement) => item.primitive?.kind ?? item.type;
  const placementInspector = primary && (
    <PlacementInspector
      item={primary}
      content={
        primary.widgetId
          ? contentByID.get(primary.widgetId)
          : primary.assetId
            ? contentByID.get(primary.assetId)
            : undefined
      }
      playlist={
        primary.playlistId ? playlistByID.get(primary.playlistId) : undefined
      }
      zoneIssue={zoneIssues.byPlacement.get(primary.id)}
      dataSources={dataSources}
      details={
        recordSourceId
          ? {
              dataSourceId: recordSourceId,
              fields: recordFieldsQuery.data ?? [],
              widgetUsesSource: widgetUsesSource(
                definitionsQuery.data,
                primary.widgetId
                  ? contentByID.get(primary.widgetId)
                  : undefined,
                recordSourceId,
              ),
            }
          : undefined
      }
      update={(change) => mutateSelected(change)}
      arrange={arrangeSelection}
      group={groupSelection}
      ungroup={ungroupSelection}
      canGroup={selection.size > 1}
      rotate={(degrees) =>
        update((draft) => {
          for (const item of draft.placements) {
            if (!selection.has(item.id) || !canRotate(item)) continue;
            const angle = Math.min(180, Math.max(-180, degrees || 0));
            if (angle) item.rotation = angle;
            else delete item.rotation;
            keepOnCanvas(item, draft.canvas);
          }
        })
      }
      replaceContent={
        selection.size === 1 && !primary.locked && swapPicker(primary)
          ? () => openSwap(primary)
          : undefined
      }
      crop={
        selection.size === 1 && canCrop(primary)
          ? () => editOnCanvas(primary)
          : undefined
      }
      playEntrances={playLayout}
      staggerEntrances={
        selection.size > 1
          ? () =>
              update((draft) =>
                staggerEntrances(
                  draft.placements.filter((item) => selection.has(item.id)),
                ),
              )
          : undefined
      }
      sameKind={selected.every((item) => itemKind(item) === itemKind(primary))}
      openSections={inspectorSections}
      onOpenSectionsChange={setInspectorSections}
      tapSummary={
        tapOwner === "separate"
          ? undefined
          : t(tapActionLabelKeys[tapKindOf(tapOwner)])
      }
      tapAction={
        selection.size === 1 ? (
          <TapActionFields
            key={primary.id}
            item={primary}
            contentOf={(widgetId) => contentByID.get(widgetId)}
            document={document}
            layoutId={id}
            layoutName={layoutQuery.data?.name ?? ""}
            webContent={
              primaryProvider === "website" || primaryProvider === "youtube"
            }
            update={(placementId, change) =>
              update((draft) => {
                const target = draft.placements.find(
                  (placement) => placement.id === placementId,
                );
                if (target) change(target);
              })
            }
            open={(path) => void openEditor(path)}
          />
        ) : undefined
      }
    />
  );
  const layoutSettings = (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-3">
      <CanvasInspector
        document={document}
        detailsSources={recordSources(dataSources, definitionsQuery.data)}
        opened={Boolean(
          layoutQuery.data?.usage.linkedFrom.length ||
          layoutQuery.data?.usage.startPageOf.length,
        )}
        update={update}
        background={backgroundAsset}
        chooseBackground={() => openChooser("background")}
        openPageMap={() => void openPageMap()}
      />
      {layoutUsage && (
        <>
          <Separator />
          {layoutUsage}
        </>
      )}
    </div>
  );
  const layersPanel = (
    <>
      <LayoutPaneHeading
        title={t("editor.sectionLayers")}
        meta={String(document.placements.length)}
      />
      <LayersPanel
        placements={document.placements}
        selection={selection}
        onSelect={setSelection}
        onToggle={(placementId, flag) =>
          update((draft) => {
            const target = draft.placements.find(
              (item) => item.id === placementId,
            );
            if (target) target[flag] = !target[flag];
          })
        }
        onReorder={(moving, targetId, side) =>
          update((draft) =>
            moveLayers(draft.placements, moving, targetId, side),
          )
        }
        onStep={(placementId, direction) =>
          update((draft) =>
            arrangePlacements(
              draft.placements,
              new Set([placementId]),
              direction,
            ),
          )
        }
        onContextMenu={openPlacementMenu}
        onMenuOpenChange={trackContextMenu}
        menu={(item) => (
          <LayoutEditorMenuEntries items={placementMenuItems(item, false)} />
        )}
      />
      {!document.placements.length && (
        <Empty className="m-3 border border-dashed p-4 md:p-4">
          <EmptyHeader>
            <EmptyDescription className="text-xs">
              {t("editor.layersEmpty")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </>
  );

  const selectionBounds = boundsOf(selected.map(coveredBox));
  // One layer that can turn has its handle in between.
  const turnable =
    selected.length === 1 && canRotate(selected[0]!) && !selected[0]!.locked;
  // A layer that is turned keeps its own size.
  const selectionSize = selected.length === 1 ? selected[0]! : selectionBounds;
  const selectionBox = selected.length
    ? {
        x: selectionBounds.x,
        y: selectionBounds.y,
        right: selectionBounds.x + selectionBounds.width,
        bottom: selectionBounds.y + selectionBounds.height,
      }
    : undefined;
  const placementIcon = (item: LayoutPlacement) =>
    item.primitive?.kind === "text" ? (
      <Type aria-hidden="true" />
    ) : item.primitive?.kind === "group" ? (
      <Group aria-hidden="true" />
    ) : item.widgetId ? (
      <AppWindow aria-hidden="true" />
    ) : item.playlistId ? (
      <ListVideo aria-hidden="true" />
    ) : item.assetId ? (
      <ImageIcon aria-hidden="true" />
    ) : (
      <BoxSelect aria-hidden="true" />
    );
  const armTool = (kind: LayoutPrimitive["kind"]) => {
    setAddMenuOpen(false);
    setSelection(new Set());
    setActiveTool(kind);
    window.requestAnimationFrame(() => {
      canvasRef.current
        ?.closest<HTMLElement>(".layout-stage-scroll")
        ?.focus({ preventScroll: true });
    });
  };
  const dockButtonClass = "size-9 rounded-md text-muted-foreground";
  const addMenu = (
    <Popover
      open={addMenuOpen}
      onOpenChange={(open) => {
        setAddMenuOpen(open);
        if (!open) setAddMenuQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="icon"
            className={cn(
              "size-9 rounded-md",
              addMenuOpen && "ring-3 ring-foreground/20",
            )}
            aria-label={t("editor.addTitle")}
            title={t("editor.addTitle")}
            aria-keyshortcuts="A /"
          />
        }
      >
        <Plus
          aria-hidden="true"
          className={cn(
            "transition-transform duration-(--tc-motion-standard) ease-(--tc-ease-standard) motion-reduce:transition-none",
            addMenuOpen && "rotate-45",
          )}
        />
      </PopoverTrigger>
      <PopoverContent
        side={desktop ? "right" : "bottom"}
        align="start"
        sideOffset={8}
        aria-label={t("editor.addTitle")}
        className="w-[min(18.75rem,calc(100vw-2rem))] gap-0 rounded-xl p-1"
      >
        <Command>
          <CommandInput
            autoFocus
            value={addMenuQuery}
            onValueChange={setAddMenuQuery}
            placeholder={t("editor.addPlaceholder")}
          />
          <CommandList className="max-h-96">
            <CommandEmpty>{t("editor.addEmpty")}</CommandEmpty>
            <CommandGroup heading={t("editor.addGroupContent")}>
              {(
                [
                  [
                    "media",
                    t("editor.addMedia"),
                    t("editor.addMediaHint"),
                    ImageIcon,
                  ],
                  [
                    "widgets",
                    t("editor.addWidget"),
                    t("editor.addWidgetHint"),
                    Blocks,
                  ],
                  [
                    "playlists",
                    t("editor.addPlaylist"),
                    t("editor.addPlaylistHint"),
                    ListVideo,
                  ],
                ] as const
              ).map(([kind, label, hint, Icon]) => (
                <CommandItem
                  key={kind}
                  value={`${label} ${hint}`}
                  onSelect={() => openChooser(kind)}
                >
                  <Icon aria-hidden="true" />
                  {label}
                  <CommandShortcut className="tracking-normal">
                    {hint}
                  </CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
            {recentLibraryItems.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup
                  heading={`${t("editor.shelfRecent")} · ${t("editor.addRecentHint")}`}
                >
                  {recentLibraryItems.map((item) => {
                    const asset =
                      item.kind === "asset" ? item.asset : undefined;
                    const playlist =
                      item.kind === "playlist" ? item.playlist : undefined;
                    const name = asset?.name ?? playlist?.name ?? "";
                    return (
                      <CommandItem
                        key={`${item.kind}-${asset?.id ?? playlist?.id}`}
                        value={`${name} ${asset?.type ?? "playlist"}`}
                        draggable
                        title={t("editor.shelfAdd", { name })}
                        onDragStart={(
                          event: ReactDragEvent<HTMLDivElement>,
                        ) => {
                          event.dataTransfer.effectAllowed = "copy";
                          event.dataTransfer.setData(
                            "application/x-tilecast-layout-library",
                            JSON.stringify({
                              kind: item.kind,
                              id: asset?.id ?? playlist?.id,
                            }),
                          );
                        }}
                        onSelect={() => {
                          setAddMenuOpen(false);
                          addLibraryItem(item);
                        }}
                        className="h-10"
                      >
                        <span className="flex h-6.5 w-10 shrink-0 items-center justify-center overflow-hidden rounded-sm border bg-muted text-muted-foreground">
                          {asset?.thumbnailUrl ? (
                            <img
                              src={asset.thumbnailUrl}
                              alt=""
                              draggable={false}
                              className="size-full object-cover"
                            />
                          ) : asset?.type === "widget" ? (
                            <AppWindow aria-hidden="true" />
                          ) : playlist ? (
                            <ListVideo aria-hidden="true" />
                          ) : (
                            <ImageIcon aria-hidden="true" />
                          )}
                        </span>
                        <span className="grid min-w-0 flex-1 gap-0 leading-tight">
                          <span className="truncate text-sm font-medium">
                            {name}
                          </span>
                          <span className="truncate text-xs text-muted-foreground">
                            {playlist
                              ? t("common:count.items", {
                                  count: playlist.itemCount,
                                })
                              : asset?.type === "widget"
                                ? t("editor.recentWidget")
                                : asset?.type === "video"
                                  ? tContent("media.type.video")
                                  : tContent("media.type.image")}
                          </span>
                        </span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              </>
            )}
            <CommandSeparator />
            <CommandGroup className="**:[[cmdk-group-items]]:grid **:[[cmdk-group-items]]:grid-cols-4 **:[[cmdk-group-items]]:gap-0.5">
              {(
                [
                  ["text", t("elementKinds.text"), Type],
                  [
                    "rectangle",
                    t("elementKinds.rectangle"),
                    RectangleHorizontal,
                  ],
                  ["circle", t("elementKinds.circle"), Circle],
                  ["line", t("elementKinds.line"), Minus],
                ] as const
              ).map(([kind, label, Icon]) => (
                <CommandItem
                  key={kind}
                  value={`${label} tool shape`}
                  onSelect={() => armTool(kind)}
                  className="flex-col gap-1 py-2 text-xs font-medium"
                >
                  <Icon aria-hidden="true" />
                  {label}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
  const dock = (
    <div
      role="toolbar"
      aria-label={t("editor.dockLabel")}
      aria-orientation={desktop ? "vertical" : "horizontal"}
      className={cn(
        "absolute top-3 left-3 z-20 flex gap-0.5 rounded-xl border bg-card p-1 shadow-md",
        desktop ? "flex-col" : "flex-row",
      )}
    >
      {addMenu}
      {desktop ? (
        <Popover open={layersOpen} onOpenChange={setLayersOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(dockButtonClass, layersOpen && "bg-muted")}
                aria-label={t("editor.sectionLayers")}
                title={t("editor.sectionLayers")}
              />
            }
          >
            <Layers aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent
            side="right"
            align="start"
            sideOffset={8}
            aria-label={t("editor.sectionLayers")}
            className="max-h-[70vh] w-72 gap-0 overflow-y-auto p-0"
          >
            {layersPanel}
          </PopoverContent>
        </Popover>
      ) : (
        <Sheet open={layersOpen} onOpenChange={setLayersOpen}>
          <SheetTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(dockButtonClass, layersOpen && "bg-muted")}
                aria-label={t("editor.sectionLayers")}
                title={t("editor.sectionLayers")}
              />
            }
          >
            <Layers aria-hidden="true" />
          </SheetTrigger>
          <SheetContent
            side="left"
            className="w-[min(20rem,88vw)] gap-0 overflow-y-auto"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>{t("editor.sectionLayers")}</SheetTitle>
            </SheetHeader>
            {/* The heading's layer count stays clear of the close button. */}
            <div className="[&>div:first-child]:pe-12">{layersPanel}</div>
          </SheetContent>
        </Sheet>
      )}
      {desktop && <Separator className="my-0.5" />}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(dockButtonClass, activeTool === "text" && "bg-muted")}
        aria-label={t("elementKinds.text")}
        aria-pressed={activeTool === "text"}
        title={t("elementKinds.text")}
        onClick={() =>
          activeTool === "text" ? setActiveTool(null) : armTool("text")
        }
      >
        <Type aria-hidden="true" />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(
                dockButtonClass,
                activeTool && activeTool !== "text" && "bg-muted",
              )}
              aria-label={t("editor.dockShape")}
              title={t("editor.dockShape")}
            />
          }
        >
          <Square aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" sideOffset={8}>
          <DropdownMenuItem onClick={() => armTool("rectangle")}>
            <RectangleHorizontal aria-hidden="true" />
            {t("elementKinds.rectangle")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => armTool("circle")}>
            <Circle aria-hidden="true" />
            {t("elementKinds.circle")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => armTool("line")}>
            <Minus aria-hidden="true" />
            {t("elementKinds.line")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(dockButtonClass, settingsOpen && "bg-muted")}
        aria-label={t("editor.sectionSettings")}
        aria-pressed={settingsOpen}
        title={t("editor.sectionSettings")}
        onClick={() => {
          setSelection(new Set());
          if (desktop) {
            setSettingsOpen((open) => !open);
          } else {
            setSettingsOpen(true);
            setMobileInspectorOpen(true);
          }
        }}
      >
        <MonitorCog aria-hidden="true" />
      </Button>
    </div>
  );
  /** Says what the inspector edits. One item can be renamed in place. */
  const inspectorSubject = primary && (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0">
      {selected.length > 1 ? (
        <>
          <BoxSelect aria-hidden="true" />
          <span className="truncate text-sm font-medium text-foreground">
            {t("editor.selectedCount", { count: selected.length })}
          </span>
        </>
      ) : (
        <>
          {placementIcon(primary)}
          <Input
            aria-label={t("inspector.layerName")}
            title={t("inspector.layerName")}
            className="h-8 border-transparent bg-transparent px-1.5 font-medium text-foreground shadow-none hover:border-input dark:bg-transparent"
            value={primary.name}
            onChange={(event) =>
              // mutateSelected() runs this once on a copy, outside React; it
              // is not a state updater.
              // react-doctor-disable-next-line react-doctor/no-impure-state-updater
              mutateSelected((item) => (item.name = event.target.value))
            }
          />
        </>
      )}
    </div>
  );
  const inspectorCard = desktop && (primary || settingsOpen) && (
    <aside
      aria-label={
        primary ? t("editor.panesInspector") : t("editor.sectionSettings")
      }
      className="absolute top-3 right-3 z-20 flex max-h-[calc(100%-24px)] w-70 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-md"
    >
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <h2
          className={
            primary ? "sr-only" : "min-w-0 flex-1 truncate text-sm font-medium"
          }
        >
          {primary
            ? t("editor.panesInspectorTitle")
            : t("editor.sectionSettings")}
        </h2>
        {inspectorSubject}
        {primary ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-expanded={!inspectorCollapsed}
            aria-label={
              inspectorCollapsed
                ? t("editor.inspectorExpand")
                : t("editor.inspectorCollapse")
            }
            onClick={() => setInspectorCollapsed((value) => !value)}
          >
            {inspectorCollapsed ? (
              <ChevronDown aria-hidden="true" />
            ) : (
              <ChevronUp aria-hidden="true" />
            )}
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("common:actions.close")}
            onClick={() => setSettingsOpen(false)}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      {!(primary && inspectorCollapsed) && (
        <div className="min-h-0 overflow-y-auto border-t">
          {primary ? (
            <div className="p-3">{placementInspector}</div>
          ) : (
            layoutSettings
          )}
        </div>
      )}
    </aside>
  );
  const mobileInspectorSheet = !desktop && (primary || settingsOpen) && (
    <Sheet
      open={mobileInspectorOpen}
      onOpenChange={(open) => {
        setMobileInspectorOpen(open);
        if (!open && settingsOpen) setSettingsOpen(false);
      }}
    >
      <SheetContent
        side="bottom"
        // The name field comes first; focus there would open the keyboard.
        initialFocus={mobileInspectorBody}
        className="max-h-[78dvh] gap-0 overflow-hidden rounded-t-xl"
      >
        <SheetHeader className="border-b">
          <SheetTitle className={primary ? "sr-only" : "truncate"}>
            {primary
              ? t("editor.panesInspectorTitle")
              : t("editor.sectionSettings")}
          </SheetTitle>
          {primary && <div className="flex pe-10">{inspectorSubject}</div>}
        </SheetHeader>
        <div
          ref={mobileInspectorBody}
          tabIndex={-1}
          className="min-h-0 overflow-y-auto outline-none"
        >
          {primary ? (
            <div className="p-3">{placementInspector}</div>
          ) : (
            layoutSettings
          )}
        </div>
      </SheetContent>
    </Sheet>
  );

  const textEditItem = document.placements.find(
    (item) => item.id === textEdit?.id,
  );
  const selectionOverlay = selectionBox &&
    !activeTool &&
    !textEdit &&
    !cropSession && (
      <div className="pointer-events-none absolute inset-0 z-[1000]">
        <div
          role="toolbar"
          aria-label={t("editor.selectionToolbar")}
          className={cn(
            "pointer-events-auto absolute -translate-x-1/2",
            !desktop && "bottom-14 left-1/2",
          )}
          style={
            desktop
              ? {
                  left:
                    ((selectionBox.x + selectionBox.right) / 2) * view.zoom +
                    view.panX,
                  top: Math.max(
                    8,
                    selectionBox.y * view.zoom +
                      view.panY -
                      (turnable ? 96 : 48),
                  ),
                }
              : undefined
          }
          onPointerDown={(event) => event.stopPropagation()}
        >
          <ButtonGroup
            className={cn(
              "rounded-lg bg-background shadow-md",
              !desktop && "hidden",
            )}
          >
            <ButtonGroupText className="max-w-40 gap-1.5 bg-background">
              {primary && placementIcon(primary)}
              <span className="truncate">
                {selected.length > 1
                  ? t("editor.selectedCount", { count: selected.length })
                  : primary?.name}
              </span>
            </ButtonGroupText>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t("editor.toolbarCenter")}
              title={t("editor.toolbarCenter")}
              onClick={() =>
                // update() runs this once, outside React; it is not a state updater.
                // react-doctor-disable-next-line react-doctor/no-impure-state-updater
                mutateSelected((item) => {
                  if (!item.locked)
                    item.x = (document.canvas.width - item.width) / 2;
                })
              }
            >
              <AlignCenterVertical aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t("editor.toolbarFront")}
              title={t("editor.toolbarFront")}
              onClick={() => arrangeSelection("front")}
            >
              <ArrowUpToLine aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t("editor.menuDuplicate")}
              title={t("editor.menuDuplicate")}
              onClick={duplicateSelection}
            >
              <Copy aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={
                primary?.locked ? t("editor.menuUnlock") : t("editor.menuLock")
              }
              title={
                primary?.locked ? t("editor.menuUnlock") : t("editor.menuLock")
              }
              aria-pressed={primary?.locked}
              onClick={() => toggleSelectionFlag("locked")}
            >
              {primary?.locked ? (
                <Lock aria-hidden="true" />
              ) : (
                <LockOpen aria-hidden="true" />
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="text-destructive"
              aria-label={t("editor.menuDelete")}
              title={t("editor.menuDelete")}
              onClick={deleteSelection}
            >
              <Trash2 aria-hidden="true" />
            </Button>
            {primary && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={t("editor.toolbarMore")}
                      title={t("editor.toolbarMore")}
                    />
                  }
                >
                  <Ellipsis aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="min-w-48"
                  finalFocus={focusAfterMenu}
                >
                  {placementMenuItems(primary).map((entry) =>
                    entry.submenu ? null : (
                      <Fragment key={entry.label}>
                        {entry.separated && <DropdownMenuSeparator />}
                        <DropdownMenuItem
                          variant={entry.danger ? "destructive" : "default"}
                          disabled={entry.disabled}
                          onClick={entry.onSelect}
                        >
                          {entry.icon}
                          {entry.label}
                        </DropdownMenuItem>
                      </Fragment>
                    ),
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </ButtonGroup>
          {!desktop && (
            <ButtonGroup className="rounded-lg bg-background shadow-md">
              <ButtonGroupText className="max-w-28 gap-1.5 bg-background">
                {primary && placementIcon(primary)}
                <span className="truncate">
                  {selected.length > 1
                    ? t("editor.selectedCount", { count: selected.length })
                    : primary?.name}
                </span>
              </ButtonGroupText>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("editor.panesInspectorTitle")}
                title={t("editor.panesInspectorTitle")}
                onClick={() => setMobileInspectorOpen(true)}
              >
                <Settings aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("editor.menuDuplicate")}
                title={t("editor.menuDuplicate")}
                onClick={duplicateSelection}
              >
                <Copy aria-hidden="true" />
              </Button>
              {primary && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label={t("editor.toolbarMore")}
                        title={t("editor.toolbarMore")}
                      />
                    }
                  >
                    <Ellipsis aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="min-w-48"
                    finalFocus={focusAfterMenu}
                  >
                    {placementMenuItems(primary).map((entry) =>
                      entry.submenu ? null : (
                        <Fragment key={`${entry.label}-mobile`}>
                          {entry.separated && <DropdownMenuSeparator />}
                          <DropdownMenuItem
                            variant={entry.danger ? "destructive" : "default"}
                            disabled={entry.disabled}
                            onClick={entry.onSelect}
                          >
                            {entry.icon}
                            {entry.label}
                          </DropdownMenuItem>
                        </Fragment>
                      ),
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </ButtonGroup>
          )}
        </div>
        <span
          className="absolute -translate-x-1/2 rounded-sm bg-blue-500 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-white"
          style={{
            left:
              ((selectionBox.x + selectionBox.right) / 2) * view.zoom +
              view.panX,
            top: selectionBox.bottom * view.zoom + view.panY + 8,
          }}
        >
          {Math.round(selectionSize.width)} × {Math.round(selectionSize.height)}
        </span>
      </div>
    );
  const draftBox = toolDraft && (
    <div
      className="pointer-events-none absolute z-[1000] border border-blue-500 bg-blue-500/10"
      style={{
        left: `${(Math.min(toolDraft.x0, toolDraft.x1) / document.canvas.width) * 100}%`,
        top: `${(Math.min(toolDraft.y0, toolDraft.y1) / document.canvas.height) * 100}%`,
        width: `${(Math.abs(toolDraft.x1 - toolDraft.x0) / document.canvas.width) * 100}%`,
        height: `${(Math.abs(toolDraft.y1 - toolDraft.y0) / document.canvas.height) * 100}%`,
      }}
    />
  );

  const stage = (
    <main className="layout-stage">
      {dock}
      {inspectorCard}
      {mobileInspectorSheet}
      {activeTool && (
        <div
          role="status"
          className={cn(
            "absolute left-1/2 z-20 -translate-x-1/2 rounded-md border bg-card px-3 py-1.5 text-sm shadow-md",
            desktop ? "top-3" : "top-16",
          )}
        >
          {t("editor.toolArmed")}
        </div>
      )}
      <div
        className={cn(
          "absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2",
          !desktop && "hidden",
        )}
      >
        <ButtonGroup aria-label={t("editor.zoomLabel")}>
          <Button
            variant="outline"
            size="sm"
            onClick={zoomOut}
            title={t("editor.zoomOut")}
            aria-label={t("editor.zoomOut")}
          >
            <ZoomOut size={16} aria-hidden="true" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  className="w-16 tabular-nums"
                  aria-label={t("editor.zoomPresets")}
                  title={t("editor.zoomPresets")}
                />
              }
            >
              <span aria-live="polite">{Math.round(zoom * 100)}%</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="center" className="min-w-32">
              <DropdownMenuItem onClick={() => fitZoom()}>
                {t("editor.zoomFit")}
              </DropdownMenuItem>
              {[0.5, 1, 2].map((preset) => (
                <DropdownMenuItem key={preset} onClick={() => zoomTo(preset)}>
                  {Math.round(preset * 100)}%
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="outline"
            size="sm"
            onClick={zoomIn}
            title={t("editor.zoomIn")}
            aria-label={t("editor.zoomIn")}
          >
            <ZoomIn size={16} aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => fitZoom()}
            title={t("editor.zoomFit")}
            aria-label={t("editor.zoomFit")}
          >
            <Scan size={16} aria-hidden="true" />
          </Button>
        </ButtonGroup>
        <div className="flex items-center gap-1">
          {(
            [
              [
                "snap",
                snap,
                setSnap,
                t("editor.snapLabel"),
                t(snap ? "editor.snapOn" : "editor.snapOff"),
                Magnet,
              ],
              [
                "safe-area",
                safeArea,
                setSafeArea,
                t("editor.safeAreaLabel"),
                t(safeArea ? "editor.safeAreaOn" : "editor.safeAreaOff"),
                SquareDashed,
              ],
            ] as const
          ).map(([key, pressed, setPressed, label, state, Icon]) => (
            <Tooltip key={key}>
              <TooltipTrigger
                render={
                  <Toggle
                    variant="outline"
                    size="sm"
                    pressed={pressed}
                    onPressedChange={setPressed}
                    className="border-input bg-background text-muted-foreground shadow-xs hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground"
                  />
                }
              >
                <Icon
                  aria-hidden="true"
                  className={cn(!pressed && "opacity-50")}
                />
                {label}
              </TooltipTrigger>
              <TooltipContent>{state}</TooltipContent>
            </Tooltip>
          ))}
        </div>
        <Popover>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                title={t("editor.shortcutsTitle")}
                aria-label={t("editor.shortcutsTitle")}
              >
                <Keyboard size={16} aria-hidden="true" />
              </Button>
            }
          />
          <PopoverContent
            side="bottom"
            align="center"
            aria-label={t("editor.shortcutsDialogLabel")}
          >
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t("editor.shortcutsTitle")}
            </p>
            <ul className="grid gap-2 text-sm">
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutSave")}</span>
                <span className="flex items-center gap-1">
                  <Kbd>{/* i18n-ignore: key name */}Ctrl/⌘</Kbd>
                  <Kbd>{/* i18n-ignore: key name */}S</Kbd>
                </span>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutUndoRedo")}</span>
                <span className="flex items-center gap-1">
                  <Kbd>{/* i18n-ignore: key name */}Ctrl/⌘</Kbd>
                  <Kbd>{/* i18n-ignore: key name */}Z</Kbd>
                  <Kbd>⇧</Kbd>
                </span>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.menuDuplicate")}</span>
                <span className="flex items-center gap-1">
                  <Kbd>{/* i18n-ignore: key name */}Ctrl/⌘</Kbd>
                  <Kbd>{/* i18n-ignore: key name */}D</Kbd>
                </span>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutCopyPaste")}</span>
                <span className="flex items-center gap-1">
                  <Kbd>{/* i18n-ignore: key name */}Ctrl/⌘</Kbd>
                  <Kbd>{/* i18n-ignore: key name */}C</Kbd>
                  <Kbd>{/* i18n-ignore: key name */}V</Kbd>
                </span>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.menuSelectAll")}</span>
                <span className="flex items-center gap-1">
                  <Kbd>{/* i18n-ignore: key name */}Ctrl/⌘</Kbd>
                  <Kbd>{/* i18n-ignore: key name */}A</Kbd>
                </span>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutGroup")}</span>
                <span className="flex items-center gap-1">
                  <Kbd>{/* i18n-ignore: key name */}Ctrl/⌘</Kbd>
                  <Kbd>{/* i18n-ignore: key name */}G</Kbd>
                </span>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutArrange")}</span>
                <span className="flex items-center gap-1">
                  <Kbd>{/* i18n-ignore: key name */}Ctrl/⌘</Kbd>
                  <Kbd>[</Kbd>
                  <Kbd>]</Kbd>
                </span>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutDelete")}</span>
                <Kbd>{/* i18n-ignore: key name */}Del</Kbd>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutNudge")}</span>
                <Kbd>← ↑ ↓ →</Kbd>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutEdit")}</span>
                <Kbd>{/* i18n-ignore: key name */}Enter</Kbd>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutRatio")}</span>
                <Kbd>⇧</Kbd>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutNoSnap")}</span>
                <Kbd>{/* i18n-ignore: key name */}Ctrl/⌘</Kbd>
              </li>
              <li className="flex items-center justify-between gap-3">
                <span>{t("editor.shortcutLayerOrder")}</span>
                <span className="flex items-center gap-1">
                  <Kbd>{/* i18n-ignore: key name */}Alt</Kbd>
                  <Kbd>↑ ↓</Kbd>
                </span>
              </li>
            </ul>
          </PopoverContent>
        </Popover>
      </div>
      {!desktop && (
        <div className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2">
          <ButtonGroup aria-label={t("editor.zoomLabel")}>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-16 tabular-nums"
                    aria-label={t("editor.zoomPresets")}
                    title={t("editor.zoomPresets")}
                  />
                }
              >
                <span aria-live="polite">{Math.round(zoom * 100)}%</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="center"
                className="min-w-32"
              >
                <DropdownMenuItem onClick={() => fitZoom()}>
                  {t("editor.zoomFit")}
                </DropdownMenuItem>
                {[0.5, 1, 2].map((preset) => (
                  <DropdownMenuItem key={preset} onClick={() => zoomTo(preset)}>
                    {Math.round(preset * 100)}%
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="outline"
              size="sm"
              onClick={() => fitZoom()}
              title={t("editor.zoomFit")}
              aria-label={t("editor.zoomFit")}
            >
              <Scan size={16} aria-hidden="true" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={t("editor.toolbarMore")}
                    title={t("editor.toolbarMore")}
                  />
                }
              >
                <Ellipsis aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end" className="min-w-44">
                <DropdownMenuItem onClick={() => setSnap((value) => !value)}>
                  <Magnet aria-hidden="true" />
                  {t(snap ? "editor.snapOn" : "editor.snapOff")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setSafeArea((value) => !value)}
                >
                  <SquareDashed aria-hidden="true" />
                  {t(safeArea ? "editor.safeAreaOn" : "editor.safeAreaOff")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ButtonGroup>
        </div>
      )}
      <ContextMenu onOpenChange={(open) => trackContextMenu("canvas", open)}>
        <ContextMenuTrigger
          render={
            <div
              tabIndex={-1}
              className={cn(
                "layout-stage-scroll",
                activeTool && "cursor-crosshair",
                panMode === "ready" && "cursor-grab",
                panMode === "dragging" && "cursor-grabbing",
              )}
              onPointerDown={(event) => {
                if (isAppleControlClick(event)) return;
                if (beginPan(event, true)) return;
                if (activeTool) {
                  beginToolDraw(event);
                  return;
                }
                beginAreaSelect(event);
              }}
              // A press on the stage does not move focus, so it ends typing here.
              onPointerDownCapture={(event) => {
                if (
                  !(event.target as Element).closest(
                    "[data-canvas-text-editor]",
                  )
                )
                  finishTextEdit();
              }}
              onContextMenuCapture={() => setMenuTarget({ kind: "canvas" })}
            />
          }
        >
          <div
            ref={worldRef}
            // The stage moves on every pan and zoom step, so its layer is kept.
            // react-doctor-disable-next-line react-doctor/no-permanent-will-change
            className="absolute top-0 left-0 will-change-transform"
            style={
              {
                width: document.canvas.width,
                height: document.canvas.height,
                transform: `translate(${viewRef.current.panX}px, ${viewRef.current.panY}px) scale(${viewRef.current.zoom})`,
                transformOrigin: "0 0",
                "--tc-zoom": viewRef.current.zoom,
              } as React.CSSProperties
            }
          >
            <div
              ref={canvasRef}
              className="layout-canvas"
              onDragOver={(event) => {
                if (
                  event.dataTransfer.types.includes(
                    "application/x-tilecast-layout-library",
                  )
                ) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "copy";
                }
              }}
              onDrop={(event) => {
                setAddMenuOpen(false);
                dropLibraryItem(event);
              }}
              style={{
                width: "100%",
                height: "100%",
                background: layoutFill(
                  document.canvas.backgroundColor,
                  document.canvas.backgroundGradient,
                ),
                ...canvasUnit(document.canvas.width),
              }}
            >
              {backgroundAsset?.type === "image" && (
                <img
                  className="layout-preview-background"
                  src={api.assetPreviewUrl(backgroundAsset.id)}
                  alt=""
                  draggable={false}
                />
              )}
              {safeArea && (
                <div
                  className="layout-safe-area"
                  style={{ inset: `${document.canvas.safeAreaPercent}%` }}
                />
              )}
              {[...document.placements]
                .sort((a, b) => a.layer - b.layer)
                .map((item) => (
                  <PlacementView
                    key={item.id}
                    item={
                      textEdit?.id === item.id && item.primitive
                        ? {
                            ...item,
                            primitive: {
                              ...item.primitive,
                              text: textEdit.text,
                            },
                          }
                        : item
                    }
                    editingText={textEdit?.id === item.id}
                    cropping={cropSession?.id === item.id}
                    onDoubleClick={(event) => editAtPoint(item, event)}
                    content={
                      item.widgetId
                        ? contentByID.get(item.widgetId)
                        : item.assetId
                          ? contentByID.get(item.assetId)
                          : undefined
                    }
                    playlist={
                      item.playlistId
                        ? playlistByID.get(item.playlistId)
                        : undefined
                    }
                    zoneIssue={zoneIssues.byPlacement.get(item.id)}
                    assetsById={contentByID}
                    canvas={document.canvas}
                    record={document.interaction?.record}
                    captureCoordinator={captureCoordinator}
                    onPointerDown={(event) => beginMove(event, item)}
                    onContextMenu={(event) => openPlacementMenu(event, item)}
                  />
                ))}
            </div>
            <LayoutSelectionLayer
              items={cropSession ? NO_ITEMS : selected}
              guides={guides}
              onResize={beginMove}
              onRotate={beginRotate}
            >
              {cropSession && (
                <MediaCropEditor
                  key={cropSession.id}
                  session={cropSession}
                  canvas={document.canvas}
                  scale={view.zoom}
                  onChange={crop.change}
                  onDone={crop.finish}
                  onCancel={crop.cancel}
                />
              )}
              {textEditItem && textEdit && (
                <CanvasTextEditor
                  key={textEditItem.id}
                  item={textEditItem}
                  text={textEdit.text}
                  onChange={(text) => typeText(textEditItem.id, text)}
                  onDone={finishTextEdit}
                />
              )}
            </LayoutSelectionLayer>
            {draftBox}
          </div>
          {selectionOverlay}
          {cropSession && (
            <div className="pointer-events-none absolute inset-0 z-[1000]">
              <MediaCropToolbar
                session={cropSession}
                className={cn(
                  "pointer-events-auto absolute left-1/2 -translate-x-1/2",
                  desktop ? "top-3" : "bottom-14",
                )}
                onChange={crop.change}
                onDone={crop.finish}
                onCancel={crop.cancel}
              />
            </div>
          )}
        </ContextMenuTrigger>
        <ContextMenuContent
          finalFocus={focusAfterMenu}
          aria-label={
            menuTarget?.kind === "placement"
              ? t("editor.layerActions", { name: menuTarget.item.name })
              : t("editor.menuCanvasActions")
          }
        >
          <LayoutEditorMenuEntries
            items={
              menuTarget?.kind === "placement"
                ? placementMenuItems(menuTarget.item)
                : canvasMenuItems()
            }
          />
        </ContextMenuContent>
      </ContextMenu>
    </main>
  );

  return (
    <div className="layout-editor">
      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
      >
        <DialogContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              saveRename();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {renameTarget?.kind === "layout"
                  ? t("editor.renameLayoutTitle")
                  : t("editor.renameLayerTitle")}
              </DialogTitle>
            </DialogHeader>
            <div className="grid gap-4 py-2">
              <Field className="gap-1.5">
                <FieldLabel
                  htmlFor="rename-target-name"
                  className="text-sm font-medium"
                >
                  {t("editor.renameNameLabel")}
                </FieldLabel>
                <Input
                  id="rename-target-name"
                  value={renameValue}
                  autoFocus
                  maxLength={120}
                  onChange={(event) => setRenameValue(event.target.value)}
                />
              </Field>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                type="button"
                onClick={() => setRenameTarget(null)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={!renameValue.trim() || rename.isPending}
              >
                {renameTarget?.kind === "layout" && rename.isPending
                  ? t("editor.renameSubmitting")
                  : t("editor.renameSubmit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <EditorHeaderPortal
        left={
          <>
            <div className="flex shrink-0 items-center gap-2">
              {fullHeader ? (
                <Menubar
                  aria-label={t("editor.menubar.label")}
                  className="shrink-0"
                >
                  <MenubarMenu>
                    <MenubarTrigger ref={fileMenuTrigger}>
                      {t("editor.menubar.file")}
                    </MenubarTrigger>
                    <MenubarContent className="min-w-52">
                      <MenubarItem
                        disabled={rename.isPending}
                        onClick={() =>
                          openRename({
                            kind: "layout",
                            name: layoutQuery.data?.name ?? "",
                          })
                        }
                      >
                        <Pencil aria-hidden="true" />
                        {t("editor.menubar.renameLayout")}
                      </MenubarItem>
                      <MenubarItem
                        disabled={
                          saveState === "saved" ||
                          saveState === "saving" ||
                          saveState === "conflict"
                        }
                        onClick={() => void save()}
                      >
                        <Save aria-hidden="true" />
                        {t("editor.saveNow")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Ctrl/⌘ S
                        </MenubarShortcut>
                      </MenubarItem>
                      <MenubarSeparator />
                      <MenubarItem
                        disabled={saveState === "saving"}
                        onClick={openPreview}
                      >
                        <Scan aria-hidden="true" />
                        {t("editor.toolbarPreview")}
                      </MenubarItem>
                      {!isTemplate && (
                        <MenubarItem onClick={openHistory}>
                          <History aria-hidden="true" />
                          {t("editor.menubar.history")}
                        </MenubarItem>
                      )}
                      {canEdit && !isTemplate && (
                        <MenubarItem
                          disabled={saveAsTemplate.isPending}
                          onClick={() => void saveTemplate()}
                        >
                          <LayoutTemplate aria-hidden="true" />
                          {t("templates.saveAs")}
                        </MenubarItem>
                      )}
                      {canSubmit && !isTemplate && (
                        <>
                          <MenubarSeparator />
                          <MenubarItem
                            disabled={publishDisabled}
                            onClick={requestPublish}
                          >
                            {canPublish
                              ? t("editor.publishAction")
                              : t("editor.submitAction")}
                          </MenubarItem>
                        </>
                      )}
                    </MenubarContent>
                  </MenubarMenu>
                  <MenubarMenu>
                    <MenubarTrigger>{t("editor.menubar.edit")}</MenubarTrigger>
                    <MenubarContent className="min-w-52">
                      <MenubarItem disabled={!past.length} onClick={undo}>
                        {t("editor.menuUndo")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Ctrl/⌘ Z
                        </MenubarShortcut>
                      </MenubarItem>
                      <MenubarItem disabled={!future.length} onClick={redo}>
                        {t("editor.menuRedo")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Ctrl/⌘ ⇧ Z
                        </MenubarShortcut>
                      </MenubarItem>
                      <MenubarSeparator />
                      <MenubarItem
                        disabled={!selection.size}
                        onClick={copySelection}
                      >
                        {t("editor.menuCopy")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Ctrl/⌘ C
                        </MenubarShortcut>
                      </MenubarItem>
                      <MenubarItem
                        disabled={!clipboard}
                        onClick={() => void pasteClipboard()}
                      >
                        {t("editor.menuPaste")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Ctrl/⌘ V
                        </MenubarShortcut>
                      </MenubarItem>
                      <MenubarItem
                        disabled={!selection.size}
                        onClick={duplicateSelection}
                      >
                        {t("editor.menuDuplicate")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Ctrl/⌘ D
                        </MenubarShortcut>
                      </MenubarItem>
                      <MenubarSeparator />
                      <MenubarItem
                        disabled={!document.placements.length}
                        onClick={selectAll}
                      >
                        {t("editor.menuSelectAll")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Ctrl/⌘ A
                        </MenubarShortcut>
                      </MenubarItem>
                      <MenubarItem
                        disabled={!selection.size}
                        onClick={() => setSelection(new Set())}
                      >
                        {t("editor.menuDeselect")}
                      </MenubarItem>
                      <MenubarItem
                        disabled={!selection.size}
                        variant="destructive"
                        onClick={deleteSelection}
                      >
                        {t("editor.shortcutDelete")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Del
                        </MenubarShortcut>
                      </MenubarItem>
                    </MenubarContent>
                  </MenubarMenu>
                  <MenubarMenu>
                    <MenubarTrigger>{t("editor.menuArrange")}</MenubarTrigger>
                    <MenubarContent className="min-w-52">
                      <MenubarItem
                        disabled={selection.size < 2}
                        onClick={groupSelection}
                      >
                        {t("editor.menuGroup")}
                        <MenubarShortcut>
                          {/* i18n-ignore: key name */}Ctrl/⌘ G
                        </MenubarShortcut>
                      </MenubarItem>
                      <MenubarItem
                        disabled={
                          !selected.some(
                            (item) => item.primitive?.kind === "group",
                          )
                        }
                        onClick={ungroupSelection}
                      >
                        {t("editor.menuUngroup")}
                      </MenubarItem>
                      <MenubarSub>
                        <MenubarSubTrigger disabled={!selected.length}>
                          {t("editor.menubar.layerOrder")}
                        </MenubarSubTrigger>
                        <MenubarSubContent>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => arrangeSelection("front")}
                          >
                            {t("editor.menuBringToFront")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => arrangeSelection("forward")}
                          >
                            {t("editor.menuBringForward")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => arrangeSelection("backward")}
                          >
                            {t("editor.menuSendBackward")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => arrangeSelection("back")}
                          >
                            {t("editor.menuSendToBack")}
                          </MenubarItem>
                        </MenubarSubContent>
                      </MenubarSub>
                      <MenubarSub>
                        <MenubarSubTrigger disabled={!selected.length}>
                          {t("editor.menubar.alignSelection")}
                        </MenubarSubTrigger>
                        <MenubarSubContent>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => alignSelection("left")}
                          >
                            {t("editor.menubar.alignLeft")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => alignSelection("hcenter")}
                          >
                            {t("editor.menuAlignHCenter")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => alignSelection("right")}
                          >
                            {t("editor.menubar.alignRight")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => alignSelection("top")}
                          >
                            {t("editor.menubar.alignTop")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => alignSelection("vmiddle")}
                          >
                            {t("editor.menuAlignVCenter")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={() => alignSelection("bottom")}
                          >
                            {t("editor.menubar.alignBottom")}
                          </MenubarItem>
                          <MenubarSeparator />
                          <MenubarItem
                            disabled={selected.length < 3}
                            onClick={() => distributeSelection("horizontal")}
                          >
                            {t("editor.menuDistributeH")}
                          </MenubarItem>
                          <MenubarItem
                            disabled={selected.length < 3}
                            onClick={() => distributeSelection("vertical")}
                          >
                            {t("editor.menuDistributeV")}
                          </MenubarItem>
                          <MenubarSeparator />
                          <MenubarItem
                            disabled={!selected.length}
                            onClick={fillCanvas}
                          >
                            {t("editor.menuFillCanvas")}
                          </MenubarItem>
                        </MenubarSubContent>
                      </MenubarSub>
                      <MenubarSeparator />
                      <MenubarItem
                        disabled={!selected.length}
                        onClick={() => toggleSelectionFlag("locked")}
                      >
                        {selected.some((item) => item.locked)
                          ? t("editor.menubar.unlockSelection")
                          : t("editor.menubar.lockSelection")}
                      </MenubarItem>
                      <MenubarItem
                        disabled={!selected.length}
                        onClick={() => toggleSelectionFlag("visible")}
                      >
                        {selected.some((item) => !item.visible)
                          ? t("editor.menubar.showSelection")
                          : t("editor.menubar.hideSelection")}
                      </MenubarItem>
                    </MenubarContent>
                  </MenubarMenu>
                  <MenubarMenu>
                    <MenubarTrigger>{t("editor.menubar.view")}</MenubarTrigger>
                    <MenubarContent className="min-w-52">
                      <MenubarCheckboxItem
                        checked={snap}
                        onCheckedChange={(checked) => setSnap(checked)}
                      >
                        {t("editor.menuSnapOn")}
                      </MenubarCheckboxItem>
                      <MenubarCheckboxItem
                        checked={safeArea}
                        onCheckedChange={(checked) => setSafeArea(checked)}
                      >
                        {t("editor.menuSafeAreaShow")}
                      </MenubarCheckboxItem>
                      <MenubarSeparator />
                      <MenubarItem onClick={zoomOut}>
                        {t("editor.zoomOut")}
                      </MenubarItem>
                      <MenubarItem onClick={zoomIn}>
                        {t("editor.zoomIn")}
                      </MenubarItem>
                      <MenubarItem onClick={() => fitZoom()}>
                        {t("editor.zoomFit")}
                      </MenubarItem>
                      {hasLinks && (
                        <>
                          <MenubarSeparator />
                          <MenubarItem onClick={() => void openPageMap()}>
                            {t("pageMap.open")}
                          </MenubarItem>
                        </>
                      )}
                    </MenubarContent>
                  </MenubarMenu>
                </Menubar>
              ) : (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    ref={fileMenuTrigger}
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("editor.menubar.fileActions")}
                      />
                    }
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="min-w-48">
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>{publicationLabel}</DropdownMenuLabel>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={rename.isPending}
                      onClick={() =>
                        openRename({
                          kind: "layout",
                          name: layoutQuery.data?.name ?? "",
                        })
                      }
                    >
                      <Pencil aria-hidden="true" />
                      {t("editor.menubar.renameLayout")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={
                        saveState === "saved" ||
                        saveState === "saving" ||
                        saveState === "conflict"
                      }
                      onClick={() => void save()}
                    >
                      <Save aria-hidden="true" />
                      {t("editor.saveNow")}
                    </DropdownMenuItem>
                    {!isTemplate && (
                      <DropdownMenuItem onClick={openHistory}>
                        <History aria-hidden="true" />
                        {t("editor.menubar.history")}
                      </DropdownMenuItem>
                    )}
                    {canEdit && !isTemplate && (
                      <DropdownMenuItem
                        disabled={saveAsTemplate.isPending}
                        onClick={() => void saveTemplate()}
                      >
                        <LayoutTemplate aria-hidden="true" />
                        {t("templates.saveAs")}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={!past.length} onClick={undo}>
                      <Undo2 aria-hidden="true" />
                      {t("editor.menuUndo")}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={!future.length} onClick={redo}>
                      <Redo2 aria-hidden="true" />
                      {t("editor.menuRedo")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={saveState === "saving"}
                      onClick={openPreview}
                    >
                      <Play aria-hidden="true" />
                      {t("editor.toolbarPreview")}
                    </DropdownMenuItem>
                    {hasLinks && (
                      <DropdownMenuItem onClick={() => void openPageMap()}>
                        <Waypoints aria-hidden="true" />
                        {t("pageMap.open")}
                      </DropdownMenuItem>
                    )}
                    {canEdit && isTemplate && (
                      <DropdownMenuItem
                        disabled={startFromTemplate.isPending}
                        onClick={() => startFromTemplate.mutate()}
                      >
                        {t("templates.use")}
                      </DropdownMenuItem>
                    )}
                    {canSubmit && !isTemplate && (
                      <DropdownMenuItem
                        disabled={publishDisabled}
                        onClick={requestPublish}
                      >
                        {publish.isPending && <Spinner aria-hidden="true" />}
                        {canPublish
                          ? t("editor.publishAction")
                          : t("editor.submitAction")}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            {fullHeader && (
              <ButtonGroup
                aria-label={t("editor.undoRedoLabel")}
                className="shrink-0"
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="disabled:text-[#a1a1a1] disabled:opacity-100"
                        aria-label={t("editor.menuUndo")}
                        onClick={undo}
                        disabled={!past.length}
                      />
                    }
                  >
                    <Undo2 aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent>
                    {t("editor.menuUndo")}{" "}
                    <Kbd>{/* i18n-ignore: key name */}Ctrl+Z</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="disabled:text-[#a1a1a1] disabled:opacity-100"
                        aria-label={t("editor.menuRedo")}
                        onClick={redo}
                        disabled={!future.length}
                      />
                    }
                  >
                    <Redo2 aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent>
                    {t("editor.menuRedo")}{" "}
                    <Kbd>{/* i18n-ignore: key name */}Ctrl+Shift+Z</Kbd>
                  </TooltipContent>
                </Tooltip>
              </ButtonGroup>
            )}
          </>
        }
        right={
          <div className="flex shrink-0 items-center gap-2">
            {fullHeader && <Badge variant="outline">{publicationLabel}</Badge>}
            <LayoutSaveStatus
              state={saveState}
              onRetry={() => void save()}
              compact={!fullHeader}
            />
            {fullHeader && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saveState === "saving"}
                onClick={openPreview}
              >
                <Play aria-hidden="true" />
                {t("editor.toolbarPreview")}
              </Button>
            )}
            {!phone && canEdit && isTemplate && (
              <Button
                type="button"
                size="sm"
                disabled={startFromTemplate.isPending}
                aria-busy={startFromTemplate.isPending || undefined}
                onClick={() => startFromTemplate.mutate()}
              >
                {startFromTemplate.isPending && <Spinner aria-hidden="true" />}
                {t("templates.use")}
              </Button>
            )}
            {!phone && canSubmit && !isTemplate && (
              <Button
                type="button"
                size="sm"
                disabled={publishDisabled}
                aria-busy={publish.isPending || undefined}
                onClick={requestPublish}
              >
                {publish.isPending && <Spinner aria-hidden="true" />}
                {canPublish
                  ? t("editor.publishAction")
                  : t("editor.submitAction")}
              </Button>
            )}
          </div>
        }
      />
      {saveState === "conflict" && (
        <Alert
          variant="destructive"
          className="shrink-0 rounded-none border-x-0 border-t-0"
        >
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t("editor.conflictTitle")}</AlertTitle>
          <AlertDescription>{t("editor.conflictDescription")}</AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => window.location.reload()}
            >
              {t("editor.conflictReload")}
            </Button>
          </AlertAction>
        </Alert>
      )}
      {zoneIssues.issues.length > 0 && (
        <Alert
          variant="destructive"
          className="shrink-0 rounded-none border-x-0 border-t-0"
        >
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>
            {t("zoneIssue.bannerTitle", { count: zoneIssues.issues.length })}
          </AlertTitle>
          <AlertDescription>
            {t("zoneIssue.bannerDescription")}
            <ul className="mt-1 list-disc ps-5">
              {zoneIssues.issues.map((issue) => (
                <li key={issue.placementId}>
                  <button
                    type="button"
                    className="underline underline-offset-2"
                    onClick={() => {
                      setSelection(new Set([issue.placementId]));
                      if (!desktop) setMobileInspectorOpen(true);
                    }}
                  >
                    {issue.placementName}
                  </button>
                  {" — "}
                  {issue.items
                    .slice(0, 3)
                    .map(
                      (item) =>
                        `${item.name} (${t(`zoneIssue.kind.${item.kind}`)})`,
                    )
                    .join(", ")}
                  {issue.items.length > 3 &&
                    ` ${t("zoneIssue.more", { count: issue.items.length - 3 })}`}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <div
        className={cn(
          "min-h-0 flex-1",
          // The stacked layout has no fixed height for the stage to resolve
          // against, so flex gives it the rest of the screen.
          !desktop &&
            "flex min-h-[70vh] flex-col [&>.layout-stage]:flex [&>.layout-stage]:flex-1 [&>.layout-stage]:flex-col [&_.layout-stage-scroll]:flex-1",
        )}
      >
        {stage}
      </div>
      {/* Keep the selected picker mounted until its generated Dialog completes closing. */}
      {(picker === "media" || picker === "widgets") && (
        <ContentPicker
          open={pickerOpen}
          selectionOnly
          mode="multiple"
          csrf={csrf}
          allowedTypes={picker === "widgets" ? ["widget"] : ["image", "video"]}
          title={
            picker === "widgets"
              ? t("editor.pickerAppsTitle")
              : t("editor.pickerMediaTitle")
          }
          description={
            picker === "widgets"
              ? t("editor.pickerAppsDescription")
              : t("editor.pickerMediaDescription")
          }
          confirmLabel={t("editor.pickerConfirm")}
          onConfirm={(assets) => {
            addContentBatch(assets);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
          onCloseComplete={() => {
            if (!pickerOpen) setPicker(undefined);
          }}
          onCreateWidget={() =>
            void navigate(
              `/widgets/new?returnTo=${encodeURIComponent(location.pathname)}`,
            )
          }
        />
      )}
      {(picker === "swapMedia" || picker === "swapWidget") && (
        <ContentPicker
          open={pickerOpen}
          selectionOnly
          mode="single"
          csrf={csrf}
          allowedTypes={
            picker === "swapWidget" ? ["widget"] : ["image", "video"]
          }
          title={
            picker === "swapWidget"
              ? t("swap.widgetTitle")
              : t("swap.mediaTitle")
          }
          description={t("swap.description")}
          confirmLabel={t("swap.confirm")}
          onConfirm={([asset]) => {
            setPickerOpen(false);
            if (!asset) return;
            rememberAssets([asset]);
            const before = document.placements.find(
              (item) => item.id === swapTarget.current,
            );
            const current = contentByID.get(
              before?.assetId ?? before?.widgetId ?? "",
            );
            applySwap(
              current?.name,
              (canvas) => createContentPlacement(asset, canvas),
              { before: providerOf(current), after: providerOf(asset) },
            );
          }}
          onClose={() => setPickerOpen(false)}
          onCloseComplete={() => {
            if (!pickerOpen) setPicker(undefined);
          }}
          onCreateWidget={() =>
            void navigate(
              `/widgets/new?returnTo=${encodeURIComponent(location.pathname)}`,
            )
          }
        />
      )}
      {picker === "swapPlaylist" && (
        <PlaylistPicker
          includeManaged
          open={pickerOpen}
          title={t("swap.playlistTitle")}
          description={t("swap.description")}
          confirmLabel={t("swap.confirm")}
          onConfirm={(choice) => {
            setPickerOpen(false);
            if (choice.kind !== "playlist") return;
            void checkedPlaylist(choice.playlist).then((detail) => {
              if (!detail) return;
              const before = documentRef.current?.placements.find(
                (item) => item.id === swapTarget.current,
              );
              applySwap(
                playlistByID.get(before?.playlistId ?? "")?.name,
                (canvas) => createPlaylistZonePlacement(detail, canvas),
              );
            });
          }}
          onClose={() => setPickerOpen(false)}
          onCloseComplete={() => {
            if (!pickerOpen) setPicker(undefined);
          }}
        />
      )}
      {picker === "background" && (
        <ContentPicker
          open={pickerOpen}
          selectionOnly
          mode="single"
          csrf={csrf}
          allowedTypes={["image"]}
          title={t("canvas.backgroundPickerTitle")}
          description={t("canvas.backgroundPickerDescription")}
          confirmLabel={t("canvas.backgroundPickerConfirm")}
          onConfirm={([image]) => {
            setPickerOpen(false);
            if (!image) return;
            rememberAssets([image]);
            update((draft) => {
              draft.canvas.backgroundAssetId = image.id;
              delete draft.canvas.backgroundVariantId;
            });
          }}
          onClose={() => setPickerOpen(false)}
          onCloseComplete={() => {
            if (!pickerOpen) setPicker(undefined);
          }}
        />
      )}
      {picker === "playlists" && (
        <PlaylistPicker
          includeManaged
          open={pickerOpen}
          description={t("editor.pickerPlaylistDescription")}
          confirmLabel={t("editor.pickerConfirm")}
          onConfirm={(choice) => {
            if (choice.kind === "playlist")
              void addPlaylistZone(choice.playlist);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
          onCloseComplete={() => {
            if (!pickerOpen) setPicker(undefined);
          }}
        />
      )}
      <PageMapDialog
        layoutId={id}
        open={pageMapOpen}
        canPublish={canPublish}
        onOpenChange={setPageMapOpen}
        openEditor={(path) => void openEditor(path)}
      />
      <VersionHistoryDialog
        open={historyOpen}
        layoutId={id}
        publishedRevisionId={layoutQuery.data?.publishedRevisionId}
        assets={libraryAssets}
        playlists={libraryPlaylists}
        canRestore={canPublish}
        restoring={restore.isPending}
        finalFocus={fileMenuTrigger}
        onRestore={(revision) => restore.mutate(revision.id)}
        onClose={() => setHistoryOpen(false)}
      />
    </div>
  );
}

function LayoutPaneHeading({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b px-3 py-2.5">
      <h2 className="text-sm font-medium">{title}</h2>
      {meta && <span className="text-xs text-muted-foreground">{meta}</span>}
    </div>
  );
}

// Autosave state is status, not a button: File > Save and Ctrl/Command+S stay
// available, and only a failed save offers an inline retry.
function LayoutSaveStatus({
  state,
  onRetry,
  compact = false,
}: {
  state: SaveState;
  onRetry: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  return (
    <EditorSaveStatus
      state={state}
      onRetry={onRetry}
      compact={compact}
      labels={{
        saved: t("editor.saveSaved"),
        unsaved: t("editor.saveUnsaved"),
        error: t("editor.saveFailed"),
        conflict: t("editor.saveConflict"),
      }}
    />
  );
}
