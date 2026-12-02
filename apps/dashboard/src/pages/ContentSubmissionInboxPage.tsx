import { useMemo, useState } from "react";
import {
  createColumnHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Link } from "react-router";
import { Check, Clock3, Copy, Inbox, Send, Undo2, X } from "lucide-react";
import { toast } from "../components/ui/toast";
import { api, ApiError } from "../api/client";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import type {
  ContentSubmission,
  SubmissionFilter,
  SubmissionStatus,
} from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { PageHeader } from "../components/PageHeader";
import { DateTimeInput } from "../components/date-picker";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button, buttonVariants } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/studio/StudioCollapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Field, FieldDescription, FieldLabel } from "../components/ui/field";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui/table";
import { Textarea } from "../components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group";
import { hasCapability } from "../auth/capabilities";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import { copyText } from "../lib/clipboard";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "../components/ui/drawer";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";

const filterDefs = [
  { value: "in_review", labelKey: "submissions.filters.needsReview" },
  {
    value: "changes_requested",
    labelKey: "submissions.filters.changesRequested",
  },
  { value: "approved", labelKey: "submissions.filters.approved" },
  { value: "scheduled", labelKey: "submissions.filters.scheduled" },
  {
    value: "publication_failed",
    labelKey: "submissions.filters.publicationFailed",
  },
  { value: "published", labelKey: "submissions.filters.published" },
  { value: "", labelKey: "submissions.filters.allHistory" },
] as const;

const statusKeys = {
  in_review: "submissions.status.inReview",
  changes_requested: "submissions.status.changesRequested",
  approved: "submissions.status.approved",
  scheduled: "submissions.status.scheduled",
  published: "submissions.status.published",
  superseded: "submissions.status.superseded",
  cancelled: "submissions.status.cancelled",
  publication_failed: "submissions.status.publicationFailed",
} as const satisfies Record<SubmissionStatus, string>;

const features = tableFeatures({});
const columnHelper = createColumnHelper<typeof features, ContentSubmission>();

function submissionErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? apiErrorMessage(error) : fallback;
}

export function ContentSubmissionInboxPage() {
  const { t } = useTranslation(["review", "common"]);
  const phone = usePhoneLayout();
  const ReviewRoot = phone ? Drawer : Sheet;
  const ReviewContent = phone ? DrawerContent : SheetContent;
  const ReviewHeader = phone ? DrawerHeader : SheetHeader;
  const ReviewTitle = phone ? DrawerTitle : SheetTitle;
  const ReviewDescription = phone ? DrawerDescription : SheetDescription;
  const formatLocale = useFormatLocale();
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const canReview = hasCapability(auth.status, "content.review");
  const canPublish =
    canReview &&
    (hasCapability(auth.status, "playlist.publish") ||
      hasCapability(auth.status, "layout.publish"));
  const canPublishCampaign =
    canReview && hasCapability(auth.status, "campaign.publish");
  const client = useQueryClient();
  const [filter, setFilter] = useState<SubmissionFilter>("in_review");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [schedule, setSchedule] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ContentSubmission | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const query = useQuery({
    queryKey: ["content-submissions", filter],
    queryFn: () => api.contentSubmissions(filter),
  });
  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ["content-submissions"] });
    void client.invalidateQueries({ queryKey: ["content-reviews"] });
  };
  const approve = useMutation({
    mutationFn: (item: ContentSubmission) =>
      api.approveContentSubmission(item.id, notes[item.id] ?? "", csrf),
    onSuccess: (_data, item) => {
      invalidate();
      setNotes((current) => ({ ...current, [item.id]: "" }));
      if (selectedId === item.id) setDetailsOpen(false);
      toast.add({ title: t("submissions.toast.approved"), type: "success" });
    },
    onError: (err) =>
      toast.add({
        title: submissionErrorMessage(
          err,
          t("submissions.toast.approveFailed"),
        ),
        type: "error",
      }),
  });
  const requestChanges = useMutation({
    mutationFn: (item: ContentSubmission) =>
      api.requestContentChanges(item.id, rejectNote, csrf),
    onSuccess: (_data, item) => {
      invalidate();
      setNotes((current) => ({ ...current, [item.id]: "" }));
      setRejectId(null);
      setRejectNote("");
      if (selectedId === item.id) setDetailsOpen(false);
      toast.add({
        title: t("submissions.toast.changesRequested"),
        type: "success",
      });
    },
    onError: (err) =>
      toast.add({
        title: submissionErrorMessage(
          err,
          t("submissions.toast.requestChangesFailed"),
        ),
        type: "error",
      }),
  });
  const publish = useMutation({
    mutationFn: (item: ContentSubmission) =>
      api.publishContentSubmission(item.id, csrf),
    onSuccess: (_data, item) => {
      invalidate();
      if (selectedId === item.id) setDetailsOpen(false);
      toast.add({ title: t("submissions.toast.published"), type: "success" });
    },
    onError: (err) =>
      toast.add({
        title: submissionErrorMessage(
          err,
          t("submissions.toast.publishFailed"),
        ),
        type: "error",
      }),
  });
  const schedulePublication = useMutation({
    mutationFn: (item: ContentSubmission) =>
      api.scheduleContentSubmission(
        item.id,
        new Date(schedule[item.id] ?? "").toISOString(),
        csrf,
      ),
    onSuccess: (_data, item) => {
      invalidate();
      setSchedule((current) => ({ ...current, [item.id]: "" }));
      if (selectedId === item.id) setDetailsOpen(false);
      toast.add({ title: t("submissions.toast.scheduled"), type: "success" });
    },
    onError: (err) =>
      toast.add({
        title: submissionErrorMessage(
          err,
          t("submissions.toast.scheduleFailed"),
        ),
        type: "error",
      }),
  });
  const cancelSchedule = useMutation({
    mutationFn: (item: ContentSubmission) =>
      api.cancelContentSchedule(item.id, csrf),
    onSuccess: () => {
      invalidate();
      toast.add({
        title: t("submissions.toast.scheduleCancelled"),
        type: "success",
      });
    },
    onError: (err) =>
      toast.add({
        title: submissionErrorMessage(
          err,
          t("submissions.toast.cancelScheduleFailed"),
        ),
        type: "error",
      }),
  });
  const error =
    approve.error ||
    requestChanges.error ||
    publish.error ||
    schedulePublication.error ||
    cancelSchedule.error;
  const items = query.data?.items ?? [];
  const rejectItem = items.find((item) => item.id === rejectId) ?? null;
  const busy =
    approve.isPending ||
    requestChanges.isPending ||
    publish.isPending ||
    schedulePublication.isPending ||
    cancelSchedule.isPending;

  const columns = useMemo(
    () =>
      columnHelper.columns([
        columnHelper.display({
          id: "submission",
          header: t("submissions.table.submission"),
          cell: ({ row }) => {
            const item = row.original;
            return (
              <div className="grid min-w-0 gap-0.5">
                <Link
                  to={contentHref(item)}
                  className="truncate font-medium text-primary hover:underline"
                >
                  {item.contentName || item.contentType} ·{" "}
                  {item.contentId.slice(0, 8)}
                </Link>
                <span className="text-xs text-muted-foreground">
                  {submissionMeta(
                    t,
                    item,
                    new Date(item.submittedAt).toLocaleString(formatLocale),
                  )}
                </span>
              </div>
            );
          },
        }),
        columnHelper.display({
          id: "status",
          header: t("submissions.table.status"),
          cell: ({ row }) => <SubmissionBadge status={row.original.status} />,
        }),
        columnHelper.display({
          id: "impact",
          header: t("submissions.table.impact"),
          cell: ({ row }) => {
            const item = row.original;
            return (
              <span className="text-muted-foreground">
                {t("submissions.itemImpact", {
                  published:
                    item.currentPublishedRevision ??
                    t("submissions.detail.noRevision"),
                  screens: item.affectedScreenCount,
                  locations: item.affectedLocationCount,
                })}
              </span>
            );
          },
        }),
        columnHelper.display({
          id: "review",
          header: "",
          cell: ({ row }) => (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSelectedId(row.original.id);
                setSelected(row.original);
                setDetailsOpen(true);
              }}
            >
              {t("submissions.table.reviewAction")}
            </Button>
          ),
        }),
      ]),
    [formatLocale, t],
  );
  const table = useTable({
    features,
    columns,
    data: items,
    getRowId: (row) => row.id,
  });

  return (
    <section className="grid gap-4">
      <PageHeader
        title={t("submissions.title")}
        description={t("submissions.description")}
        actions={
          <Link
            className={buttonVariants({ variant: "secondary" })}
            to="/content-review"
          >
            {t("submissions.openLegacyQueue")}
          </Link>
        }
      />
      {query.data && (
        <Alert role="status">
          <AlertDescription>
            <Trans
              i18nKey="submissions.policyNotice"
              ns="review"
              values={{
                policy: query.data.policy,
                selfApproval: t(
                  query.data.allowSelfApproval
                    ? "submissions.policy.selfApprovalAllowed"
                    : "submissions.policy.selfApprovalDisabled",
                ),
                behavior: t(
                  query.data.autoPublishOnApproval
                    ? "submissions.policy.behaviorAuto"
                    : "submissions.policy.behaviorManual",
                ),
              }}
              components={{ strong: <strong /> }}
            />
          </AlertDescription>
        </Alert>
      )}
      {phone ? (
        <Select
          value={filter || "all"}
          items={filterDefs.map((def) => ({
            value: def.value || "all",
            label: t(def.labelKey),
          }))}
          onValueChange={(next) => {
            if (next)
              setFilter(next === "all" ? "" : (next as SubmissionFilter));
          }}
        >
          <SelectTrigger
            className="w-full"
            aria-label={t("submissions.filterLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {filterDefs.map((def) => (
              <SelectItem key={def.value || "all"} value={def.value || "all"}>
                {t(def.labelKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <ToggleGroup
          className="flex-wrap"
          value={[filter || "all"]}
          onValueChange={(values) => {
            // Pressing the active item would clear the group; keep one filter selected.
            const next = values[0];
            if (!next) return;
            setFilter(next === "all" ? "" : (next as SubmissionFilter));
          }}
          variant="outline"
          size="sm"
          spacing={1}
          aria-label={t("submissions.filterLabel")}
        >
          {filterDefs.map((def) => (
            <ToggleGroupItem
              key={def.value || "all"}
              value={def.value || "all"}
            >
              {t(def.labelKey)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      {query.isLoading ? (
        <p className="text-sm text-muted-foreground">
          {t("submissions.loading")}
        </p>
      ) : query.error ? (
        <Alert variant="destructive">
          <AlertTitle>{t("submissions.loadErrorTitle")}</AlertTitle>
          <AlertDescription>
            {submissionErrorMessage(
              query.error,
              t("submissions.loadErrorDescription"),
            )}
          </AlertDescription>
        </Alert>
      ) : !items.length ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Inbox size={24} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("submissions.emptyTitle")}</EmptyTitle>
            <EmptyDescription>
              {t("submissions.emptyDescription")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="contents">
          <div className="grid gap-2 lg:hidden">
            {items.map((item) => (
              <article
                key={item.id}
                className="grid gap-3 rounded-xl border border-border p-3"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <Link
                      to={contentHref(item)}
                      className="block truncate font-medium text-primary hover:underline"
                    >
                      {item.contentName || item.contentType} ·{" "}
                      {item.contentId.slice(0, 8)}
                    </Link>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {submissionMeta(
                        t,
                        item,
                        new Date(item.submittedAt).toLocaleString(formatLocale),
                      )}
                    </p>
                  </div>
                  <SubmissionBadge status={item.status} />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("submissions.itemImpact", {
                    published:
                      item.currentPublishedRevision ??
                      t("submissions.detail.noRevision"),
                    screens: item.affectedScreenCount,
                    locations: item.affectedLocationCount,
                  })}
                </p>
                <div className="flex justify-end">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSelectedId(item.id);
                      setSelected(item);
                      setDetailsOpen(true);
                    }}
                  >
                    {t("submissions.table.reviewAction")}
                  </Button>
                </div>
              </article>
            ))}
          </div>
          <div className="hidden overflow-x-auto rounded-xl border border-border lg:block">
            <Table className="min-w-[48rem]">
              <TableHeader>
                {table.getHeaderGroups().map((group) => (
                  <TableRow key={group.id} className="hover:bg-transparent">
                    {group.headers.map((header) => (
                      <TableHead
                        key={header.id}
                        className="bg-muted/40 text-xs text-muted-foreground"
                      >
                        {header.isPlaceholder ? null : (
                          <table.FlexRender header={header} />
                        )}
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => (
                  <TableRow key={row.id}>
                    {row.getAllCells().map((cell) => (
                      <TableCell key={cell.id} className="px-2.5 py-2">
                        <table.FlexRender cell={cell} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
        </Alert>
      )}
      <ReviewRoot
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        onOpenChangeComplete={(open) => {
          if (!open) {
            setSelectedId(null);
            setSelected(null);
          }
        }}
      >
        {selected && (
          <ReviewContent
            className={
              phone
                ? "h-[calc(100dvh-1rem)] max-h-[calc(100dvh-1rem)] w-full"
                : "w-full gap-0 overflow-hidden sm:max-w-lg"
            }
          >
            <ReviewHeader
              className={
                phone
                  ? "relative shrink-0 pe-16 text-start"
                  : "shrink-0 border-b"
              }
            >
              <ReviewTitle>
                {selected.contentName || selected.contentType} ·{" "}
                {selected.contentId.slice(0, 8)}
              </ReviewTitle>
              <ReviewDescription>
                {submissionMeta(
                  t,
                  selected,
                  new Date(selected.submittedAt).toLocaleString(formatLocale),
                )}
              </ReviewDescription>
              {phone && (
                <DrawerClose
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="absolute end-4 top-4"
                      aria-label={t("common:actions.close")}
                    />
                  }
                >
                  <X aria-hidden="true" />
                </DrawerClose>
              )}
            </ReviewHeader>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
              <dl className="grid gap-2 text-sm">
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-muted-foreground">
                    {t("submissions.detail.status")}
                  </dt>
                  <dd>
                    <SubmissionBadge status={selected.status} />
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-muted-foreground">
                    {t("submissions.detail.publishedRevision")}
                  </dt>
                  <dd>
                    {selected.currentPublishedRevision ??
                      t("submissions.detail.noRevision")}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-muted-foreground">
                    {t("submissions.detail.impact")}
                  </dt>
                  <dd>
                    {t("submissions.detail.coverage", {
                      screens: selected.affectedScreenCount,
                      locations: selected.affectedLocationCount,
                    })}
                  </dd>
                </div>
                {selected.newerWorkingDraft && (
                  <p className="text-sm text-muted-foreground">
                    {t("submissions.detail.newerDraft")}
                  </p>
                )}
                {selected.reviewNote && (
                  <p className="text-sm text-muted-foreground">
                    {t("submissions.detail.reviewNote", {
                      note: selected.reviewNote,
                    })}
                  </p>
                )}
              </dl>
              <Collapsible className="grid gap-2">
                <CollapsibleTrigger className="w-fit cursor-pointer text-sm font-medium underline-offset-4 hover:underline">
                  {t("submissions.detail.viewSnapshot")}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      {t("submissions.detail.snapshotHash")}
                    </span>
                    <code className="min-w-0 flex-1 break-all text-xs">
                      {selected.snapshotSha256}
                    </code>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("common:actions.copy")}
                      onClick={() =>
                        void copyText(selected.snapshotSha256, {
                          success: t("common:clipboard.copied", {
                            label: t("submissions.detail.snapshotHash"),
                          }),
                          failure: t("common:clipboard.copyFailed", {
                            label: t("submissions.detail.snapshotHash"),
                          }),
                        })
                      }
                    >
                      <Copy aria-hidden="true" />
                    </Button>
                  </div>
                  <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
                    {JSON.stringify(selected.snapshot, null, 2)}
                  </pre>
                </CollapsibleContent>
              </Collapsible>
              {canReview && selected.status === "in_review" && (
                <div className="grid gap-2">
                  <Field>
                    <FieldLabel htmlFor="submission-review-note">
                      {t("submissions.reviewForm.noteLabel")}
                    </FieldLabel>
                    <Textarea
                      id="submission-review-note"
                      rows={2}
                      value={notes[selected.id] ?? ""}
                      placeholder={t("submissions.reviewForm.notePlaceholder")}
                      onChange={(event) =>
                        setNotes({
                          ...notes,
                          [selected.id]: event.target.value,
                        })
                      }
                    />
                  </Field>
                </div>
              )}
              <p className="text-sm">
                <Link
                  to={contentHref(selected)}
                  className="font-medium text-primary hover:underline"
                >
                  {t("submissions.detail.openContent")}
                </Link>
              </p>
            </div>
            <div className="shrink-0 space-y-2 overflow-y-auto border-t bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))] max-h-[45dvh] empty:hidden">
              {canReview && selected.status === "in_review" && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() => approve.mutate(selected)}
                  >
                    <Check size={15} aria-hidden="true" />{" "}
                    {t("submissions.reviewForm.approve")}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setRejectNote(notes[selected.id] ?? "");
                      setRejectId(selected.id);
                    }}
                  >
                    <Undo2 size={15} aria-hidden="true" />{" "}
                    {t("submissions.reviewForm.requestChanges")}
                  </Button>
                </div>
              )}
              {selected.contentType === "campaign"
                ? canPublishCampaign &&
                  selected.status === "approved" && (
                    <PublishActions
                      item={selected}
                      schedule={schedule[selected.id] ?? ""}
                      onSchedule={(value) =>
                        setSchedule({ ...schedule, [selected.id]: value })
                      }
                      publish={() => publish.mutate(selected)}
                      schedulePublication={() =>
                        schedulePublication.mutate(selected)
                      }
                      disabled={busy}
                    />
                  )
                : canPublish &&
                  selected.status === "approved" && (
                    <PublishActions
                      item={selected}
                      schedule={schedule[selected.id] ?? ""}
                      onSchedule={(value) =>
                        setSchedule({ ...schedule, [selected.id]: value })
                      }
                      publish={() => publish.mutate(selected)}
                      schedulePublication={() =>
                        schedulePublication.mutate(selected)
                      }
                      disabled={busy}
                    />
                  )}
              {(selected.contentType === "campaign"
                ? canPublishCampaign
                : canPublish) &&
                selected.status === "scheduled" && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => cancelSchedule.mutate(selected)}
                  >
                    {t("submissions.detail.cancelSchedule")}
                  </Button>
                )}
            </div>
          </ReviewContent>
        )}
      </ReviewRoot>
      <Dialog
        open={rejectItem !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRejectId(null);
            setRejectNote("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("submissions.rejectDialog.title")}</DialogTitle>
            <DialogDescription>
              {t("submissions.rejectDialog.description")}
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="submission-reject-note">
              {t("submissions.rejectDialog.reasonLabel")}
            </FieldLabel>
            <Textarea
              id="submission-reject-note"
              rows={3}
              value={rejectNote}
              placeholder={t("submissions.rejectDialog.reasonPlaceholder")}
              onChange={(event) => setRejectNote(event.target.value)}
            />
            <FieldDescription>
              {t("submissions.rejectDialog.reasonHint")}
            </FieldDescription>
          </Field>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={requestChanges.isPending}
              onClick={() => {
                setRejectId(null);
                setRejectNote("");
              }}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              disabled={requestChanges.isPending || !rejectNote.trim()}
              onClick={() => {
                if (rejectItem) requestChanges.mutate(rejectItem);
              }}
            >
              <Undo2 size={15} aria-hidden="true" />{" "}
              {t("submissions.rejectDialog.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function PublishActions({
  schedule,
  onSchedule,
  publish,
  schedulePublication,
  disabled,
}: {
  item: ContentSubmission;
  schedule: string;
  onSchedule: (value: string) => void;
  publish: () => void;
  schedulePublication: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation("review");
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <Button disabled={disabled} onClick={publish}>
          <Send size={15} aria-hidden="true" />{" "}
          {t("submissions.publish.publishNow")}
        </Button>
      </div>
      <Field>
        <FieldLabel htmlFor="submission-publish-at">
          {t("submissions.publish.publishAtLabel")}
        </FieldLabel>
        <DateTimeInput
          id="submission-publish-at"
          aria-label={t("submissions.publish.publishAtLabel")}
          timeLabel={t("submissions.publish.publishAtTimeLabel")}
          value={schedule}
          onChange={onSchedule}
        />
        <FieldDescription>
          {t("submissions.publish.publishAtHint")}
        </FieldDescription>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={disabled || !schedule}
          onClick={schedulePublication}
        >
          <Clock3 size={15} aria-hidden="true" />{" "}
          {t("submissions.publish.schedule")}
        </Button>
      </div>
    </div>
  );
}

function contentHref(item: ContentSubmission) {
  return item.contentType === "playlist"
    ? `/playlists/${item.contentId}`
    : item.contentType === "layout"
      ? `/layouts/${item.contentId}`
      : `/campaigns/${item.contentId}`;
}

function submissionMeta(
  t: TFunction<"review">,
  item: ContentSubmission,
  submittedAt: string,
): string {
  if (item.submitterName) {
    return t("submissions.itemMetaWithSubmitter", {
      revision: item.workingRevision,
      submittedAt,
      submitter: item.submitterName,
    });
  }
  return t("submissions.itemMeta", {
    revision: item.workingRevision,
    submittedAt,
  });
}

function SubmissionBadge({ status }: { status: SubmissionStatus }) {
  const { t } = useTranslation("review");
  const variant =
    status === "published"
      ? "default"
      : status === "publication_failed" || status === "changes_requested"
        ? "destructive"
        : status === "approved" || status === "scheduled"
          ? "secondary"
          : "outline";
  return <Badge variant={variant}>{t(statusKeys[status])}</Badge>;
}
