import { cn } from "cn";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { apiErrorMessage, translateKnown } from "../i18n";
import { MetricTile } from "../components/MetricTile";
import type { ResolvedTimeRange } from "../components/TimeRangePicker";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../components/ui/empty";
import { buttonVariants } from "../components/ui/button";
import { ActivityList, ActivitySection, MetricGrid } from "./ActivitySection";
import { ErrorNotice, humanize, Loading } from "./ActivityShared";
import {
  IncidentActionButtons,
  IncidentRow,
  isActivelyFailing,
  useCanActOnIncidents,
  useIncidentAction,
  type Incident,
} from "./ActivityIncidentShared";
import { activityQueries } from "../data/activity";
import { buildActivityLink } from "./activityLinks";

export type { Incident, IncidentStatus } from "./ActivityIncidentShared";

export type IncidentAnalytics = {
  activeIncidents: number;
  incidentsOpened: number;
  incidentsResolved: number;
  meanTimeToRecoverSeconds: number | null;
  medianTimeToRecoverSeconds: number | null;
  longestIncidentSeconds: number | null;
  longestIncidentTitle?: string;
  automaticRecoveries: number;
  manualRecoveries: number;
  recurring: {
    screenId?: string;
    screenName: string;
    incidentType: string;
    incidents: number;
    occurrences: number;
  }[];
  byScreen: Breakdown[];
  byLocation: Breakdown[];
  byDeviceModel: Breakdown[];
  byPlayerVersion: Breakdown[];
  byFailureCode: Breakdown[];
  byType: Breakdown[];
};

type Breakdown = { key: string; label: string; count: number };

function formatSeconds(value: number | null) {
  // Null means nothing recovered in this range. Showing 0 would read as
  // instant recovery, which is the opposite of no data.
  if (value == null) return translateKnown("activity:shared.noData", "No data");
  const minutes = Math.round(value / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

/**
 * How many incidents the Overview preview shows before deferring to the
 * Incidents tab. The panel is one section of a long page, so a bad day on a
 * large fleet must not push everything below it off the screen. The server
 * orders incidents worst-first, so a truncated preview still leads with what
 * matters most, and the count beside the heading stays the true total.
 */
const PREVIEW_FAILING = 5;

/**
 * The Activity Overview's "Needs attention" section.
 *
 * It reads currently open and acknowledged incidents rather than whichever
 * warning happened to be latest, so a screen that failed five times is one
 * item and a screen that recovered is no longer presented as broken. An
 * incident that ended on its own is left out entirely — it is logged on the
 * Incidents tab and needs nothing from anyone. The list is current state, not
 * a range-scoped report, and says so.
 */
export function NeedsAttentionPanel() {
  const { t } = useTranslation("activity");
  const canAct = useCanActOnIncidents();
  const act = useIncidentAction();
  const query = useQuery({
    ...activityQueries.incidents({ status: "active" }),
    refetchInterval: 30_000,
  });

  if (query.isLoading) return <Loading />;
  if (query.error) return <ErrorNotice error={query.error} />;
  // The server orders these: still-failing first, then by severity, then the
  // longest unresolved, then the most recently updated.
  const items = query.data?.items ?? [];
  const failing = items.filter(isActivelyFailing);

  const actions = (incident: Incident) =>
    canAct ? (
      <IncidentActionButtons
        incident={incident}
        pending={act.isPending}
        onAct={(action) => act.mutate({ id: incident.id, action })}
      />
    ) : undefined;

  return (
    <ActivitySection
      title={t("incidents.attentionTitle")}
      badge={
        failing.length > 0 ? (
          <Badge variant="destructive">{failing.length}</Badge>
        ) : undefined
      }
      description={t("incidents.attentionDescription")}
      label={t("incidents.attentionLabel")}
      flush
      action={
        <Link
          className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          to={buildActivityLink("incidents")}
        >
          {t("incidents.allIncidents")}
        </Link>
      }
    >
      {act.error && (
        <Alert variant="destructive" className="mx-3 mb-3 w-auto">
          <AlertDescription>{apiErrorMessage(act.error)}</AlertDescription>
        </Alert>
      )}

      {failing.length === 0 ? (
        <Empty className="min-h-40 p-6">
          <EmptyHeader>
            <EmptyTitle>{t("incidents.emptyAttentionTitle")}</EmptyTitle>
            <EmptyDescription>{t("incidents.emptyAttention")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <ActivityList>
            {failing.slice(0, PREVIEW_FAILING).map((incident) => (
              <IncidentRow
                key={incident.id}
                incident={incident}
                actions={actions(incident)}
              />
            ))}
          </ActivityList>
          <TruncationNotice shown={PREVIEW_FAILING} total={failing.length} />
        </>
      )}
    </ActivitySection>
  );
}

/**
 * Says what the preview left out and where the rest lives. Silence would read
 * as "this is all of them", which is the one thing a truncated list of open
 * problems must never imply.
 */
function TruncationNotice({ shown, total }: { shown: number; total: number }) {
  const { t } = useTranslation("activity");
  const hidden = total - shown;
  if (hidden <= 0) return null;
  return (
    <p className="border-t border-border px-3 py-2.5 text-sm">
      <Link
        to={buildActivityLink("incidents")}
        className="font-medium text-primary hover:underline"
      >
        {t("incidents.moreStillFailing", { count: hidden })}
      </Link>
    </p>
  );
}

/**
 * Incident analytics over the selected range. Every count here is historical
 * except "active incidents", which is labelled as measured now.
 */
export function IncidentAnalyticsPanel({
  range,
}: {
  range: ResolvedTimeRange;
}) {
  const { t } = useTranslation("activity");
  const query = useQuery(
    activityQueries.incidentAnalytics({ from: range.from, to: range.to }),
  );
  const data = query.data;
  if (!data) return null;
  // Go marshals empty slices as null, and an older server may not send these
  // collections at all; the panel indexes into them directly.
  const recurring = data.recurring ?? [];

  const duringRange = t("overview.duringRange", { range: range.label });
  return (
    <ActivitySection
      title={t("incidents.analyticsTitle")}
      description={t("incidents.analyticsDescription", { range: range.label })}
      label={t("incidents.analyticsLabel")}
    >
      <div className="grid gap-5">
        <MetricGrid className="sm:grid-cols-3 lg:grid-cols-6">
          <MetricTile
            variant="plain"
            label={t("incidents.tiles.active")}
            value={data.activeIncidents}
            // The one tile that is not range-scoped, said plainly rather than
            // left to look like part of the historical set.
            hint={t("incidents.tiles.activeHint")}
          />
          <MetricTile
            variant="plain"
            label={t("incidents.tiles.opened")}
            value={data.incidentsOpened}
            hint={duringRange}
          />
          <MetricTile
            variant="plain"
            label={t("incidents.tiles.resolved")}
            value={data.incidentsResolved}
            hint={duringRange}
          />
          <MetricTile
            variant="plain"
            label={t("incidents.tiles.mean")}
            value={formatSeconds(data.meanTimeToRecoverSeconds)}
            // The median is shown beside the mean because one long outage
            // drags the mean away from the typical case.
            hint={t("incidents.tiles.medianHint", {
              value: formatSeconds(data.medianTimeToRecoverSeconds),
            })}
          />
          <MetricTile
            variant="plain"
            label={t("incidents.tiles.longest")}
            value={formatSeconds(data.longestIncidentSeconds)}
            hint={data.longestIncidentTitle || duringRange}
          />
          <MetricTile
            variant="plain"
            label={t("incidents.tiles.recoveredOwn")}
            value={data.automaticRecoveries}
            hint={t("incidents.tiles.closedByHand", {
              count: data.manualRecoveries,
            })}
          />
        </MetricGrid>

        {recurring.length > 0 && (
          <div className="grid gap-1">
            <h3 className="text-xs text-muted-foreground">
              {t("incidents.recurringTitle")}
            </h3>
            <ul className="grid divide-y divide-border">
              {recurring.map((item) => (
                <li
                  key={`${item.screenId}-${item.incidentType}`}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm last:pb-0"
                >
                  <span className="grid min-w-0 gap-0.5">
                    <strong className="truncate font-medium">
                      {item.screenName}
                    </strong>
                    <small className="text-xs text-muted-foreground">
                      {humanize(item.incidentType)}
                    </small>
                  </span>
                  {/* Separate counts: five short outages and one outage
                      reported five times are different problems. */}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {t("incidents.recurringIncidents", {
                      count: item.incidents,
                    })}{" "}
                    ·{" "}
                    {t("incidents.recurringOccurrences", {
                      count: item.occurrences,
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="grid gap-x-8 gap-y-5 border-t border-border pt-4 empty:hidden sm:grid-cols-2 lg:grid-cols-3">
          {(
            [
              [t("incidents.groups.byScreen"), data.byScreen ?? []],
              [t("incidents.groups.byLocation"), data.byLocation ?? []],
              [t("incidents.groups.byDeviceModel"), data.byDeviceModel ?? []],
              [
                t("incidents.groups.byPlayerVersion"),
                data.byPlayerVersion ?? [],
              ],
              [t("incidents.groups.byFailureCode"), data.byFailureCode ?? []],
              [t("incidents.groups.byType"), data.byType ?? []],
            ] as [string, Breakdown[]][]
          )
            .filter(([, items]) => items.length > 0)
            .map(([label, items]) => (
              <section key={label} className="grid gap-1.5">
                <h3 className="text-xs text-muted-foreground">{label}</h3>
                <ul className="grid gap-1 text-sm">
                  {items.slice(0, 6).map((item) => (
                    <li
                      key={item.key || item.label}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="min-w-0 truncate">
                        {humanize(item.label)}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {item.count}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
        </div>
      </div>
    </ActivitySection>
  );
}
