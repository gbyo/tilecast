import { useTranslation } from "react-i18next";
import type { Asset } from "../../../api/types";
import { useCompactLayout } from "../../../hooks/use-compact-layout";
import type { StudioAction, StudioActionGroup } from "../../studio/ActionMenu";
import type { MediaView } from "../mediaToolbarModel";
import { MediaCard, MediaCardSkeleton } from "./MediaCard";
import {
  MediaItems,
  MediaItemsSkeleton,
  MediaTable,
  MediaTableSkeleton,
} from "./MediaList";
import type { MediaEntryProps } from "./types";

// Container queries follow the space the library gets, which shrinks with the
// sidebar, rather than the viewport.
const gridClassName =
  "grid grid-cols-1 gap-4 @md:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4 @7xl:grid-cols-5";

/** The loaded media in the chosen view. */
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
  onToggleAll,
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
  /** Selects every loaded item, or clears a complete selection. */
  onToggleAll?: () => void;
  folderNames?: Map<string, string>;
  archived?: boolean;
}) {
  const { t } = useTranslation(["content", "common"]);
  // A selection acts through the selection bar, so single-item menus step aside.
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
  const compact = useCompactLayout();
  const entries = items.map<MediaEntryProps>((asset) => ({
    asset,
    archived,
    selected: selectedIds.has(asset.id),
    folderNames,
    actions: actionsFor(asset),
    onOpen: () => onSelect(asset),
    onToggle: canManage && onToggle ? () => onToggle(asset.id) : undefined,
  }));
  if (view === "grid")
    return (
      <div className="@container">
        <div className={gridClassName}>
          {entries.map((entry) => (
            <MediaCard key={entry.asset.id} {...entry} />
          ))}
        </div>
      </div>
    );
  const List = compact ? MediaItems : MediaTable;
  return (
    <List
      entries={entries}
      allSelected={entries.every((entry) => entry.selected)}
      someSelected={selectedIds.size > 0}
      onToggleAll={canManage ? onToggleAll : undefined}
    />
  );
}

/** A placeholder shaped like the selected view, so loading does not reflow. */
export function AssetCollectionSkeleton({ view }: { view: MediaView }) {
  const { t } = useTranslation("content");
  const compact = useCompactLayout();
  return (
    <div role="status" aria-label={t("media.library.loading")}>
      <div aria-hidden="true">
        {view === "grid" ? (
          <div className="@container">
            <div className={gridClassName}>
              {Array.from({ length: 8 }, (_, index) => (
                <MediaCardSkeleton key={index} />
              ))}
            </div>
          </div>
        ) : compact ? (
          <MediaItemsSkeleton />
        ) : (
          <MediaTableSkeleton />
        )}
      </div>
    </div>
  );
}
