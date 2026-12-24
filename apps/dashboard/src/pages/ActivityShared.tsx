import { cn } from "cn";
import { useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";

import { Pagination } from "../components/Pagination";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/studio/StudioCollapsible";
import { Skeleton } from "../components/ui/skeleton";
import { apiErrorMessage } from "../i18n";

export type ActivityResult =
  | "playing"
  | "completed"
  | "partial"
  | "skipped"
  | "failed"
  | "unknown"
  | "recovered"
  | "success";

export type Overview = {
  range: { from: string; to: string };
  cards: {
    screensWithReportingGaps: number;
    /** Wall-clock screen time: the union of root presentation intervals. */
    confirmedScreenPlaybackMs: number;
    /** Sum of child content intervals; may exceed wall clock across zones. */
    contentExposureMs: number;
    playbackFailures: number;
    interruptedPlays: number;
    takeoverActivations: number;
    failedPlayerUpdates: number;
    recentAdministrativeChanges: number;
  };
  /**
   * Measured right now rather than over the selected range. Every measured
   * screen is in exactly one of the four states, so they sum to `measured`.
   * `online` counts reachability and deliberately overlaps the others.
   * Absent when the fleet query fails; callers omit the section instead
   * of rendering zeroes that would assert an all-down fleet.
   */
  fleet?: {
    measured: number;
    online: number;
    healthy: number;
    impaired: number;
    offline: number;
    unmeasured: number;
  };
  timeline: {
    id: string;
    timestamp: string;
    domain: string;
    severity: string;
    description: string;
    screenId?: string;
    resourceId?: string;
  }[];
};

export type ProofRecord = {
  id: string;
  startedAt: string;
  endedAt?: string;
  screenId: string;
  screenName: string;
  groupName?: string;
  presentationType?: string;
  presentationId?: string;
  presentationRevision?: string;
  presentationName?: string;
  contentType?: string;
  contentId?: string;
  contentName?: string;
  playlistItemId?: string;
  layoutPlacementId?: string;
  actualDurationMs?: number;
  expectedDurationMs?: number;
  result: ActivityResult;
  trigger?: string;
  scheduleId?: string;
  takeoverId?: string;
  manifestVersion?: number;
  failureCode?: string;
  sourceId?: string;
  selectedRecordId?: string;
  selectionDate?: string;
  sourceCachedAt?: string;
  sourceRevision?: string;
  snapshotHash?: string;
  sessionType:
    "presentation" | "content" | "layout_placement" | "playlist_item";
  terminalReason?: string;
  /** The Player attempted the content but could not confirm it was shown. */
  presentationEvidence?: "unverifiable";
  details: Record<string, unknown>;
};

export type ProofPage = { items: ProofRecord[]; nextCursor?: string };
export type ProofSummary = {
  dimension: string;
  items: {
    key: string;
    label: string;
    confirmedScreenPlaybackMs: number;
    contentExposureMs: number;
    records: number;
    completed: number;
    failures: number;
    partial: number;
    unknown: number;
    interrupted: number;
    /**
     * The share of sessions that completed or ran partially. Deliberately not
     * called coverage: nothing here compares actual playback against what was
     * scheduled to play.
     */
    sessionCompletionPercent: number;
  }[];
};

export type ScreenEvent = {
  id: string;
  timestamp: string;
  receivedAt: string;
  screenId: string;
  screenName: string;
  groupName?: string;
  sequence?: number;
  eventType: string;
  category: string;
  severity: string;
  description: string;
  relatedType?: string;
  relatedId?: string;
  result: string;
  manifestVersion?: number;
  failureCode?: string;
  failureMessage?: string;
  details: Record<string, unknown>;
};
export type EventPage = { items: ScreenEvent[]; nextCursor?: string };

export type AuditRecord = {
  id: string;
  timestamp: string;
  actorId?: string;
  actorName: string;
  actorUsername?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  resourceName?: string;
  result: string;
  ipAddress?: string;
  requestId?: string;
  summary: string;
  metadata: Record<string, unknown>;
};
export type AuditPage = { items: AuditRecord[]; nextCursor?: string };

export function activityParams(
  range: { from: string; to: string },
  values: Record<string, string>,
) {
  const params = new URLSearchParams({ from: range.from, to: range.to });
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
  }
  return params;
}

type CursorPagination = {
  cursor: string;
  canGoBack: boolean;
  next: (cursor: string) => void;
  previous: () => void;
};

export function useActivityCursor(resetKey: string): CursorPagination {
  const [history, setHistory] = useState<string[]>([""]);
  // A new filter set starts from the first page; adjusted while rendering.
  const [historyKey, setHistoryKey] = useState(resetKey);
  if (resetKey !== historyKey) {
    setHistoryKey(resetKey);
    setHistory([""]);
  }
  return {
    cursor: history[history.length - 1] ?? "",
    canGoBack: history.length > 1,
    next: (cursor) => setHistory((current) => [...current, cursor]),
    previous: () =>
      setHistory((current) =>
        current.length > 1 ? current.slice(0, -1) : current,
      ),
  };
}

export function ActivityPagination({
  pagination,
  nextCursor,
}: {
  pagination: CursorPagination;
  nextCursor?: string;
}) {
  const { t } = useTranslation("activity");
  if (!pagination.canGoBack && !nextCursor) return null;
  return (
    <Pagination
      className="activity-pagination"
      label={t("shared.paginationLabel")}
      previous={pagination.previous}
      previousDisabled={!pagination.canGoBack}
      next={() => nextCursor && pagination.next(nextCursor)}
      nextDisabled={!nextCursor}
    />
  );
}

export function ResourceLink({
  type,
  id,
  label,
}: {
  type?: string;
  id?: string;
  label: string;
}) {
  if (!id) return <>{label}</>;
  const path =
    type === "screen"
      ? `/screens/${id}`
      : type === "playlist"
        ? `/playlists/${id}`
        : type === "layout"
          ? `/layouts/${id}`
          : type === "schedule"
            ? `/schedules/${id}`
            : ["asset", "media", "widget", "source"].includes(type ?? "")
              ? `/assets?search=${encodeURIComponent(id)}`
              : type === "user"
                ? `/settings/users`
                : undefined;
  return path ? <Link to={path}>{label}</Link> : <>{label}</>;
}

export function TechnicalDetails({
  value,
}: {
  value: Record<string, unknown>;
}) {
  const entries = Object.entries(value).filter(
    ([, item]) => item != null && item !== "",
  );
  const { t } = useTranslation("activity");
  if (!entries.length) return <span>—</span>;
  return (
    <Collapsible className="grid gap-1 text-xs">
      <CollapsibleTrigger className="w-fit cursor-pointer text-left font-medium text-primary hover:underline">
        {t("shared.viewDetails")}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <dl className="grid gap-1 rounded-lg border border-border bg-muted/50 p-2">
          {entries.map(([key, item]) => (
            <div key={key} className="flex flex-wrap gap-x-2">
              <dt className="shrink-0 text-muted-foreground">
                {humanize(key)}
              </dt>
              <dd className="min-w-0 flex-1 break-words">
                {formatTechnicalValue(item, t("shared.detailsUnavailable"))}
              </dd>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

function formatTechnicalValue(value: unknown, unavailable: string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value == null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return unavailable;
  }
}

const failedResults = new Set([
  "failed",
  "failure",
  "denied",
  "critical",
  "error",
]);
const resultDots: Record<string, string> = {
  completed: "bg-emerald-600",
  playing: "bg-emerald-600",
  success: "bg-emerald-600",
  recovered: "bg-emerald-600",
  partial: "bg-amber-500",
  warning: "bg-amber-500",
};

/**
 * Failures carry a filled badge. Every other outcome is an outline with a
 * dot, so a page of routine results does not compete with the one that failed.
 */
export function ResultBadge({ value }: { value: string }) {
  if (failedResults.has(value))
    return <Badge variant="destructive">{humanize(value)}</Badge>;
  return (
    <Badge variant="outline" className="font-normal">
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full",
          resultDots[value] ?? "bg-muted-foreground",
        )}
      />
      {humanize(value)}
    </Badge>
  );
}

/**
 * Content the Player attempted but could not verify: a website frame that
 * loaded, which is also what a refused or failed page looks like to it. It is
 * not a failure, and it is not proof of display either.
 */
export function UnverifiedBadge({
  record,
}: {
  record: Pick<ProofRecord, "presentationEvidence">;
}) {
  const { t } = useTranslation("activity");
  if (record.presentationEvidence !== "unverifiable") return null;
  return (
    <Badge variant="outline" title={t("proof.unverifiedDescription")}>
      {t("proof.unverified")}
    </Badge>
  );
}

export function Loading() {
  const { t } = useTranslation("activity");
  return (
    <div className="grid gap-2" aria-label={t("shared.loadingActivity")}>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}
export function ErrorNotice({ error }: { error: Error }) {
  return (
    <Alert variant="destructive">
      <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
    </Alert>
  );
}
export function formatWhen(value: string) {
  return new Date(value).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
/** A whole day, spelled out for a group heading in the reader's locale. */
export function formatDay(value: string) {
  return new Date(value).toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}
export function formatDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours
    ? `${hours}h ${minutes}m`
    : minutes
      ? `${minutes}m ${remainder}s`
      : `${remainder}s`;
}
export function humanize(value: string) {
  return value
    .replaceAll("_", " ")
    .replaceAll(".", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
