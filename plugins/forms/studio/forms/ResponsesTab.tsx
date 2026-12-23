import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import {
  Pagination,
  apiErrorMessage,
  useConfirm,
  useDesktopLayout,
  useFormatLocale,
  useNavigationWarning,
  usePluginTranslation,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Badge } from "@tilecast/studio/ui/badge";
import { Button } from "@tilecast/studio/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@tilecast/studio/ui/drawer";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@tilecast/studio/ui/empty";
import { Field, FieldLabel } from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tilecast/studio/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@tilecast/studio/ui/sheet";
import { Spinner } from "@tilecast/studio/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tilecast/studio/ui/table";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type {
  FormDataSource,
  FormRecordListParams,
  FormRecordPage,
} from "../types";
import { formToneBadgeProps } from "./formBadge";
import type { FormsT } from "./formSchema";
import { stateLabel, stateTone } from "./formStatus";
import { RecordReview } from "./RecordReview";

const PAGE_SIZE = 25;

export function ResponsesTab({
  form,
  csrf,
  selectedRecordId,
  onSelectRecord,
}: {
  form: FormDataSource;
  csrf: string;
  selectedRecordId: string | null;
  onSelectRecord: (recordId: string | null) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const { t: commonT } = useTranslation("common");
  const locale = useFormatLocale();
  const desktop = useDesktopLayout();
  const [detailsOpen, setDetailsOpen] = useState(Boolean(selectedRecordId));
  const [reviewDirty, setReviewDirty] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirm();
  // Closing the sheet replaces the record deep link away, so the confirmed
  // close consumes a pass instead of tripping the navigation guard.
  const departing = useRef(false);
  const navigationDialog = useNavigationWarning({
    dirty: reviewDirty,
    title: t("review.leaveTitle"),
    body: t("review.leaveBody"),
    shouldBlock: () => {
      if (departing.current) {
        departing.current = false;
        return false;
      }
      return true;
    },
  });
  useEffect(() => {
    setReviewDirty(false);
  }, [selectedRecordId]);
  const requestCloseDetails = () => {
    if (!reviewDirty) {
      setDetailsOpen(false);
      return;
    }
    void confirm({
      title: t("review.leaveTitle"),
      body: t("review.leaveBody"),
      action: commonT("actions.discardChanges"),
    }).then((ok) => {
      if (!ok) return;
      departing.current = true;
      setDetailsOpen(false);
    });
  };
  const [stateFilter, setStateFilter] = useState<string>("needs_review");
  const [search, setSearch] = useState("");
  const [sort, setSort] =
    useState<NonNullable<FormRecordListParams["sort"]>>("updated");
  const [page, setPage] = useState(1);
  const [searchParams] = useSearchParams();

  // States that carry an outstanding review/approve decision, derived from the workflow.
  const needsReviewStates = useMemo(
    () =>
      Array.from(
        new Set(
          form.workflow.transitions
            .filter(
              (t) =>
                t.requiredCapability === "review" ||
                t.requiredCapability === "approve",
            )
            .map((t) => t.from),
        ),
      ),
    [form.workflow],
  );

  const states =
    stateFilter === "all"
      ? undefined
      : stateFilter === "needs_review"
        ? needsReviewStates
        : [stateFilter];

  // An omitted states filter lists every record, so a Needs review view with
  // no review states must not send one. It is answered as an empty page.
  const noReviewStates =
    stateFilter === "needs_review" && needsReviewStates.length === 0;
  const records = useQuery({
    queryKey: ["form-records", form.id, { stateFilter, search, sort, page }],
    queryFn: (): Promise<FormRecordPage> =>
      noReviewStates
        ? Promise.resolve({ items: [], total: 0, page, pageSize: PAGE_SIZE })
        : formsApi.listFormRecords(form.id, {
            states,
            search: search.trim() || undefined,
            sort,
            page,
            pageSize: PAGE_SIZE,
          }),
  });

  const total = records.data?.total ?? 0;
  const items = records.data?.items ?? [];
  // A failed load with no usable data owns the content area: the alert is
  // the state, not a companion to an empty list. Stale data still renders
  // alongside the alert.
  const loadFailed = records.isError && !records.data;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Record rows are real links to the same responses URL the row click used,
  // so a submission can be opened in a new tab like any other destination.
  const recordHref = (recordId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", "responses");
    next.set("record", recordId);
    return `?${next.toString()}`;
  };

  const stateOptions: { value: string; label: string }[] = [
    { value: "needs_review", label: t("detail.filters.needsReview") },
    { value: "all", label: t("detail.filters.allStates") },
    ...form.workflow.states.map((state) => ({
      value: state.key,
      label: state.label,
    })),
  ];
  const sortOptions = [
    { value: "updated", label: t("detail.sort.updated") },
    { value: "newest", label: t("detail.sort.newest") },
    { value: "oldest", label: t("detail.sort.oldest") },
    { value: "priority", label: t("detail.sort.priority") },
  ];

  useEffect(() => {
    if (selectedRecordId) setDetailsOpen(true);
  }, [selectedRecordId]);

  return (
    <div className="grid content-start gap-4">
      <div className="flex flex-wrap items-end gap-4">
        <Field className="min-w-44">
          <FieldLabel htmlFor="responses-state">
            {t("detail.filters.state")}
          </FieldLabel>
          <Select
            value={stateFilter}
            onValueChange={(value) => {
              setStateFilter(value ?? "needs_review");
              setPage(1);
            }}
          >
            <SelectTrigger id="responses-state">
              <SelectValue>
                {stateOptions.find((o) => o.value === stateFilter)?.label}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {stateOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field className="min-w-44">
          <FieldLabel htmlFor="responses-search">
            {t("detail.filters.search")}
          </FieldLabel>
          <Input
            id="responses-search"
            value={search}
            placeholder={t("detail.filters.searchPlaceholder")}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </Field>
        <Field className="min-w-44">
          <FieldLabel htmlFor="responses-sort">
            {t("detail.filters.sort")}
          </FieldLabel>
          <Select
            value={sort}
            onValueChange={(value) => setSort(value ?? "updated")}
          >
            <SelectTrigger id="responses-sort">
              <SelectValue>
                {sortOptions.find((o) => o.value === sort)?.label}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {sortOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      {records.isError && (
        <Alert variant="destructive">
          <AlertTitle>{t("detail.loadResponsesError")}</AlertTitle>
          <AlertDescription>
            {records.error instanceof Error
              ? apiErrorMessage(records.error)
              : t("detail.retry")}
          </AlertDescription>
        </Alert>
      )}

      {records.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" /> {t("detail.loadingResponses")}
        </p>
      ) : loadFailed ? null : items.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t("detail.noResponses")}</EmptyTitle>
            <EmptyDescription>
              {stateFilter === "needs_review"
                ? t("detail.emptyNeedsReview")
                : t("detail.emptyFiltered")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <div className="grid gap-2 lg:hidden">
            {items.map((record) => (
              <article
                key={record.id}
                className="grid gap-3 rounded-xl border border-border p-3"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <Link
                      to={recordHref(record.id)}
                      className="block truncate font-medium text-primary hover:underline"
                    >
                      {record.displayTitle || t("detail.untitled")}
                    </Link>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {record.submitterName || t("detail.unknown")}
                    </p>
                  </div>
                  <Badge
                    {...formToneBadgeProps(
                      stateTone(form.workflow, record.state),
                    )}
                  >
                    {stateLabel(form.workflow, record.state)}
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>
                    {t("detail.table.priority")}: {record.priority}
                  </span>
                  <span>
                    {new Date(record.updatedAt).toLocaleString(locale)}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {displayWindow(record.displayAt, record.expiresAt, t, locale)}
                </p>
                <Link
                  to={recordHref(record.id)}
                  aria-label={t("detail.reviewLink", {
                    title: record.displayTitle || t("detail.untitledLink"),
                  })}
                  className="w-fit font-medium text-primary hover:underline"
                >
                  {t("detail.table.reviewAction")}
                </Link>
              </article>
            ))}
          </div>
          <div className="hidden overflow-x-auto rounded-xl border border-border lg:block">
            <Table className="min-w-[48rem]">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">
                    {t("detail.table.submission")}
                  </TableHead>
                  <TableHead scope="col">
                    {t("detail.table.submitter")}
                  </TableHead>
                  <TableHead scope="col">{t("detail.table.state")}</TableHead>
                  <TableHead scope="col">
                    {t("detail.table.priority")}
                  </TableHead>
                  <TableHead scope="col">{t("detail.table.updated")}</TableHead>
                  <TableHead scope="col">{t("detail.table.window")}</TableHead>
                  <TableHead scope="col">
                    <span className="sr-only">
                      {t("detail.table.reviewAction")}
                    </span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((record) => (
                  <TableRow key={record.id} className="hover:bg-muted">
                    <TableCell>
                      <Link
                        to={recordHref(record.id)}
                        className="font-medium text-primary hover:underline"
                      >
                        {record.displayTitle || t("detail.untitled")}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {record.submitterName || t("detail.unknown")}
                    </TableCell>
                    <TableCell>
                      <Badge
                        {...formToneBadgeProps(
                          stateTone(form.workflow, record.state),
                        )}
                      >
                        {stateLabel(form.workflow, record.state)}
                      </Badge>
                    </TableCell>
                    <TableCell>{record.priority}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {new Date(record.updatedAt).toLocaleString(locale)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {displayWindow(
                        record.displayAt,
                        record.expiresAt,
                        t,
                        locale,
                      )}
                    </TableCell>
                    <TableCell>
                      <Link
                        to={recordHref(record.id)}
                        aria-label={t("detail.reviewLink", {
                          title:
                            record.displayTitle || t("detail.untitledLink"),
                        })}
                        className="font-medium text-primary hover:underline"
                      >
                        {t("detail.table.reviewAction")}
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination
            label={t("detail.pagesLabel")}
            status={t("detail.pagination", { page, totalPages, total })}
            previous={() => setPage((current) => Math.max(1, current - 1))}
            next={() => setPage((current) => Math.min(totalPages, current + 1))}
            previousDisabled={page <= 1}
            nextDisabled={page >= totalPages}
          />
        </>
      )}
      {confirmDialog}
      {navigationDialog}
      {selectedRecordId &&
        (desktop ? (
          <Sheet
            open={detailsOpen}
            onOpenChange={(open) => {
              if (!open) requestCloseDetails();
            }}
            onOpenChangeComplete={(open) => {
              if (!open) onSelectRecord(null);
            }}
          >
            <SheetContent
              side="right"
              className="overflow-y-auto sm:max-w-xl"
              aria-label={t("detail.sheetLabel")}
            >
              <SheetHeader>
                <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {t("detail.sheetEyebrow")}
                </p>
                <SheetTitle>{t("detail.sheetTitle")}</SheetTitle>
                <SheetDescription>{t("detail.sheetBody")}</SheetDescription>
              </SheetHeader>
              <div className="grid content-start gap-4 px-4 pb-4">
                <Button variant="ghost" size="sm" onClick={requestCloseDetails}>
                  {t("detail.backToResponses")}
                </Button>
                <RecordReview
                  form={form}
                  recordId={selectedRecordId}
                  csrf={csrf}
                  onAfterTransition={() => void records.refetch()}
                  onDirtyChange={setReviewDirty}
                />
              </div>
            </SheetContent>
          </Sheet>
        ) : (
          <Drawer
            open={detailsOpen}
            onOpenChange={(open) => {
              if (!open) requestCloseDetails();
            }}
            onOpenChangeComplete={(open) => {
              if (!open) onSelectRecord(null);
            }}
            showSwipeHandle
          >
            <DrawerContent
              aria-label={t("detail.sheetLabel")}
              className="max-h-[calc(100dvh-2rem)]"
            >
              <DrawerHeader>
                <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {t("detail.sheetEyebrow")}
                </p>
                <DrawerTitle>{t("detail.sheetTitle")}</DrawerTitle>
                <DrawerDescription>{t("detail.sheetBody")}</DrawerDescription>
              </DrawerHeader>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
                <div className="grid content-start gap-4">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={requestCloseDetails}
                  >
                    {t("detail.backToResponses")}
                  </Button>
                  <RecordReview
                    form={form}
                    recordId={selectedRecordId}
                    csrf={csrf}
                    onAfterTransition={() => void records.refetch()}
                    onDirtyChange={setReviewDirty}
                  />
                </div>
              </div>
            </DrawerContent>
          </Drawer>
        ))}
    </div>
  );
}

function displayWindow(
  displayAt: string | null | undefined,
  expiresAt: string | null | undefined,
  t: FormsT,
  locale: string,
): string {
  const start = displayAt
    ? new Date(displayAt).toLocaleDateString(locale)
    : null;
  const end = expiresAt ? new Date(expiresAt).toLocaleDateString(locale) : null;
  if (!start && !end) return t("detail.displayWindowEmpty");
  return t("detail.displayWindowRange", {
    start: start ?? t("detail.displayWindowNow"),
    end: end ?? "∞",
  });
}
