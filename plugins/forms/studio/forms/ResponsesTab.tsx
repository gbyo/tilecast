import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { ArrowUpDown, List, Search, Table2 } from "lucide-react";
import {
  Pagination,
  apiErrorMessage,
  useConfirm,
  useDesktopLayout,
  useFormatLocale,
  usePluginTranslation,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Badge } from "@tilecast/studio/ui/badge";
import { Button } from "@tilecast/studio/ui/button";
import { Checkbox } from "@tilecast/studio/ui/checkbox";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@tilecast/studio/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@tilecast/studio/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@tilecast/studio/ui/select";
import { Spinner } from "@tilecast/studio/ui/spinner";
import { toast } from "@tilecast/studio/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@tilecast/studio/ui/toggle-group";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type {
  FormDataSource,
  FormRecord,
  FormRecordListParams,
} from "../types";
import { answerPreview } from "./answers";
import { canReviewForm } from "./capabilities";
import { formToneBadgeProps } from "./formBadge";
import { approval, reviewStates, stateLabel, stateTone } from "./formStatus";
import { RecordReview, useRefreshResponses } from "./RecordReview";
import { ResponsesTable } from "./ResponsesTable";
import {
  ReviewLayout,
  pageOf,
  useReviewQueue,
  useValidPage,
  type ReviewRow,
} from "./ReviewLayout";
import { TimeAgo } from "./TimeAgo";

const PAGE_SIZE = 25;
// A workflow state can be called "review" or "all". Its key never has a "-".
const TO_REVIEW = "to-review";
const ALL = "all-states";

type Sort = NonNullable<FormRecordListParams["sort"]>;

export function ResponsesTab({
  form,
  csrf,
}: {
  form: FormDataSource;
  csrf: string;
}) {
  const { t } = usePluginTranslation("forms", en);
  const locale = useFormatLocale();
  const desktop = useDesktopLayout();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("updated");
  const page = pageOf(params);
  const { workflow, grantedCapabilities: granted } = form;

  const awaiting = reviewStates(workflow);
  const requested = params.get("status");
  const status =
    requested === ALL ||
    (requested === TO_REVIEW && awaiting.length > 0) ||
    workflow.states.some((state) => state.key === requested)
      ? requested!
      : awaiting.length > 0 && canReviewForm(granted)
        ? TO_REVIEW
        : ALL;
  const states =
    status === ALL ? undefined : status === TO_REVIEW ? awaiting : [status];
  const asTable = desktop && params.get("view") === "table";

  const address = useCallback(
    (change: Record<string, string | null>) => {
      const next = new URLSearchParams(params);
      next.set("tab", "responses");
      for (const [key, value] of Object.entries(change)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
      return `?${next}`;
    },
    [params],
  );
  const hrefOf = useCallback(
    (record: string | null) => address({ record }),
    [address],
  );

  // Applied at once: the next change starts from this address.
  const go = (change: Record<string, string | null>) =>
    void navigate(address(change), { replace: true, flushSync: true });
  const firstPage = () => {
    if (page > 1) go({ page: null });
  };

  const records = useQuery({
    queryKey: ["form-records", form.id, { status, search, sort, page }],
    queryFn: () =>
      formsApi.listFormRecords(form.id, {
        states,
        search: search.trim() || undefined,
        sort,
        page,
        pageSize: PAGE_SIZE,
      }),
    // A search or a new page replaces the list when it arrives. Another
    // status is another list, so it starts empty.
    placeholderData: (previous, query) =>
      (query?.queryKey[2] as { status?: string } | undefined)?.status === status
        ? previous
        : undefined,
  });
  const queue = useReviewQueue(
    records.data?.items ?? [],
    hrefOf,
    params.get("record"),
  );
  const total = (records.data?.total ?? 0) - queue.hidden;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useValidPage(
    page,
    PAGE_SIZE,
    records.isPlaceholderData ? undefined : records.data?.total,
    (last) => address({ page: last > 1 ? `${last}` : null }),
  );
  const counts = records.data?.stateCounts;

  const mixed = !states || states.length > 1;
  const canApprove = (record: FormRecord) =>
    approval(workflow, granted, record.state);
  const rows = queue.rows.map((record): ReviewRow => {
    const title = record.displayTitle || t("detail.untitled");
    return {
      id: record.id,
      title,
      description: answerPreview(
        form.publishedRevision?.schema ?? form.draftSchema,
        record.values,
        title,
      ),
      badge: mixed && (
        <Badge {...formToneBadgeProps(stateTone(workflow, record.state))}>
          {stateLabel(workflow, record.state)}
        </Badge>
      ),
      details: (
        <>
          <span className="truncate">
            {record.submitterName || t("detail.unknown")}
          </span>
          <span aria-hidden="true">·</span>
          <TimeAgo
            iso={sort === "updated" ? record.updatedAt : record.createdAt}
            className="shrink-0"
          />
          {record.priority !== 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">
                {t("responses.priority", { priority: record.priority })}
              </span>
            </>
          )}
        </>
      ),
      selectable: Boolean(canApprove(record)),
    };
  });

  const bulk = useBulkApproval({ form, csrf, records: queue.rows, canApprove });
  const selecting = !asTable && bulk.available.length > 0;

  const statuses = [
    ...(awaiting.length > 0
      ? [
          {
            value: TO_REVIEW,
            label: t("responses.toReview"),
            count: sum(counts, awaiting),
          },
        ]
      : []),
    ...workflow.states
      // One state to review is already the first choice.
      .filter(({ key }) => awaiting.length !== 1 || key !== awaiting[0])
      .map(({ key, label }) => ({
        value: key,
        label,
        count: sum(counts, [key]),
      }))
      // A state nothing is in only adds noise.
      .filter(({ value, count }) => count > 0 || value === status),
    {
      value: ALL,
      label: t("responses.all"),
      count: counts ? sum(counts, Object.keys(counts)) : 0,
    },
  ];
  const sorts: Record<Sort, string> = {
    updated: t("detail.sort.updated"),
    newest: t("detail.sort.newest"),
    oldest: t("detail.sort.oldest"),
    priority: t("detail.sort.priority"),
  };

  return (
    <div className="flex min-w-0 grow flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1 overflow-x-auto p-1 -m-1">
          <ToggleGroup
            aria-label={t("responses.statusLabel")}
            spacing={1}
            value={[status]}
            onValueChange={([next]) => {
              if (!next) return;
              bulk.clear();
              go({ status: next, page: null, record: null });
            }}
          >
            {statuses.map(({ value, label, count }) => (
              <ToggleGroupItem key={value} value={value}>
                {label}
                {counts && (
                  <span className="font-normal text-muted-foreground tabular-nums">
                    {count.toLocaleString(locale)}
                  </span>
                )}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        {desktop && (
          <ToggleGroup
            aria-label={t("responses.viewLabel")}
            variant="outline"
            spacing={0}
            value={[asTable ? "table" : "list"]}
            onValueChange={([next]) => {
              if (next)
                go({ view: next === "table" ? next : null, record: null });
            }}
          >
            <ToggleGroupItem
              value="list"
              aria-label={t("responses.viewList")}
              title={t("responses.viewList")}
            >
              <List aria-hidden="true" />
            </ToggleGroupItem>
            <ToggleGroupItem
              value="table"
              aria-label={t("responses.viewTable")}
              title={t("responses.viewTable")}
            >
              <Table2 aria-hidden="true" />
            </ToggleGroupItem>
          </ToggleGroup>
        )}
      </div>

      <ReviewLayout
        label={t("detail.tabs.responses")}
        rows={rows}
        loading={records.isPending}
        stale={records.isPlaceholderData}
        listKey={`${status} ${page}`}
        openId={params.get("record")}
        hrefOf={hrefOf}
        firstPosition={(page - 1) * PAGE_SIZE + 1}
        total={total}
        beside={!asTable}
        selection={
          selecting ? { ids: bulk.selected, toggle: bulk.toggle } : undefined
        }
        toolbar={
          <div className="flex items-center gap-2">
            {selecting && (
              <Checkbox
                className="mx-1.5"
                aria-label={t("responses.selectAll")}
                checked={bulk.selected.size === bulk.available.length}
                indeterminate={
                  bulk.selected.size > 0 &&
                  bulk.selected.size < bulk.available.length
                }
                onCheckedChange={bulk.toggleAll}
              />
            )}
            <InputGroup className="min-w-0 flex-1">
              <InputGroupAddon>
                <Search aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                value={search}
                aria-label={t("detail.filters.search")}
                placeholder={t("detail.filters.searchPlaceholder")}
                onChange={(event) => {
                  setSearch(event.target.value);
                  firstPage();
                }}
              />
            </InputGroup>
            <Select
              value={sort}
              onValueChange={(next) => {
                setSort(next ?? "updated");
                firstPage();
              }}
            >
              <SelectTrigger
                aria-label={`${t("detail.filters.sort")}: ${sorts[sort]}`}
                title={sorts[sort]}
                className="shrink-0"
              >
                <ArrowUpDown aria-hidden="true" />
              </SelectTrigger>
              <SelectContent align="end" alignItemWithTrigger={false}>
                {Object.entries(sorts).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
        footer={
          bulk.selected.size > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="ps-1 text-sm" role="status">
                {t("responses.selected", { count: bulk.selected.size })}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="ms-auto"
                disabled={bulk.busy}
                onClick={bulk.clear}
              >
                {t("responses.clearSelection")}
              </Button>
              <Button size="sm" disabled={bulk.busy} onClick={bulk.approve}>
                {bulk.busy && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                {t("responses.approve")}
              </Button>
            </div>
          ) : (
            pages > 1 && (
              <Pagination
                label={t("detail.pagesLabel")}
                className="justify-between"
                status={t("responses.page", { page, pages })}
                previous={() => go({ page: `${page - 1}`, record: null })}
                next={() => go({ page: `${page + 1}`, record: null })}
                previousDisabled={page <= 1}
                nextDisabled={page >= pages}
              />
            )
          )
        }
        empty={
          records.isError ? (
            <Alert variant="destructive" className="m-2 w-auto">
              <AlertTitle>{t("detail.loadResponsesError")}</AlertTitle>
              <AlertDescription>
                {records.error instanceof Error
                  ? apiErrorMessage(records.error)
                  : t("detail.retry")}
              </AlertDescription>
            </Alert>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  {status === TO_REVIEW && !search
                    ? t("approvals.emptyTitle")
                    : t("detail.noResponses")}
                </EmptyTitle>
                <EmptyDescription>
                  {search
                    ? t("detail.emptyFiltered")
                    : status === TO_REVIEW
                      ? t("detail.emptyNeedsReview")
                      : t("responses.emptyAll")}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )
        }
        renderReview={(id, keepOpen) => (
          <RecordReview
            key={id}
            onEdit={keepOpen}
            form={form}
            recordId={id}
            csrf={csrf}
            previousDecision={queue.previousDecision(id)}
            onDecided={status === TO_REVIEW ? queue.advance : undefined}
          />
        )}
      >
        {asTable ? (
          <ResponsesTable form={form} records={queue.rows} hrefOf={hrefOf} />
        ) : undefined}
      </ReviewLayout>
      {bulk.dialog}
    </div>
  );
}

function sum(counts: Record<string, number> | undefined, keys: string[]) {
  return keys.reduce((total, key) => total + (counts?.[key] ?? 0), 0);
}

/** Approves the selected responses one after another. */
function useBulkApproval({
  form,
  csrf,
  records,
  canApprove,
}: {
  form: FormDataSource;
  csrf: string;
  records: FormRecord[];
  canApprove: (record: FormRecord) => { to: string } | undefined;
}) {
  const { t } = usePluginTranslation("forms", en);
  const refresh = useRefreshResponses();
  const { confirm, dialog } = useConfirm();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const available = records.filter(canApprove);
  // A response that left the list is no longer part of the selection.
  const selected = new Set(
    available.map(({ id }) => id).filter((id) => chosen.has(id)),
  );

  const approve = async () => {
    const targets = available.filter(({ id }) => selected.has(id));
    const ok = await confirm({
      title: t("responses.approveTitle", { count: targets.length }),
      body: t("responses.approveBody"),
      action: t("responses.approve"),
    });
    if (!ok) return;
    setBusy(true);
    const failed = new Set<string>();
    for (const record of targets) {
      try {
        await formsApi.transitionFormRecord(
          form.id,
          record.id,
          { toState: canApprove(record)!.to, version: record.version },
          csrf,
        );
      } catch {
        failed.add(record.id);
      }
    }
    await refresh(form.id);
    // What failed stays selected, so the reviewer can see which ones.
    setChosen(failed);
    setBusy(false);
    const approved = targets.length - failed.size;
    if (approved > 0)
      toast.add({
        title: t("responses.approved", { count: approved }),
        type: "success",
      });
    if (failed.size > 0)
      toast.add({
        title: t("responses.approveFailed", { count: failed.size }),
        type: "error",
      });
  };

  return {
    available,
    selected,
    busy,
    dialog,
    approve: () => void approve(),
    clear: () => setChosen(new Set()),
    toggle: (id: string, on: boolean) =>
      setChosen(() => {
        const next = new Set(selected);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    toggleAll: (on: boolean) =>
      setChosen(new Set(on ? available.map(({ id }) => id) : [])),
  };
}
