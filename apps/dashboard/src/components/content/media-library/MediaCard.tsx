import { Play } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useFormatLocale } from "../../../i18n";
import { ActionContextMenu } from "../../studio/ActionMenu";
import { AspectRatio } from "../../ui/aspect-ratio";
import { Badge } from "../../ui/badge";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../ui/card";
import { Checkbox } from "../../ui/checkbox";
import { Skeleton } from "../../ui/skeleton";
import {
  MediaLabels,
  MediaMenu,
  MediaPreview,
  MediaStateBadge,
} from "./MediaParts";
import {
  mediaDuration,
  mediaLabels,
  mediaState,
  mediaSummary,
} from "./mediaLibraryModel";
import type { MediaEntryProps } from "./types";

/**
 * One asset. The title button covers the whole card, so the preview opens the
 * asset too; the checkbox and the menu sit above it as siblings and nothing
 * interactive nests.
 */
export function MediaCard({
  asset,
  archived,
  selected,
  folderNames,
  actions,
  onOpen,
  onToggle,
}: MediaEntryProps) {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const titleId = useId();
  const state = mediaState(asset, archived, t);
  const duration = mediaDuration(asset);
  const labels = mediaLabels(asset, folderNames);
  return (
    <ActionContextMenu
      label={t("media.card.actionsFor", { name: asset.name })}
      title={asset.name}
      actions={actions}
      render={
        <Card
          role="article"
          aria-labelledby={titleId}
          size="sm"
          data-selected={selected || undefined}
          className="relative min-w-0 gap-0 py-0 transition-shadow hover:ring-foreground/25 has-[[data-media-open]:focus-visible]:ring-[3px] has-[[data-media-open]:focus-visible]:ring-ring/50 data-selected:ring-2 data-selected:ring-primary data-selected:hover:ring-primary"
        />
      }
    >
      <div className="relative">
        <MediaPreview asset={asset} />
        {state && (
          <MediaStateBadge
            state={state}
            className="absolute start-2 bottom-2 bg-background"
          />
        )}
        {duration && (
          <Badge
            variant="outline"
            className="absolute end-2 bottom-2 bg-background tabular-nums"
          >
            <Play aria-hidden="true" className="fill-current" />
            {duration}
          </Badge>
        )}
      </div>
      {/* A container would hold the title button's overlay inside the header. */}
      <CardHeader className="[container-type:normal]! flex-1 content-start rounded-none border-t py-3">
        <CardTitle className="min-w-0 truncate">
          <button
            type="button"
            data-media-open=""
            aria-label={t(
              archived ? "media.card.viewAsset" : "media.card.editAsset",
              { name: asset.name },
            )}
            title={asset.name}
            onClick={onOpen}
            className="block max-w-full cursor-pointer truncate outline-none after:absolute after:inset-0"
          >
            <span id={titleId}>{asset.name}</span>
          </button>
        </CardTitle>
        <CardDescription className="min-w-0 truncate text-xs tabular-nums">
          {mediaSummary(asset, { locale, duration: false, size: true })}
        </CardDescription>
        <CardAction className="relative z-10">
          <MediaMenu name={asset.name} actions={actions} />
        </CardAction>
        <MediaLabels {...labels} className="col-span-full mt-1.5" />
      </CardHeader>
      {onToggle && (
        <Checkbox
          aria-label={t("media.card.selectAsset", { name: asset.name })}
          checked={selected}
          onCheckedChange={onToggle}
          className="absolute start-2.5 top-2.5 z-10 size-5 border-foreground/30 bg-background shadow-sm dark:bg-background"
        />
      )}
    </ActionContextMenu>
  );
}

export function MediaCardSkeleton() {
  return (
    <Card size="sm" className="gap-0 py-0">
      <AspectRatio ratio={16 / 9}>
        <Skeleton className="size-full rounded-none" />
      </AspectRatio>
      <CardHeader className="rounded-none border-t py-3">
        <Skeleton className="h-5 w-3/5" />
        <Skeleton className="h-3.5 w-2/5" />
        <Skeleton className="mt-1.5 h-5 w-1/2 rounded-full" />
      </CardHeader>
    </Card>
  );
}
