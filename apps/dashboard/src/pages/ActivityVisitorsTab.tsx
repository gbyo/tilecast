import { useQuery } from "@tanstack/react-query";
import { Clock3, Files, Hand, Pointer } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { MetricTile } from "../components/MetricTile";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui/table";
import { activityQueries } from "../data/activity";
import { useFormatLocale } from "../i18n";
import { ActivitySection, ActivityTable, MetricGrid } from "./ActivitySection";
import {
  ErrorNotice,
  formatDuration,
  Loading,
  ResourceLink,
} from "./ActivityShared";

/** How visitors used interactive screens. It counts sessions, not people. */
export function VisitorsTab({
  range,
  filters,
}: {
  range: { from: string; to: string };
  filters: Record<string, string>;
}) {
  const { t } = useTranslation("activity");
  const locale = useFormatLocale();
  const report = useQuery({
    ...activityQueries.visitors({
      ...range,
      screen: filters.screen || undefined,
      group: filters.group || undefined,
    }),
    refetchInterval: 30_000,
  });
  if (report.isPending) return <Loading />;
  if (report.error) return <ErrorNotice error={report.error} />;
  const { data } = report;
  if (data.sessions === 0)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Pointer aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{t("visitors.emptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("visitors.empty")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );

  const number = (value: number) => value.toLocaleString(locale);
  return (
    <>
      <ActivitySection
        title={t("visitors.title")}
        description={t("visitors.description")}
      >
        <MetricGrid>
          <MetricTile
            variant="plain"
            icon={Hand}
            label={t("visitors.sessions")}
            value={number(data.sessions)}
          />
          <MetricTile
            variant="plain"
            icon={Clock3}
            label={t("visitors.averageDuration")}
            value={formatDuration(data.averageDurationMs)}
          />
          <MetricTile
            variant="plain"
            icon={Files}
            label={t("visitors.averagePages")}
            value={number(data.averagePages)}
          />
          <MetricTile
            variant="plain"
            icon={Pointer}
            label={t("visitors.actions")}
            value={number(data.actions)}
          />
        </MetricGrid>
      </ActivitySection>
      {data.topActions.length > 0 && (
        <Report
          title={t("visitors.topActions")}
          headers={[
            t("visitors.action"),
            t("visitors.layout"),
            t("visitors.uses"),
            t("visitors.sessions"),
          ]}
          rows={data.topActions.map((action) => ({
            key: `${action.layoutId}/${action.placementId}`,
            cells: [
              action.label || (
                <span className="text-muted-foreground">
                  {t("visitors.removedAction")}
                </span>
              ),
              action.layoutName ? (
                <ResourceLink
                  type="layout"
                  id={action.layoutId}
                  label={action.layoutName}
                />
              ) : (
                <span className="text-muted-foreground">
                  {t("visitors.deletedLayout")}
                </span>
              ),
              number(action.uses),
              number(action.sessions),
            ],
          }))}
        />
      )}
      <Report
        title={t("visitors.screens")}
        headers={[
          t("visitors.screen"),
          t("visitors.averageDuration"),
          t("visitors.uses"),
          t("visitors.sessions"),
        ]}
        textColumns={1}
        rows={data.screens.map((screen) => ({
          key: screen.screenId,
          cells: [
            <Link
              key="screen"
              to={`/screens/${screen.screenId}`}
              className="font-medium text-primary hover:underline"
            >
              {screen.screenName}
            </Link>,
            formatDuration(screen.averageDurationMs),
            number(screen.actions),
            number(screen.sessions),
          ],
        }))}
      />
    </>
  );
}

function Report({
  title,
  headers,
  rows,
  textColumns = 2,
}: {
  title: string;
  headers: string[];
  rows: { key: string; cells: ReactNode[] }[];
  /** Columns before the numbers, which are aligned to the end. */
  textColumns?: number;
}) {
  const align = (column: number) =>
    column < textColumns ? "whitespace-normal" : "text-end tabular-nums";
  return (
    <ActivitySection title={title} flush>
      <ActivityTable aria-label={title}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {headers.map((header, column) => (
              <TableHead key={header} className={align(column)}>
                {header}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key}>
              {row.cells.map((cell, column) => (
                <TableCell key={headers[column]} className={align(column)}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </ActivityTable>
    </ActivitySection>
  );
}
