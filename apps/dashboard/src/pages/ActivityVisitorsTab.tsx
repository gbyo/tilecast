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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui/table";
import { activityQueries } from "../data/activity";
import { useFormatLocale } from "../i18n";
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
      <section
        className="grid gap-3 rounded-xl border border-border p-4"
        aria-label={t("visitors.title")}
      >
        <header className="grid gap-1">
          <h3 className="text-base font-semibold">{t("visitors.title")}</h3>
          <p className="text-sm text-muted-foreground">
            {t("visitors.description")}
          </p>
        </header>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <MetricTile
            icon={Hand}
            label={t("visitors.sessions")}
            value={number(data.sessions)}
          />
          <MetricTile
            icon={Clock3}
            label={t("visitors.averageDuration")}
            value={formatDuration(data.averageDurationMs)}
          />
          <MetricTile
            icon={Files}
            label={t("visitors.averagePages")}
            value={number(data.averagePages)}
          />
          <MetricTile
            icon={Pointer}
            label={t("visitors.actions")}
            value={number(data.actions)}
          />
        </div>
      </section>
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
    column < textColumns ? "px-3 py-2" : "px-3 py-2 text-right tabular-nums";
  return (
    <section className="grid gap-3 rounded-xl border border-border p-4">
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="overflow-x-auto rounded-xl border border-border">
        <Table aria-label={title}>
          <TableHeader>
            <TableRow>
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
        </Table>
      </div>
    </section>
  );
}
