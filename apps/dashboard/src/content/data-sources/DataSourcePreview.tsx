import { RotateCw } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "cn";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../components/ui/empty";
import { Skeleton } from "../../components/ui/skeleton";
import { Spinner } from "../../components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import type { LivePreview } from "./useLivePreview";

/** The records a Data Source produces with the settings as they are now. */
export function DataSourcePreview<Result>({
  preview,
  controls,
  children,
}: {
  preview: LivePreview<Result>;
  /** What the preview is of, such as its date. */
  controls?: ReactNode;
  children: (result: Result) => ReactNode;
}) {
  const { t } = useTranslation("content");
  const { result, ready, loading, error } = preview;
  return (
    <div className="grid min-w-0 gap-3" aria-busy={loading || undefined}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="me-auto text-base font-medium">
          {t("dataSources.preview.title")}
        </h2>
        {controls}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("dataSources.preview.refresh")}
          disabled={!ready || loading}
          onClick={preview.refresh}
        >
          {loading ? (
            <Spinner aria-hidden="true" />
          ) : (
            <RotateCw size={15} aria-hidden="true" />
          )}
        </Button>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
        </Alert>
      )}
      {result !== undefined ? (
        // Rows from before a failed read are kept, but not as current.
        <div className={cn("grid min-w-0 gap-3", error && "opacity-60")}>
          {children(result)}
        </div>
      ) : loading ? (
        <Skeleton className="h-40 rounded-lg" />
      ) : (
        !error && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>{t("dataSources.preview.emptyTitle")}</EmptyTitle>
              <EmptyDescription>
                {t("dataSources.preview.emptyDescription")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      )}
    </div>
  );
}

const PREVIEW_ROWS = 25;

export type PreviewColumn<Row> = {
  key: string;
  label: string;
  value: (row: Row) => string | undefined;
};

/** Previewed records as a table. A column no record fills is left out. */
export function PreviewTable<Row extends { id: string }>({
  label,
  columns,
  rows,
  empty,
}: {
  label: string;
  columns: PreviewColumn<Row>[];
  rows: Row[];
  /** Shown when nothing matches the settings. */
  empty?: string;
}) {
  const { t } = useTranslation("content");
  const used = columns.filter((column) =>
    rows.some((row) => column.value(row)),
  );
  if (rows.length === 0 || used.length === 0)
    return (
      <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
        {empty ?? t("dataSources.preview.noRows")}
      </p>
    );
  return (
    <Fragment>
      <div className="min-w-0 overflow-hidden rounded-lg border">
        <Table aria-label={label}>
          <TableHeader>
            <TableRow>
              {used.map((column) => (
                <TableHead key={column.key}>{column.label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.slice(0, PREVIEW_ROWS).map((row) => (
              <TableRow key={row.id}>
                {used.map((column) => (
                  <TableCell
                    key={column.key}
                    className="max-w-80 truncate"
                    title={column.value(row)}
                  >
                    {column.value(row)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-sm text-muted-foreground">
        {rows.length > PREVIEW_ROWS
          ? t("dataSources.preview.showing", {
              shown: PREVIEW_ROWS,
              total: rows.length,
            })
          : t("dataSources.diagnostics.items", { count: rows.length })}
      </p>
    </Fragment>
  );
}

/** What happened when the Server last read a saved Data Source. */
export function RefreshDiagnostics({
  diagnostics,
  available,
}: {
  diagnostics: {
    parseStatus: string;
    httpResultCategory?: string;
    usingCachedData?: boolean;
    lastAttemptedRefresh?: string;
    lastSuccessfulRefresh?: string;
  };
  /** How many records are available, already counted and worded. */
  available: string;
}) {
  const { t } = useTranslation("content");
  const locale = useFormatLocale();
  const when = (value: string | undefined) =>
    value
      ? new Date(value).toLocaleString(locale)
      : t("dataSources.diagnostics.notYet");
  return (
    <section className="grid gap-1 border-t border-border pt-4 text-sm text-muted-foreground">
      <h2 className="font-medium text-foreground">
        {t("dataSources.diagnostics.title")}
      </h2>
      <span>
        {diagnostics.parseStatus} ·{" "}
        {diagnostics.httpResultCategory ??
          t("dataSources.diagnostics.notAttempted")}{" "}
        · {available}
        {diagnostics.usingCachedData
          ? t("dataSources.diagnostics.cachedSuffix")
          : ""}
      </span>
      <span>
        {t("dataSources.diagnostics.lastSuccess", {
          value: when(diagnostics.lastSuccessfulRefresh),
        })}
      </span>
      <span>
        {t("dataSources.diagnostics.lastAttempt", {
          value: when(diagnostics.lastAttemptedRefresh),
        })}
      </span>
    </section>
  );
}
