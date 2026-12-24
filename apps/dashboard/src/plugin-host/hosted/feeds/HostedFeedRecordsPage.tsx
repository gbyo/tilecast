import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { Pagination } from "@/components/Pagination";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useFormatLocale } from "@/i18n";
import { formatDateTime } from "@/lib/dateTime";
import { PluginPage } from "../../PluginPage";
import {
  feedRecordsKey,
  feedsClient,
  type PluginFeedField,
  type PluginFeedRecord,
  type PluginFeedRecords,
} from "./api";
import { FeedRecordDialog } from "./FeedRecordDialog";
import { FeedStateNotice } from "./FeedState";
import type { HostedFeedsProps } from "./HostedFeedsPage";
import {
  cellText,
  feedRecordsPageSize,
  hasOverride,
  tableColumns,
} from "./model";

/**
 * The records of one dataset as Players show them, with the overrides an
 * operator set. The plugin owns the upstream values; this page never
 * changes them.
 */
export function HostedFeedRecordsPage({
  pluginId,
  readOnly = false,
}: HostedFeedsProps) {
  const { datasetId = "" } = useParams();
  const { t } = useTranslation("plugins");
  const locale = useFormatLocale();
  const [open, setOpen] = useState<PluginFeedRecord | null>(null);
  const [offset, setOffset] = useState(0);
  const records = useQuery({
    queryKey: [...feedRecordsKey(pluginId, datasetId), offset],
    queryFn: () =>
      feedsClient(pluginId).records(datasetId, offset, feedRecordsPageSize),
    placeholderData: keepPreviousData,
  });
  const data = records.data;
  const fields = data?.fields ?? [];
  const current = open
    ? (data?.items.find((item) => item.id === open.id) ?? open)
    : null;
  return (
    <PluginPage
      pluginId={pluginId}
      title={data?.dataset.name ?? t("hosted.feeds.title")}
      description={t(
        readOnly
          ? "hosted.feeds.packageRecordsDescription"
          : "hosted.feeds.recordsDescription",
      )}
    >
      {records.isError && (
        <Alert variant="destructive">
          <AlertDescription>{t("hosted.feeds.loadError")}</AlertDescription>
        </Alert>
      )}
      {data && <FeedStateNotice state={data.dataset.state} />}
      {data && <FeedRecordsSummary data={data} />}
      {data && (
        <FeedRecordsTable
          records={data.items}
          fields={fields}
          onOpen={setOpen}
        />
      )}
      {data && data.total > feedRecordsPageSize && (
        <Pagination
          label={t("hosted.feeds.pagination")}
          previous={() => setOffset(Math.max(0, offset - feedRecordsPageSize))}
          previousDisabled={offset === 0 || records.isFetching}
          next={() => setOffset(offset + feedRecordsPageSize)}
          nextDisabled={
            offset + feedRecordsPageSize >= data.total || records.isFetching
          }
          status={t("hosted.feeds.pageStatus", {
            from: (offset + 1).toLocaleString(locale),
            to: Math.min(offset + data.items.length, data.total).toLocaleString(
              locale,
            ),
            total: data.total.toLocaleString(locale),
          })}
        />
      )}
      {current && (
        <FeedRecordDialog
          pluginId={pluginId}
          datasetId={datasetId}
          fields={fields}
          record={current}
          onClose={() => setOpen(null)}
        />
      )}
    </PluginPage>
  );
}

function FeedRecordsSummary({ data }: { data: PluginFeedRecords }) {
  const { t } = useTranslation("plugins");
  const locale = useFormatLocale();
  return (
    <p className="text-sm text-muted-foreground">
      {[
        t("hosted.feeds.revision", { revision: data.dataset.revision }),
        data.dataset.publishedAt
          ? t("hosted.feeds.publishedAt", {
              date: formatDateTime(data.dataset.publishedAt, locale),
            })
          : t("hosted.feeds.neverPublished"),
        ...(data.dataset.validUntil
          ? [
              t("hosted.feeds.expiresAt", {
                date: formatDateTime(data.dataset.validUntil, locale),
              }),
            ]
          : []),
        t("hosted.feeds.records", { count: data.total }),
      ].join(" · ")}
    </p>
  );
}

function FeedRecordsTable({
  records,
  fields,
  onOpen,
}: {
  records: PluginFeedRecord[];
  fields: PluginFeedField[];
  onOpen: (record: PluginFeedRecord) => void;
}) {
  const { t } = useTranslation("plugins");
  if (records.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("hosted.feeds.noRecords")}
      </p>
    );
  }
  // Columns that only repeat the record ID, or are empty everywhere, stay in
  // the record dialog so that the table fits.
  const columns = tableColumns(records, fields);
  const valueText = (record: PluginFeedRecord, field: PluginFeedField) => {
    const value = cellText(record, field);
    if (field.control !== "boolean" || value === "") return value;
    return value === "true"
      ? t("hosted.feeds.booleanTrue")
      : t("hosted.feeds.booleanFalse");
  };
  return (
    <div>
      <Table>
        <TableHeader>
          <TableRow>
            {columns.length === 0 && (
              <TableHead>{t("hosted.feeds.recordId")}</TableHead>
            )}
            {columns.map((field) => (
              <TableHead key={field.key}>{field.label}</TableHead>
            ))}
            <TableHead className="sticky right-0 bg-background">
              <span className="sr-only">{t("hosted.feeds.actions")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {records.map((record) => (
            <TableRow key={record.id}>
              {columns.length === 0 && (
                <TableCell className="font-mono text-xs">{record.id}</TableCell>
              )}
              {columns.map((field) => (
                <TableCell key={field.key} className="tabular-nums">
                  <span className="flex items-center gap-1">
                    {valueText(record, field)}
                    {hasOverride(record, field.key) && (
                      <Badge variant="outline">
                        {t("hosted.feeds.overridden")}
                      </Badge>
                    )}
                  </span>
                </TableCell>
              ))}
              <TableCell className="sticky right-0 bg-background text-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={t("hosted.feeds.openRecord", { id: record.id })}
                  onClick={() => onOpen(record)}
                >
                  {t("hosted.feeds.view")}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
