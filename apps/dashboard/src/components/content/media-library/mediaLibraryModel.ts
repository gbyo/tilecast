import type { TFunction } from "i18next";
import type { Asset, AssetStatus } from "../../../api/types";
import { formatBytes } from "../../../lib/formatBytes";
import { formatDurationClock } from "../../../lib/formatDuration";

type ContentT = TFunction<["content", "common"], undefined>;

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

export type MediaState = {
  kind: "expired" | "archived" | "failed" | "working";
  label: string;
};

/** The state worth a badge. Ready media is the normal case and has none. */
export function mediaState(
  asset: Asset,
  archived: boolean,
  t: ContentT,
): MediaState | undefined {
  if (archived)
    return isExpiredAsset(asset)
      ? { kind: "expired", label: t("media.badge.expired") }
      : { kind: "archived", label: t("media.badge.archived") };
  if (asset.processingStatus === "ready") return undefined;
  return {
    kind: asset.processingStatus === "failed" ? "failed" : "working",
    label: statusLabel(asset.processingStatus, t),
  };
}

/** Width and height, or what a Widget shows in place of them. */
function mediaDimensions(asset: Asset) {
  if (asset.width && asset.height) return `${asset.width} × ${asset.height}`;
  if (asset.type !== "widget") return "";
  // i18n-ignore: brand name stays Latin in every language
  if (asset.widget?.provider === "youtube") return "YouTube";
  return (
    asset.widget?.provider?.toUpperCase() ?? asset.website?.displayUrl ?? ""
  );
}

export function mediaDuration(asset: Asset) {
  return asset.type === "video"
    ? formatDurationClock(asset.durationSeconds)
    : "";
}

/** One line of facts. A separate column or badge leaves its fact out. */
export function mediaSummary(
  asset: Asset,
  {
    locale,
    duration,
    size,
  }: Record<"duration" | "size", boolean> & {
    locale: string;
  },
) {
  return [
    duration && mediaDuration(asset),
    mediaDimensions(asset),
    size && asset.originalSize > 0 && formatBytes(asset.originalSize, locale),
  ]
    .filter(Boolean)
    .join(" · ");
}

export type MediaLabel = {
  id: string;
  name: string;
  /** Tags carry a color; a folder has none. */
  color?: string;
};

/** The folder first, then the tags, cut to what one row can hold. */
export function mediaLabels(
  asset: Asset,
  folderNames: ReadonlyMap<string, string> | undefined,
  limit = 2,
): { shown: MediaLabel[]; hidden: MediaLabel[] } {
  const folder = asset.folderId ? folderNames?.get(asset.folderId) : undefined;
  const all: MediaLabel[] = [
    ...(folder ? [{ id: `folder:${asset.folderId}`, name: folder }] : []),
    ...(asset.tags ?? []).map(({ id, name, color }) => ({ id, name, color })),
  ];
  return { shown: all.slice(0, limit), hidden: all.slice(limit) };
}
