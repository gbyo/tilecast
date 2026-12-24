import {
  Archive,
  CircleAlert,
  ClockAlert,
  EllipsisVertical,
  Folder,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "cn";
import type { Asset } from "../../../api/types";
import {
  ActionMenuButton,
  type StudioActionGroup,
} from "../../studio/ActionMenu";
import { AspectRatio } from "../../ui/aspect-ratio";
import { Badge } from "../../ui/badge";
import { Spinner } from "../../ui/spinner";
import { AssetPreview } from "../AssetPreview";
import type { MediaLabel, MediaState } from "./mediaLibraryModel";

/**
 * A 16:9 frame for any orientation. Portrait media is shown whole, because a
 * landscape crop of a portrait sign hides most of it.
 */
export function MediaPreview({
  asset,
  className,
}: {
  asset: Asset;
  className?: string;
}) {
  const portrait = Boolean(
    asset.width && asset.height && asset.height > asset.width,
  );
  return (
    <AspectRatio
      ratio={16 / 9}
      className={cn(
        "grid place-items-center overflow-hidden bg-muted text-muted-foreground [&>img]:absolute [&>img]:inset-0 [&>img]:size-full",
        portrait ? "[&>img]:object-contain" : "[&>img]:object-cover",
        className,
      )}
    >
      <AssetPreview asset={asset} />
    </AspectRatio>
  );
}

const stateIcons = {
  expired: ClockAlert,
  archived: Archive,
  failed: CircleAlert,
};

export function MediaStateBadge({
  state,
  className,
}: {
  state: MediaState;
  className?: string;
}) {
  const Icon = state.kind === "working" ? undefined : stateIcons[state.kind];
  return (
    <Badge
      variant="outline"
      className={cn(state.kind === "failed" && "text-destructive", className)}
    >
      {Icon ? (
        <Icon aria-hidden="true" />
      ) : (
        <Spinner role="presentation" aria-hidden="true" />
      )}
      {state.label}
    </Badge>
  );
}

/** Folder and tags on one line. Labels past the limit become a count. */
export function MediaLabels({
  shown,
  hidden,
  className,
}: {
  shown: MediaLabel[];
  hidden: MediaLabel[];
  className?: string;
}) {
  if (shown.length === 0) return null;
  return (
    <div className={cn("flex min-w-0 items-center gap-1", className)}>
      {shown.map((label) => (
        <Badge key={label.id} variant="outline" className="min-w-0 shrink">
          {label.color ? (
            <span
              className="size-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: label.color }}
              aria-hidden="true"
            />
          ) : (
            <Folder aria-hidden="true" />
          )}
          <span className="truncate">{label.name}</span>
        </Badge>
      ))}
      {hidden.length > 0 && (
        <Badge variant="secondary" className="tabular-nums">
          <span aria-hidden="true">+{hidden.length}</span>
          <span className="sr-only">
            {hidden.map((label) => label.name).join(", ")}
          </span>
        </Badge>
      )}
    </div>
  );
}

/** The three-dot menu. Selecting hides it but keeps its space, so nothing moves. */
export function MediaMenu({
  name,
  actions,
}: {
  name: string;
  actions: StudioActionGroup[];
}) {
  const { t } = useTranslation("content");
  if (actions.length === 0)
    return (
      <span
        aria-hidden="true"
        className="ms-auto block size-7 any-pointer-coarse:size-11"
      />
    );
  return (
    <ActionMenuButton
      label={t("media.card.actionsFor", { name })}
      actions={actions}
      variant="ghost"
      size="icon-sm"
      triggerIcon={<EllipsisVertical aria-hidden="true" />}
    />
  );
}
