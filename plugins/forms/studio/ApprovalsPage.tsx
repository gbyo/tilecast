import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { ClipboardCheck } from "lucide-react";
import {
  Pagination,
  apiErrorMessage,
  usePluginTranslation,
  useStudioSession,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tilecast/studio/ui/empty";
import { formsApi } from "./api";
import {
  RecordReview,
  ReviewSkeleton,
  type OnDecided,
} from "./forms/RecordReview";
import {
  ReviewLayout,
  pageOf,
  useReviewQueue,
  useValidPage,
} from "./forms/ReviewLayout";
import { TimeAgo } from "./forms/TimeAgo";
import { formQueryKey } from "./forms/useFormDraft";
import en from "./locales/en.json";

const PAGE_SIZE = 25;

/**
 * The responses that wait for a decision in every form the caller may review,
 * oldest first. A response leaves the inbox once it is decided.
 */
export function ApprovalsPage() {
  const { t } = usePluginTranslation("forms", en);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const page = pageOf(params);
  const approvals = useQuery({
    queryKey: ["approvals", page],
    queryFn: () => formsApi.listApprovals({ page, pageSize: PAGE_SIZE }),
    placeholderData: (previous) => previous,
  });
  const loaded = (approvals.data?.items ?? []).map((item) => ({
    ...item,
    id: item.recordId,
  }));

  // The form goes into the address too: a response is read through its form.
  const formOf = Object.fromEntries(
    loaded.map((item) => [item.id, item.dataSourceId]),
  );
  const formKey = JSON.stringify(formOf);
  const hrefOf = useCallback(
    (record: string | null) => {
      const next = new URLSearchParams(page > 1 ? { page: `${page}` } : {});
      if (record) {
        const form = (JSON.parse(formKey) as Record<string, string>)[record];
        if (form) next.set("form", form);
        next.set("record", record);
      }
      return `?${next}`;
    },
    [formKey, page],
  );
  const openId = params.get("record");
  const queue = useReviewQueue(loaded, hrefOf, openId);
  const total = (approvals.data?.total ?? 0) - queue.hidden;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useValidPage(
    page,
    PAGE_SIZE,
    approvals.isPlaceholderData ? undefined : approvals.data?.total,
    (last) => {
      const next = new URLSearchParams(params);
      next.set("page", `${last}`);
      return `?${next}`;
    },
  );
  const turn = (to: number) => void navigate(`?page=${to}`, { replace: true });

  return (
    <div className="flex min-h-full flex-col gap-4">
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("approvals.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("approvals.description")}
        </p>
      </header>

      <ReviewLayout
        label={t("approvals.title")}
        rows={queue.rows.map((item) => ({
          id: item.id,
          title: item.title || t("detail.untitled"),
          description: item.formName,
          details: (
            <>
              <span className="truncate">
                {item.submitterName || t("detail.unknown")}
              </span>
              <span aria-hidden="true">·</span>
              <TimeAgo iso={item.submittedAt} className="shrink-0" />
            </>
          ),
        }))}
        loading={approvals.isPending}
        stale={approvals.isPlaceholderData}
        listKey={`${page}`}
        openId={openId}
        hrefOf={hrefOf}
        firstPosition={(page - 1) * PAGE_SIZE + 1}
        total={total}
        footer={
          pages > 1 && (
            <Pagination
              label={t("approvals.paginationLabel")}
              className="justify-between"
              status={t("responses.page", { page, pages })}
              previous={() => turn(page - 1)}
              next={() => turn(page + 1)}
              previousDisabled={page <= 1}
              nextDisabled={page >= pages}
            />
          )
        }
        empty={
          approvals.isError ? (
            <Alert variant="destructive" className="m-2 w-auto">
              <AlertTitle>{t("approvals.loadErrorTitle")}</AlertTitle>
              <AlertDescription>
                {approvals.error instanceof Error
                  ? apiErrorMessage(approvals.error)
                  : t("approvals.loadErrorFallback")}
              </AlertDescription>
            </Alert>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ClipboardCheck aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>{t("approvals.emptyTitle")}</EmptyTitle>
                <EmptyDescription>
                  {t("approvals.emptyDescription")}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )
        }
        renderReview={(id, keepOpen) => (
          <InboxReview
            key={id}
            onEdit={keepOpen}
            formId={formOf[id] ?? params.get("form")}
            recordId={id}
            previousDecision={queue.previousDecision(id)}
            onDecided={queue.advance}
          />
        )}
      />
    </div>
  );
}

function InboxReview({
  formId,
  ...review
}: {
  formId: string | null;
  recordId: string;
  previousDecision?: string;
  onEdit: () => void;
  onDecided: OnDecided;
}) {
  const { t } = usePluginTranslation("forms", en);
  const { csrfToken } = useStudioSession();
  const form = useQuery({
    queryKey: formQueryKey(formId),
    queryFn: () => formsApi.getForm(formId!),
    enabled: formId !== null,
  });
  if (form.data)
    return <RecordReview {...review} form={form.data} csrf={csrfToken} />;
  if (form.isError || formId === null)
    return (
      <Alert variant="destructive" className="m-4 w-auto">
        <AlertTitle>{t("detail.unavailable")}</AlertTitle>
        <AlertDescription>{t("detail.unavailableBody")}</AlertDescription>
      </Alert>
    );
  return <ReviewSkeleton />;
}
