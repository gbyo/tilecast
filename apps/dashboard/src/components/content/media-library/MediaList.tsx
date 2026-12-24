import { useTranslation } from "react-i18next";
import { useFormatLocale } from "../../../i18n";
import { formatBytes } from "../../../lib/formatBytes";
import { formatDateTime } from "../../../lib/dateTime";
import { contentTypeLabel } from "../../content-picker/ContentLibraryGrid";
import { ActionContextMenu } from "../../studio/ActionMenu";
import { Checkbox } from "../../ui/checkbox";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../ui/item";
import { Skeleton } from "../../ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/table";
import {
  MediaLabels,
  MediaMenu,
  MediaPreview,
  MediaStateBadge,
} from "./MediaParts";
import { mediaLabels, mediaState, mediaSummary } from "./mediaLibraryModel";
import type { MediaEntryProps, MediaListProps } from "./types";

const checkboxColumn = "ps-3 [&:has([role=checkbox])]:pe-3";
// The workspace narrows with the sidebar, so the least-used columns leave by
// container width and the table never needs a horizontal scroll.
const labelsColumn = "hidden @3xl:table-cell";
const updatedColumn = "hidden @4xl:table-cell";

function MediaTableHeader({
  selectable,
  allSelected = false,
  someSelected = false,
  onToggleAll,
}: Partial<Omit<MediaListProps, "entries">> & { selectable: boolean }) {
  const { t } = useTranslation("content");
  return (
    <TableHeader>
      <TableRow className="hover:bg-transparent">
        {selectable && (
          <TableHead className={checkboxColumn}>
            {onToggleAll && (
              <Checkbox
                aria-label={t("media.organize.selectLoaded")}
                checked={allSelected}
                indeterminate={someSelected && !allSelected}
                onCheckedChange={onToggleAll}
              />
            )}
          </TableHead>
        )}
        <TableHead>{t("media.list.columns.name")}</TableHead>
        <TableHead>{t("media.list.columns.type")}</TableHead>
        <TableHead className="text-end">
          {t("media.list.columns.size")}
        </TableHead>
        <TableHead className={`ps-6 ${labelsColumn}`}>
          {t("media.list.columns.labels")}
        </TableHead>
        <TableHead className={updatedColumn}>
          {t("media.list.columns.updated")}
        </TableHead>
        <TableHead className="w-12">
          <span className="sr-only">{t("media.list.columns.actions")}</span>
        </TableHead>
      </TableRow>
    </TableHeader>
  );
}

function OpenButton({
  entry: { asset, archived, onOpen },
  className,
}: {
  entry: MediaEntryProps;
  className?: string;
}) {
  const { t } = useTranslation("content");
  return (
    <button
      type="button"
      title={asset.name}
      aria-label={t(
        archived ? "media.card.viewAsset" : "media.card.editAsset",
        { name: asset.name },
      )}
      onClick={onOpen}
      className={`min-w-0 cursor-pointer truncate rounded-sm text-start font-medium outline-none ${className ?? ""}`}
    >
      {asset.name}
    </button>
  );
}

function MediaTableRow({ entry }: { entry: MediaEntryProps }) {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const { asset, archived, selected, folderNames, actions, onToggle } = entry;
  const state = mediaState(asset, archived, t);
  return (
    <ActionContextMenu
      label={t("media.card.actionsFor", { name: asset.name })}
      title={asset.name}
      actions={actions}
      render={<TableRow data-state={selected ? "selected" : undefined} />}
    >
      {onToggle && (
        <TableCell className={checkboxColumn}>
          <Checkbox
            aria-label={t("media.card.selectAsset", { name: asset.name })}
            checked={selected}
            onCheckedChange={onToggle}
          />
        </TableCell>
      )}
      {/* The name takes the free width, and max-w-0 lets it truncate. */}
      <TableCell className="w-full max-w-0">
        <div className="relative flex min-w-0 items-center gap-3">
          <MediaPreview
            asset={asset}
            className="w-18 shrink-0 rounded-md [&_svg]:size-5"
          />
          <div className="grid min-w-0 flex-1 gap-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <OpenButton
                entry={entry}
                className="after:absolute after:inset-0 after:rounded-md hover:underline focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
              />
              {state && <MediaStateBadge state={state} />}
            </div>
            <span className="truncate text-xs text-muted-foreground tabular-nums">
              {mediaSummary(asset, { locale, duration: true, size: false })}
            </span>
          </div>
        </div>
      </TableCell>
      <TableCell className="text-muted-foreground">
        {contentTypeLabel(asset, t)}
      </TableCell>
      <TableCell className="text-end text-muted-foreground tabular-nums">
        {asset.originalSize > 0 ? formatBytes(asset.originalSize, locale) : "—"}
      </TableCell>
      <TableCell className={`ps-6 ${labelsColumn}`}>
        <MediaLabels
          {...mediaLabels(asset, folderNames)}
          className="w-56 max-w-56"
        />
      </TableCell>
      <TableCell
        className={`text-muted-foreground tabular-nums ${updatedColumn}`}
      >
        {formatDateTime(asset.updatedAt, locale)}
      </TableCell>
      <TableCell className="h-14 text-end">
        <MediaMenu name={asset.name} actions={actions} />
      </TableCell>
    </ActionContextMenu>
  );
}

/** Desktop list mode. */
export function MediaTable({ entries, ...selection }: MediaListProps) {
  return (
    <div className="@container">
      <Table>
        <MediaTableHeader
          {...selection}
          selectable={entries.some((entry) => entry.onToggle)}
        />
        <TableBody>
          {entries.map((entry) => (
            <MediaTableRow key={entry.asset.id} entry={entry} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function MediaItem({ entry }: { entry: MediaEntryProps }) {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const { asset, archived, selected, actions, onToggle } = entry;
  const state = mediaState(asset, archived, t);
  return (
    <ActionContextMenu
      label={t("media.card.actionsFor", { name: asset.name })}
      title={asset.name}
      actions={actions}
      className="contents"
    >
      <Item
        size="sm"
        variant="outline"
        data-selected={selected || undefined}
        className="relative flex-nowrap gap-3 data-selected:border-primary data-selected:bg-muted/50"
      >
        {onToggle && (
          <Checkbox
            aria-label={t("media.card.selectAsset", { name: asset.name })}
            checked={selected}
            onCheckedChange={onToggle}
            className="z-10"
          />
        )}
        <ItemMedia className="group-has-data-[slot=item-description]/item:translate-y-0 group-has-data-[slot=item-description]/item:self-center">
          <MediaPreview
            asset={asset}
            className="w-20 rounded-md [&_svg]:size-5"
          />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="flex-nowrap">
            <OpenButton
              entry={entry}
              className="after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
            />
          </ItemTitle>
          <ItemDescription className="line-clamp-1 text-xs tabular-nums">
            {mediaSummary(asset, { locale, duration: true, size: true })}
          </ItemDescription>
          {state && <MediaStateBadge state={state} className="mt-0.5" />}
        </ItemContent>
        <ItemActions className="relative z-10">
          <MediaMenu name={asset.name} actions={actions} />
        </ItemActions>
      </Item>
    </ActionContextMenu>
  );
}

/** Narrow list mode: the same facts with no table to scroll sideways. */
export function MediaItems({ entries }: MediaListProps) {
  return (
    <ItemGroup
      render={<ul />}
      className="has-data-[size=sm]:gap-2"
      data-density-surface="collection"
    >
      {entries.map((entry) => (
        <li key={entry.asset.id}>
          <MediaItem entry={entry} />
        </li>
      ))}
    </ItemGroup>
  );
}

export function MediaTableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="@container">
      <Table>
        <MediaTableHeader selectable={false} />
        <TableBody>
          {Array.from({ length: rows }, (_, index) => (
            <TableRow key={index} className="hover:bg-transparent">
              <TableCell className="w-full">
                <div className="flex items-center gap-3">
                  <Skeleton className="aspect-video w-18 rounded-md" />
                  <div className="grid gap-1.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <Skeleton className="h-4 w-12" />
              </TableCell>
              <TableCell>
                <Skeleton className="ms-auto h-4 w-16" />
              </TableCell>
              <TableCell className={`ps-6 ${labelsColumn}`}>
                <Skeleton className="h-5 w-56 rounded-full" />
              </TableCell>
              <TableCell className={updatedColumn}>
                <Skeleton className="h-4 w-32" />
              </TableCell>
              <TableCell className="h-14">
                <Skeleton className="size-7" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function MediaItemsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2">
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
