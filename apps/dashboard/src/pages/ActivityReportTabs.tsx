import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ChevronRight,
  Clock3,
  Layers,
  MonitorCheck,
  PlayCircle,
} from "lucide-react";
import {
  ActivityPagination,
  activityParams,
  ErrorNotice,
  formatDuration,
  formatWhen,
  humanize,
  Loading,
  ResourceLink,
  ResultBadge,
  TechnicalDetails,
  UnverifiedBadge,
  useActivityCursor,
} from "./ActivityShared";
import {
  getProofOfPlaySummary,
  listAuditActivity,
  listProofOfPlay,
  listScreenEvents,
  normalizeScreenEvent,
  type AuditFilters,
  type EventFilters,
  type ProofFilters,
} from "../api/domains/activity";
import { MetricTile } from "../components/MetricTile";
import { Button } from "../components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui/table";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "../components/ui/drawer";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Field, FieldLabel } from "../components/ui/field";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../components/ui/sheet";
import { useDesktopLayout } from "../hooks/use-desktop-layout";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/studio/StudioCollapsible";
import type { ProofRecord } from "./ActivityShared";
import { useFormatLocale } from "../i18n";

export function ProofTab({
  range,
  filters,
  dimension,
  setDimension,
  hasActiveFilters,
  canExtendRange,
  onClearFilters,
  onExtendRange,
  onViewScreenEvents,
}: {
  range: { from: string; to: string };
  filters: Record<string, string>;
  dimension: string;
  setDimension: (value: string) => void;
  hasActiveFilters: boolean;
  canExtendRange: boolean;
  onClearFilters: () => void;
  onExtendRange: () => void;
  onViewScreenEvents?: () => void;
}) {
  const { t } = useTranslation("activity");
  const desktop = useDesktopLayout();
  const locale = useFormatLocale();
  const [selectedRecord, setSelectedRecord] = useState<ProofRecord | null>(
    null,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const params = activityParams(range, filters);
  const paramsKey = params.toString();
  const pagination = useActivityCursor(paramsKey);
  const pageParams = new URLSearchParams(params);
  if (pagination.cursor) pageParams.set("cursor", pagination.cursor);
  const query = useQuery({
    queryKey: ["activity", "proof", pageParams.toString()],
    queryFn: () =>
      listProofOfPlay(Object.fromEntries(pageParams.entries()) as ProofFilters),
  });
  const summaryParams = new URLSearchParams(params);
  summaryParams.set("dimension", dimension);
  const summary = useQuery({
    queryKey: ["activity", "proof-summary", summaryParams.toString()],
    queryFn: () =>
      getProofOfPlaySummary(
        Object.fromEntries(summaryParams.entries()) as ProofFilters & {
          dimension?: string;
        },
      ),
  });
  const screenSummaryParams = new URLSearchParams(params);
  screenSummaryParams.set("dimension", "screen");
  const screenSummary = useQuery({
    queryKey: ["activity", "proof-summary", screenSummaryParams.toString()],
    queryFn: () =>
      getProofOfPlaySummary(
        Object.fromEntries(screenSummaryParams.entries()) as ProofFilters & {
          dimension?: string;
        },
      ),
  });
  const metrics = useMemo(() => {
    const items = screenSummary.data?.items ?? [];
    // Screen playback and content exposure are kept apart on purpose: adding
    // them would count one second of wall clock once per layout zone.
    const totals = items.reduce(
      (current, item) => ({
        records: current.records + item.records,
        screenPlayback: current.screenPlayback + item.confirmedScreenPlaybackMs,
        exposure: current.exposure + item.contentExposureMs,
        failures: current.failures + item.failures,
        interrupted: current.interrupted + item.interrupted,
        completed: current.completed + item.completed + item.partial,
      }),
      {
        records: 0,
        screenPlayback: 0,
        exposure: 0,
        failures: 0,
        interrupted: 0,
        completed: 0,
      },
    );
    return {
      ...totals,
      screens: items.length,
      // This is the share of sessions with a completed or partial outcome.
      // Averaging each screen's percentage gives a one-session screen the same
      // weight as a screen with hundreds of sessions and distorts the result.
      completion: totals.records
        ? (totals.completed / totals.records) * 100
        : 0,
    };
  }, [screenSummary.data]);

  // A new filter set drops the open record; adjusted while rendering.
  const [recordParamsKey, setRecordParamsKey] = useState(paramsKey);
  if (paramsKey !== recordParamsKey) {
    setRecordParamsKey(paramsKey);
    setSelectedRecord(null);
    setDetailsOpen(false);
  }
  // The shared drawer owns Escape handling; no local listener needed.

  if (query.isLoading) return <Loading />;
  if (query.error) return <ErrorNotice error={query.error} />;

  const hasSummaryData = metrics.screens > 0;
  const records = query.data?.items ?? [];

  return (
    <>
      {hasSummaryData && (
        <section
          className="grid gap-3 rounded-xl border border-border p-4"
          aria-label={t("proof.summaryLabel")}
        >
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="grid min-w-0 flex-1 gap-1">
              <h3 className="text-base font-semibold">
                {t("proof.summaryTitle")}
              </h3>
              <p className="text-sm text-muted-foreground">
                {t("proof.summaryDescription")}
              </p>
            </div>
            <Field className="w-fit gap-1">
              <FieldLabel
                htmlFor="proof-group-by"
                className="text-xs font-medium"
              >
                {t("proof.groupBy")}
              </FieldLabel>
              <Select
                items={proofDimensionOptions.map((option) => ({
                  value: option.value,
                  label: t(option.labelKey),
                }))}
                value={dimension}
                onValueChange={(next) => {
                  if (next) setDimension(next);
                }}
              >
                <SelectTrigger id="proof-group-by" size="sm" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {proofDimensionOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </header>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <MetricTile
              icon={PlayCircle}
              label={t("proof.tiles.plays")}
              value={metrics.records.toLocaleString(locale)}
              hint={t("proof.tiles.playsHint")}
            />
            <MetricTile
              icon={Clock3}
              label={t("proof.tiles.playback")}
              value={formatDuration(metrics.screenPlayback)}
              hint={t("proof.tiles.playbackHint")}
            />
            <MetricTile
              icon={Layers}
              label={t("proof.tiles.exposure")}
              value={formatDuration(metrics.exposure)}
              hint={t("proof.tiles.exposureHint")}
            />
            <MetricTile
              icon={MonitorCheck}
              label={t("proof.tiles.completionRate")}
              value={`${metrics.completion.toLocaleString(locale, { maximumFractionDigits: 0 })}%`}
              hint={t("proof.tiles.acrossScreens", {
                count: metrics.screens,
              })}
            />
            <MetricTile
              icon={AlertTriangle}
              label={t("proof.tiles.failed")}
              value={metrics.failures.toLocaleString(locale)}
              hint={t("proof.tiles.endedUnexpectedly", {
                count: metrics.interrupted,
                value: metrics.interrupted.toLocaleString(locale),
              })}
            />
          </div>
          {(summary.data?.items?.length ?? 0) > 0 && (
            <Collapsible className="grid gap-2 rounded-xl border border-border p-3">
              <CollapsibleTrigger className="flex cursor-pointer items-center gap-1 text-left text-sm font-medium">
                {t("proof.viewBreakdown", {
                  dimension: t(
                    proofDimensionOptions.find(
                      (option) => option.value === dimension,
                    )?.labelKey ?? "proof.dimensions.screen",
                  ),
                })}
                <CollapsibleChevron orientation="right" size={15} />
              </CollapsibleTrigger>
              <CollapsibleContent className="grid gap-2">
                {summary.data?.items?.slice(0, 12).map((item) => (
                  <div
                    key={item.key}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm"
                  >
                    <span className="grid min-w-0 gap-0.5">
                      <strong className="truncate">{item.label}</strong>
                      <small className="text-xs text-muted-foreground">
                        {t("proof.confirmedRecords", { count: item.records })}
                      </small>
                    </span>
                    <span className="tabular-nums">
                      {formatDuration(item.confirmedScreenPlaybackMs)}
                    </span>
                    <span className="tabular-nums">
                      {t("proof.percentCompleted", {
                        value: item.sessionCompletionPercent.toLocaleString(
                          locale,
                          { maximumFractionDigits: 0 },
                        ),
                      })}
                    </span>
                    <span className="tabular-nums">
                      {t("proof.failures", { count: item.failures })}
                    </span>
                  </div>
                ))}
              </CollapsibleContent>
            </Collapsible>
          )}
        </section>
      )}

      <section className="grid gap-3 rounded-xl border border-border p-4">
        <header className="grid gap-1">
          <h3 className="text-base font-semibold">{t("proof.tableTitle")}</h3>
        </header>
        {records.length > 0 && desktop && (
          <div className="overflow-x-auto rounded-xl border border-border">
            <Table className="w-full min-w-[52rem] text-sm">
              <TableHeader>
                <TableRow className="border-b border-border text-left text-xs text-muted-foreground">
                  <TableHead className="px-3 py-2 font-medium">
                    {t("proof.headers.started")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium">
                    {t("proof.headers.screen")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium">
                    {t("proof.headers.presentation")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium">
                    {t("proof.headers.content")}
                  </TableHead>
                  <TableHead className="px-3 py-2 text-right font-medium">
                    {t("proof.headers.duration")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium">
                    {t("proof.headers.result")}
                  </TableHead>
                  <TableHead
                    aria-label={t("proof.openDetails")}
                    className="w-10"
                  />
                </TableRow>
              </TableHeader>
              <TableBody>
                {records.map((item) => (
                  <TableRow
                    key={item.id}
                    className="border-b border-border last:border-0 hover:bg-muted"
                  >
                    <TableCell className="px-3 py-2 whitespace-nowrap tabular-nums">
                      <time>{formatWhen(item.startedAt)}</time>
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      <span className="grid gap-0.5">
                        <Link
                          to={`/screens/${item.screenId}?tab=activity`}
                          className="font-medium text-primary hover:underline"
                        >
                          {item.screenName}
                        </Link>
                        <small className="text-xs text-muted-foreground">
                          {item.groupName}
                        </small>
                      </span>
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      <span className="grid gap-0.5">
                        <strong className="font-medium">
                          <ResourceLink
                            type={item.presentationType}
                            id={item.presentationId}
                            label={
                              item.presentationName ||
                              item.presentationId ||
                              "—"
                            }
                          />
                        </strong>
                        <small className="text-xs text-muted-foreground">
                          {[
                            item.presentationType,
                            item.presentationRevision &&
                              t("proof.revisionShort", {
                                value: item.presentationRevision,
                              }),
                            item.trigger,
                            item.scheduleId &&
                              t("proof.scheduleShort", {
                                value: item.scheduleId,
                              }),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      </span>
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      <span className="grid gap-0.5">
                        <strong className="font-medium">
                          <ResourceLink
                            type={item.contentType}
                            id={item.contentId}
                            label={
                              item.contentName ||
                              item.contentId ||
                              t("shared.rootPresentation")
                            }
                          />
                        </strong>
                        <small className="text-xs text-muted-foreground">
                          {item.contentType}
                        </small>
                      </span>
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                      {item.actualDurationMs == null
                        ? t("proof.inProgress")
                        : formatDuration(item.actualDurationMs)}
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      <span className="flex flex-wrap items-center gap-1">
                        <ResultBadge value={item.result} />
                        <UnverifiedBadge record={item} />
                      </span>
                    </TableCell>
                    <TableCell className="px-3 py-2 text-muted-foreground">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("proof.openRecordDetails", {
                          screen: item.screenName,
                        })}
                        className="rounded-md p-1 hover:bg-muted hover:text-foreground"
                        onClick={() => {
                          setSelectedRecord(item);
                          setDetailsOpen(true);
                        }}
                      >
                        <ChevronRight size={17} aria-hidden="true" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {records.length > 0 && !desktop && (
          <ul className="grid gap-2">
            {records.map((item) => (
              <li
                key={item.id}
                className="grid gap-1.5 rounded-xl border border-border p-3 text-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-1">
                    <ResultBadge value={item.result} />
                    <UnverifiedBadge record={item} />
                  </span>
                  <time className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                    {formatWhen(item.startedAt)}
                  </time>
                </div>
                <span className="grid gap-0.5">
                  <Link
                    to={`/screens/${item.screenId}?tab=activity`}
                    className="font-medium text-primary hover:underline"
                  >
                    {item.screenName}
                  </Link>
                  <small className="text-xs text-muted-foreground">
                    {item.groupName}
                  </small>
                </span>
                <p className="truncate text-[13px] text-muted-foreground">
                  {[
                    item.presentationName || item.presentationId,
                    item.contentName || item.contentId,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <div className="flex items-center justify-between gap-2">
                  <span className="tabular-nums">
                    {item.actualDurationMs == null
                      ? t("proof.inProgress")
                      : formatDuration(item.actualDurationMs)}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("proof.openRecordDetails", {
                      screen: item.screenName,
                    })}
                    className="rounded-md p-1 hover:bg-muted hover:text-foreground"
                    onClick={() => {
                      setSelectedRecord(item);
                      setDetailsOpen(true);
                    }}
                  >
                    <ChevronRight size={17} aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!records.length && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MonitorCheck size={24} aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>
                {hasActiveFilters
                  ? t("proof.emptyFilteredTitle")
                  : t("proof.emptyNoneTitle")}
              </EmptyTitle>
              <EmptyDescription>
                {hasActiveFilters
                  ? t("proof.emptyFilteredHint")
                  : t("proof.emptyNoneHint")}
              </EmptyDescription>
            </EmptyHeader>
            <div className="flex flex-wrap justify-center gap-2">
              {hasActiveFilters ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={onClearFilters}
                >
                  {t("shared.clearFilters")}
                </Button>
              ) : (
                <>
                  {canExtendRange && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={onExtendRange}
                    >
                      {t("proof.extendRange")}
                    </Button>
                  )}
                  {onViewScreenEvents && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={onViewScreenEvents}
                    >
                      {t("proof.viewScreenEvents")}
                    </Button>
                  )}
                </>
              )}
            </div>
          </Empty>
        )}
        <ActivityPagination
          pagination={pagination}
          nextCursor={query.data?.nextCursor}
        />
      </section>

      {selectedRecord && (
        <ProofDetailsDrawer
          record={selectedRecord}
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          onOpenChangeComplete={(open) => {
            if (!open) setSelectedRecord(null);
          }}
          onClose={() => setDetailsOpen(false)}
        />
      )}
    </>
  );
}

function ProofDetailsDrawer({
  record,
  open,
  onOpenChange,
  onOpenChangeComplete,
  onClose,
}: {
  record: ProofRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete: (open: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("activity");
  const phone = usePhoneLayout();
  const technicalDetails = {
    recordId: record.id,
    manifestVersion: record.manifestVersion,
    failureCode: record.failureCode,
    expectedDurationMs: record.expectedDurationMs,
    playlistItemId: record.playlistItemId,
    layoutPlacementId: record.layoutPlacementId,
    sourceId: record.sourceId,
    selectedRecordId: record.selectedRecordId,
    selectionDate: record.selectionDate,
    sourceCachedAt: record.sourceCachedAt,
    sourceRevision: record.sourceRevision,
    snapshotHash: record.snapshotHash,
    ...record.details,
  };
  const entries = Object.entries(technicalDetails).filter(([, value]) => {
    if (value == null || value === "") return false;
    return typeof value !== "boolean" || value;
  });

  const header = !phone ? (
    <SheetHeader>
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t("proof.drawer.eyebrow")}
      </p>
      <SheetTitle>
        {record.contentName || record.presentationName || record.screenName}
      </SheetTitle>
      <SheetDescription>{t("proof.drawer.description")}</SheetDescription>
    </SheetHeader>
  ) : (
    <DrawerHeader>
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t("proof.drawer.eyebrow")}
      </p>
      <DrawerTitle>
        {record.contentName || record.presentationName || record.screenName}
      </DrawerTitle>
      <DrawerDescription>{t("proof.drawer.description")}</DrawerDescription>
    </DrawerHeader>
  );
  const content = (
    <div
      className={
        !phone
          ? "grid gap-6 px-4 pb-6"
          : "min-h-0 flex-1 overflow-y-auto px-4 pb-6 grid gap-6"
      }
    >
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <ResultBadge value={record.result} />
        <UnverifiedBadge record={record} />
        <span>
          {record.actualDurationMs == null
            ? t("proof.drawer.inProgress")
            : t("proof.drawer.confirmedDuration", {
                duration: formatDuration(record.actualDurationMs),
              })}
        </span>
      </p>

      <section className="grid gap-2">
        <h3 className="text-sm font-semibold">
          {t("proof.drawer.sections.playback")}
        </h3>
        <dl className="grid gap-1.5 text-sm">
          <DetailRow
            label={t("proof.drawer.rows.started")}
            value={formatFullWhen(record.startedAt)}
          />
          <DetailRow
            label={t("proof.drawer.rows.ended")}
            value={record.endedAt ? formatFullWhen(record.endedAt) : "—"}
          />
          <DetailRow
            label={t("proof.drawer.rows.screen")}
            value={
              <Link
                to={`/screens/${record.screenId}?tab=activity`}
                className="font-medium text-primary hover:underline"
              >
                {record.screenName}
              </Link>
            }
          />
          <DetailRow
            label={t("proof.drawer.rows.group")}
            value={record.groupName || "—"}
          />
          <DetailRow
            label={t("proof.drawer.rows.trigger")}
            value={record.trigger || "—"}
          />
        </dl>
      </section>

      <section className="grid gap-2">
        <h3 className="text-sm font-semibold">
          {t("proof.drawer.sections.content")}
        </h3>
        <dl className="grid gap-1.5 text-sm">
          <DetailRow
            label={t("proof.drawer.rows.presentation")}
            value={
              <ResourceLink
                type={record.presentationType}
                id={record.presentationId}
                label={record.presentationName || record.presentationId || "—"}
              />
            }
          />
          <DetailRow
            label={t("proof.drawer.rows.revision")}
            value={record.presentationRevision || "—"}
          />
          <DetailRow
            label={t("proof.drawer.rows.content")}
            value={
              <ResourceLink
                type={record.contentType}
                id={record.contentId}
                label={
                  record.contentName ||
                  record.contentId ||
                  t("shared.rootPresentation")
                }
              />
            }
          />
          <DetailRow
            label={t("proof.drawer.rows.scheduleId")}
            value={record.scheduleId || "—"}
          />
          <DetailRow
            label={t("proof.drawer.rows.takeoverId")}
            value={record.takeoverId || "—"}
          />
        </dl>
      </section>

      {entries.length > 0 && (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">
            {t("proof.drawer.sections.metadata")}
          </h3>
          <dl className="grid gap-1.5 text-sm">
            {entries.map(([key, value]) => (
              <DetailRow
                key={key}
                label={humanize(key)}
                value={formatTechnicalValue(
                  value,
                  t("shared.detailsUnavailable"),
                )}
              />
            ))}
          </dl>
        </section>
      )}
    </div>
  );
  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange(nextOpen);
    if (!nextOpen) onClose();
  };

  return !phone ? (
    <Sheet
      open={open}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <SheetContent side="right" className="overflow-y-auto">
        {header}
        {content}
      </SheetContent>
    </Sheet>
  ) : (
    <Drawer
      open={open}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
      showSwipeHandle
    >
      <DrawerContent className="max-h-[calc(100dvh-2rem)]">
        {header}
        {content}
      </DrawerContent>
    </Drawer>
  );
}

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{value}</dd>
    </div>
  );
}

// Dimension structures hold translation keys, never rendered text. Labels are
// resolved with t() at render so the tab follows language changes.
const proofDimensionOptions = [
  { value: "screen", labelKey: "proof.dimensions.screen" },
  { value: "content", labelKey: "proof.dimensions.content" },
  { value: "presentation", labelKey: "proof.dimensions.presentation" },
  { value: "schedule", labelKey: "proof.dimensions.schedule" },
] as const;

function formatFullWhen(value: string) {
  return new Date(value).toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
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

export function EventsTab({
  range,
  filters,
}: {
  range: { from: string; to: string };
  filters: Record<string, string>;
}) {
  const { t } = useTranslation("activity");
  const desktop = useDesktopLayout();
  const params = activityParams(range, filters);
  const pagination = useActivityCursor(params.toString());
  const pageParams = new URLSearchParams(params);
  if (pagination.cursor) pageParams.set("cursor", pagination.cursor);
  const query = useQuery({
    queryKey: ["activity", "events", pageParams.toString()],
    queryFn: () =>
      listScreenEvents(
        Object.fromEntries(pageParams.entries()) as EventFilters,
      ).then((page) => ({
        ...page,
        items: page.items.map(normalizeScreenEvent),
      })),
    refetchInterval: 20_000,
  });
  if (query.isLoading) return <Loading />;
  if (query.error) return <ErrorNotice error={query.error} />;
  return (
    <section className="grid gap-3 rounded-xl border border-border p-4">
      <header className="grid gap-1">
        <h3 className="text-base font-semibold">{t("events.title")}</h3>
        <p className="text-sm text-muted-foreground">
          {t("events.description")}
        </p>
      </header>
      {desktop ? (
        <div className="overflow-x-auto rounded-xl border border-border">
          <Table className="w-full min-w-[56rem] text-sm">
            <TableHeader>
              <TableRow className="border-b border-border text-left text-xs text-muted-foreground">
                <TableHead className="px-3 py-2 font-medium">
                  {t("events.headers.severity")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("events.headers.time")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("events.headers.screen")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("events.headers.event")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("events.headers.resource")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("events.headers.result")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("events.headers.details")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data?.items?.map((item) => (
                <TableRow
                  key={item.id}
                  className="border-b border-border align-top last:border-0"
                >
                  <TableCell className="px-3 py-2">
                    <ResultBadge value={item.severity} />
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <span className="grid gap-0.5">
                      <time className="whitespace-nowrap tabular-nums">
                        {formatWhen(item.timestamp)}
                      </time>
                      <small className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {t("events.receivedAt", {
                          when: formatWhen(item.receivedAt),
                        })}
                      </small>
                    </span>
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <span className="grid gap-0.5">
                      <Link
                        to={`/screens/${item.screenId}?tab=activity`}
                        className="font-medium text-primary hover:underline"
                      >
                        {item.screenName}
                      </Link>
                      <small className="text-xs text-muted-foreground">
                        {item.groupName}
                      </small>
                    </span>
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <span className="grid gap-0.5">
                      <strong className="font-medium">
                        {humanize(item.eventType)}
                      </strong>
                      <small className="text-xs text-muted-foreground">
                        {t("events.sequence", {
                          category: item.category,
                          sequence: item.sequence ?? t("events.serverAssigned"),
                        })}
                      </small>
                    </span>
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    {item.relatedId ? (
                      <span className="grid gap-0.5">
                        <strong className="font-medium">
                          <ResourceLink
                            type={item.relatedType}
                            id={item.relatedId}
                            label={item.relatedId}
                          />
                        </strong>
                        <small className="text-xs text-muted-foreground">
                          {item.relatedType}
                        </small>
                      </span>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <ResultBadge value={item.result} />
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <TechnicalDetails
                      value={{
                        failureCode: item.failureCode,
                        failureMessage: item.failureMessage,
                        manifestVersion: item.manifestVersion,
                        ...item.details,
                      }}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <ul className="grid gap-2">
          {query.data?.items?.map((item) => (
            <li
              key={item.id}
              className="grid gap-1.5 rounded-xl border border-border p-3 text-sm"
            >
              <div className="flex items-center justify-between gap-2">
                <ResultBadge value={item.severity} />
                <span className="grid justify-items-end gap-0.5">
                  <time className="whitespace-nowrap tabular-nums">
                    {formatWhen(item.timestamp)}
                  </time>
                  <small className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                    {t("events.receivedAt", {
                      when: formatWhen(item.receivedAt),
                    })}
                  </small>
                </span>
              </div>
              <span className="grid gap-0.5">
                <strong className="font-medium">
                  {humanize(item.eventType)}
                </strong>
                <small className="text-xs text-muted-foreground">
                  {t("events.sequence", {
                    category: item.category,
                    sequence: item.sequence ?? t("events.serverAssigned"),
                  })}
                </small>
              </span>
              <span className="grid gap-0.5">
                <Link
                  to={`/screens/${item.screenId}?tab=activity`}
                  className="font-medium text-primary hover:underline"
                >
                  {item.screenName}
                </Link>
                <small className="text-xs text-muted-foreground">
                  {item.groupName}
                </small>
              </span>
              {item.relatedId ? (
                <span className="grid gap-0.5">
                  <strong className="font-medium">
                    <ResourceLink
                      type={item.relatedType}
                      id={item.relatedId}
                      label={item.relatedId}
                    />
                  </strong>
                  <small className="text-xs text-muted-foreground">
                    {item.relatedType}
                  </small>
                </span>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <ResultBadge value={item.result} />
                <TechnicalDetails
                  value={{
                    failureCode: item.failureCode,
                    failureMessage: item.failureMessage,
                    manifestVersion: item.manifestVersion,
                    ...item.details,
                  }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {!query.data?.items?.length && (
        <Empty className="min-h-40 p-6">
          <EmptyHeader>
            <EmptyTitle>{t("events.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("events.empty")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <ActivityPagination
        pagination={pagination}
        nextCursor={query.data?.nextCursor}
      />
    </section>
  );
}

export function AuditTab({
  range,
  filters,
}: {
  range: { from: string; to: string };
  filters: Record<string, string>;
}) {
  const { t } = useTranslation("activity");
  const desktop = useDesktopLayout();
  const params = activityParams(range, filters);
  const pagination = useActivityCursor(params.toString());
  const pageParams = new URLSearchParams(params);
  if (pagination.cursor) pageParams.set("cursor", pagination.cursor);
  const query = useQuery({
    queryKey: ["activity", "audit", pageParams.toString()],
    queryFn: () =>
      listAuditActivity(
        Object.fromEntries(pageParams.entries()) as AuditFilters,
      ),
  });
  if (query.isLoading) return <Loading />;
  if (query.error) return <ErrorNotice error={query.error} />;
  return (
    <section className="grid gap-3 rounded-xl border border-border p-4">
      <header className="grid gap-1">
        <h3 className="text-base font-semibold">{t("audit.title")}</h3>
        <p className="text-sm text-muted-foreground">
          {t("audit.description")}
        </p>
      </header>
      {desktop ? (
        <div className="overflow-x-auto rounded-xl border border-border">
          <Table className="w-full min-w-[56rem] text-sm">
            <TableHeader>
              <TableRow className="border-b border-border text-left text-xs text-muted-foreground">
                <TableHead className="px-3 py-2 font-medium">
                  {t("audit.headers.time")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("audit.headers.actor")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("audit.headers.action")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("audit.headers.resource")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("audit.headers.result")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("audit.headers.summary")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("audit.headers.details")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data?.items?.map((item) => (
                <TableRow
                  key={item.id}
                  className="border-b border-border align-top last:border-0"
                >
                  <TableCell className="px-3 py-2 whitespace-nowrap tabular-nums">
                    <time>{formatWhen(item.timestamp)}</time>
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <span className="grid gap-0.5">
                      <strong className="font-medium">{item.actorName}</strong>
                      <small className="text-xs text-muted-foreground">
                        {item.actorUsername}
                      </small>
                    </span>
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <span className="grid gap-0.5">
                      <strong className="font-medium">
                        {humanize(item.action)}
                      </strong>
                      <small className="text-xs text-muted-foreground">
                        {item.action}
                      </small>
                    </span>
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <span className="grid gap-0.5">
                      <strong className="font-medium">
                        <ResourceLink
                          type={item.resourceType}
                          id={item.resourceId}
                          label={item.resourceName || item.resourceId || "—"}
                        />
                      </strong>
                      <small className="text-xs text-muted-foreground">
                        {item.resourceType}
                      </small>
                    </span>
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <ResultBadge value={item.result} />
                  </TableCell>
                  <TableCell className="px-3 py-2">{item.summary}</TableCell>
                  <TableCell className="px-3 py-2">
                    <TechnicalDetails
                      value={{
                        requestId: item.requestId,
                        ipAddress: item.ipAddress,
                        ...item.metadata,
                      }}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <ul className="grid gap-2">
          {query.data?.items?.map((item) => (
            <li
              key={item.id}
              className="grid gap-1.5 rounded-xl border border-border p-3 text-sm"
            >
              <div className="flex items-center justify-between gap-2">
                <ResultBadge value={item.result} />
                <time className="whitespace-nowrap tabular-nums">
                  {formatWhen(item.timestamp)}
                </time>
              </div>
              <span className="grid gap-0.5">
                <strong className="font-medium">{humanize(item.action)}</strong>
                <small className="text-xs text-muted-foreground">
                  {item.actorName} · {item.actorUsername}
                </small>
              </span>
              <span className="grid gap-0.5">
                <strong className="font-medium">
                  <ResourceLink
                    type={item.resourceType}
                    id={item.resourceId}
                    label={item.resourceName || item.resourceId || "—"}
                  />
                </strong>
                <small className="text-xs text-muted-foreground">
                  {item.resourceType}
                </small>
              </span>
              {item.summary ? <p>{item.summary}</p> : null}
              <TechnicalDetails
                value={{
                  requestId: item.requestId,
                  ipAddress: item.ipAddress,
                  ...item.metadata,
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {!query.data?.items?.length && (
        <Empty className="min-h-40 p-6">
          <EmptyHeader>
            <EmptyTitle>{t("audit.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("audit.empty")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <ActivityPagination
        pagination={pagination}
        nextCursor={query.data?.nextCursor}
      />
    </section>
  );
}
