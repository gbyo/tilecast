import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ChevronRight, CircleCheck, MonitorPlay, Pencil } from "lucide-react";
import {
  ApiError,
  DateTimeInput,
  apiErrorMessage,
  useFormatLocale,
  useNavigationWarning,
  usePluginTranslation,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Avatar, AvatarFallback } from "@tilecast/studio/ui/avatar";
import { Badge } from "@tilecast/studio/ui/badge";
import { Button } from "@tilecast/studio/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tilecast/studio/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tilecast/studio/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import { Skeleton } from "@tilecast/studio/ui/skeleton";
import { Spinner } from "@tilecast/studio/ui/spinner";
import { Textarea } from "@tilecast/studio/ui/textarea";
import { toast } from "@tilecast/studio/ui/toast";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type {
  FormAvailableTransition,
  FormDataSource,
  FormRecordComment,
  FormRecordDetail,
  FormRecordInput,
  FormSchema,
  FormWorkflow,
} from "../types";
import { AnswerList } from "./AnswerList";
import { formToneBadgeProps } from "./formBadge";
import type { FormsT } from "./formSchema";
import { stateLabel, stateTone } from "./formStatus";
import {
  FormRenderer,
  type FormValues,
  type ImageFieldState,
} from "./FormRenderer";
import {
  coerceScalar,
  formValuesToPayload,
  localDateTimeToRfc3339,
  recordValuesToForm,
  rfc3339ToLocalDateTime,
} from "./formValues";
import { TimeAgo } from "./TimeAgo";

const recordKey = (formId: string, recordId: string) =>
  ["form-record", formId, recordId] as const;

/** Refetches every list and count that shows a form's responses. */
export function useRefreshResponses() {
  const queryClient = useQueryClient();
  return async (formId: string) => {
    void queryClient.invalidateQueries({ queryKey: ["data-source", formId] });
    void queryClient.invalidateQueries({ queryKey: ["forms"] });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["form-record", formId] }),
      queryClient.invalidateQueries({ queryKey: ["form-records", formId] }),
      queryClient.invalidateQueries({ queryKey: ["approvals"] }),
    ]);
  };
}

/**
 * Says what the reviewer sees next: another response, no response, or this one
 * (nothing returned).
 */
export type OnDecided = (
  recordId: string,
  message: string,
  refreshed: Promise<void>,
) => "next" | "closed" | undefined;

type ReviewProps = {
  form: FormDataSource;
  recordId: string;
  csrf: string;
  /**
   * The decision the reviewer just made on another response. This one says so
   * and takes the focus.
   */
  previousDecision?: string;
  /** Runs when the caller starts to edit the response. */
  onEdit?: () => void;
  /** Runs after a decision, before the lists show it. */
  onDecided?: OnDecided;
};

/**
 * One response: its answers to read, and the decisions the Server lets the
 * caller make. The Responses tab and the Approvals inbox share it. Fills a
 * flex column whose height the parent sets, so the decisions stay in view.
 */
export function RecordReview(props: ReviewProps) {
  const { t } = usePluginTranslation("forms", en);
  const { form, recordId } = props;
  const record = useQuery({
    queryKey: recordKey(form.id, recordId),
    queryFn: () => formsApi.getFormRecord(form.id, recordId),
  });

  if (record.data)
    return (
      <RecordReviewBody
        key={record.data.id}
        {...props}
        detail={record.data}
        reload={async () => (await record.refetch()).data}
      />
    );
  if (record.isError)
    return (
      <Alert variant="destructive" className="m-4 w-auto">
        <AlertTitle>{t("review.unavailable")}</AlertTitle>
        <AlertDescription>{t("review.unavailableBody")}</AlertDescription>
      </Alert>
    );
  return <ReviewSkeleton />;
}

export function ReviewSkeleton() {
  const { t } = usePluginTranslation("forms", en);
  return (
    <div
      role="status"
      aria-label={t("review.loading")}
      className="grid gap-4 p-4 sm:px-6"
    >
      <Skeleton className="h-7 w-1/2" />
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="mt-4 h-4 w-1/4" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

type DisplayEdits = {
  title: string;
  priority: string;
  displayAt: string;
  expiresAt: string;
};

// Edits keep the version they started from, so a change made elsewhere is
// refused instead of overwritten.
type Editing = { version: number; started: string } & (
  | { part: "answers"; values: FormValues }
  | { part: "display"; values: DisplayEdits }
);

function RecordReviewBody({
  form,
  csrf,
  detail,
  reload,
  previousDecision,
  onEdit,
  onDecided,
}: ReviewProps & {
  detail: FormRecordDetail;
  reload: () => Promise<FormRecordDetail | undefined>;
}) {
  const { t } = usePluginTranslation("forms", en);
  const { t: commonT } = useTranslation("common");
  const locale = useFormatLocale();
  const queryClient = useQueryClient();
  const refreshResponses = useRefreshResponses();
  const formId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const schema: FormSchema = detail.revision?.schema ??
    form.publishedRevision?.schema ?? { fields: [] };

  const [editing, setEditing] = useState<Editing | null>(null);
  const [imageStatus, setImageStatus] = useState<
    Record<string, ImageFieldState>
  >({});
  const [deciding, setDeciding] = useState<FormAvailableTransition | null>(
    null,
  );
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  // Said here and not in a toast, which would cover the decisions.
  const [notice, setNotice] = useState(previousDecision ?? "");
  const [busy, setBusy] = useState(false);
  const dirty =
    editing !== null && JSON.stringify(editing.values) !== editing.started;

  const follows = Boolean(previousDecision);
  useEffect(() => {
    if (follows) heading.current?.focus();
  }, [follows]);

  const leaveDialog = useNavigationWarning({
    dirty,
    title: t("review.leaveTitle"),
    body: t("review.leaveBody"),
  });

  /** Runs one change. A conflict loads the newer response and says so. */
  async function run(change: () => Promise<void>, fallback: string) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await change();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await reload();
        setEditing(null);
        setError(t("review.refreshedConflict"));
      } else {
        setError(err instanceof Error ? apiErrorMessage(err) : fallback);
      }
    } finally {
      setBusy(false);
    }
  }

  /** Answers to edit, from the response as the Server has it. */
  const answersOf = (from: FormRecordDetail): Editing => {
    const values = recordValuesToForm(schema, from.values);
    return {
      version: from.version,
      part: "answers",
      values,
      started: JSON.stringify(values),
    };
  };

  const edit = (part: Editing["part"]) => {
    onEdit?.();
    setError("");
    setNotice("");
    setImageStatus({});
    if (part === "answers") {
      setEditing(answersOf(detail));
      return;
    }
    const values = {
      title: detail.displayTitle,
      priority: String(detail.priority),
      displayAt: rfc3339ToLocalDateTime(detail.displayAt ?? ""),
      expiresAt: rfc3339ToLocalDateTime(detail.expiresAt ?? ""),
    };
    setEditing({
      version: detail.version,
      part: "display",
      values,
      started: JSON.stringify(values),
    });
  };

  const save = () =>
    run(async () => {
      if (!editing) return;
      const input: FormRecordInput =
        editing.part === "answers"
          ? { values: formValuesToPayload(schema, editing.values) }
          : {
              // The Server replaces the answers, so they go with every edit.
              values: formValuesToPayload(
                schema,
                recordValuesToForm(schema, detail.values),
              ),
              displayTitle: editing.values.title,
              priority: Number(editing.values.priority) || 0,
              displayAt: editing.values.displayAt
                ? localDateTimeToRfc3339(editing.values.displayAt)
                : null,
              expiresAt: editing.values.expiresAt
                ? localDateTimeToRfc3339(editing.values.expiresAt)
                : null,
            };
      await formsApi.updateFormRecord(
        form.id,
        detail.id,
        { ...input, version: editing.version },
        csrf,
      );
      await refreshResponses(form.id);
      setEditing(null);
      setNotice(t("toasts.submissionUpdated"));
    }, t("review.applyFallback"));

  const decide = (transition: FormAvailableTransition) =>
    run(async () => {
      await formsApi.transitionFormRecord(
        form.id,
        detail.id,
        {
          toState: transition.to,
          note: note.trim() || undefined,
          version: detail.version,
        },
        csrf,
      );
      setNote("");
      setDeciding(null);
      const message = t("review.decided", {
        title: detail.displayTitle || t("review.untitled"),
        state: transition.toLabel,
      });
      const refreshed = refreshResponses(form.id);
      const outcome = onDecided?.(detail.id, message, refreshed);
      if (outcome === "closed") toast.add({ title: message, type: "success" });
      else if (!outcome) setNotice(message);
      await refreshed;
    }, t("review.applyFallback"));

  // An image is saved when it is chosen, apart from the other answers.
  async function changeImage(
    fieldKey: string,
    pending: ImageFieldState,
    message: string,
    change: (version: number) => Promise<FormRecordDetail>,
  ) {
    if (editing?.part !== "answers") return;
    setNotice("");
    setImageStatus((current) => ({ ...current, [fieldKey]: pending }));
    try {
      const updated = await change(editing.version);
      queryClient.setQueryData(recordKey(form.id, detail.id), updated);
      setEditing((current) =>
        current?.part === "answers"
          ? withImage(current, fieldKey, updated)
          : current,
      );
      setImageStatus((current) => {
        const rest = { ...current };
        delete rest[fieldKey];
        return rest;
      });
      setNotice(message);
      void queryClient.invalidateQueries({
        queryKey: ["form-records", form.id],
      });
    } catch (err) {
      const conflict = err instanceof ApiError && err.status === 409;
      // The edits belong to the older response, so they start again from the
      // newer one. A retry then sends its version.
      const fresh = conflict ? await reload() : undefined;
      if (fresh) setEditing(answersOf(fresh));
      setImageStatus((current) => ({
        ...current,
        [fieldKey]: {
          ...savedImage(form.id, fresh ?? detail, fieldKey),
          error: conflict
            ? t("review.refreshedConflict")
            : err instanceof Error
              ? apiErrorMessage(err)
              : t("review.applyFallback"),
        },
      }));
    }
  }

  const answers = editing?.part === "answers" ? editing : null;
  const display = editing?.part === "display" ? editing : null;
  const setDisplay = (change: Partial<DisplayEdits>) =>
    setEditing(
      display && { ...display, values: { ...display.values, ...change } },
    );
  const { main, others } = arrangeDecisions(
    detail.availableTransitions,
    form.workflow,
  );
  const start = (transition: FormAvailableTransition) => {
    if (transition.requiresNote || isFinal(transition, form.workflow)) {
      setError("");
      setDeciding(transition);
    } else void decide(transition);
  };

  // A note that was not sent must not go with another decision.
  const cancelDecision = () => {
    setDeciding(null);
    setNote("");
  };

  const failure = error && (
    <Alert variant="destructive">
      <AlertTitle>{t("review.actionFailed")}</AlertTitle>
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );

  return (
    <article
      aria-labelledby={`${formId}-title`}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto overscroll-contain p-4 sm:px-6">
        <header className="grid gap-1">
          <div className="flex items-start justify-between gap-3">
            <h2
              id={`${formId}-title`}
              ref={heading}
              tabIndex={-1}
              aria-describedby={notice ? `${formId}-notice` : undefined}
              className="text-xl font-semibold tracking-tight outline-none wrap-anywhere"
            >
              {detail.displayTitle || t("review.untitled")}
            </h2>
            <Badge
              {...formToneBadgeProps(stateTone(form.workflow, detail.state))}
            >
              {stateLabel(form.workflow, detail.state)}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {detail.submitterName || t("review.unknownSubmitter")}
            {" · "}
            <TimeAgo iso={detail.createdAt} />
          </p>
        </header>

        {!deciding && !display && failure}

        {answers ? (
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset className="contents" disabled={busy}>
              <FormRenderer
                schema={{ fields: schema.fields }}
                values={answers.values}
                onChange={(key, value) =>
                  setEditing({
                    ...answers,
                    values: { ...answers.values, [key]: value },
                  })
                }
                imageHandlers={{
                  state: (fieldKey) =>
                    imageStatus[fieldKey] ??
                    savedImage(form.id, detail, fieldKey),
                  onSelect: (fieldKey, file) =>
                    void changeImage(
                      fieldKey,
                      { uploading: true },
                      t("toasts.attachmentUploaded"),
                      (version) =>
                        formsApi.uploadFormRecordAttachment(
                          form.id,
                          detail.id,
                          file,
                          fieldKey,
                          version,
                          csrf,
                        ),
                    ),
                  onRemove: (fieldKey) => {
                    const saved = savedImage(form.id, detail, fieldKey);
                    const attachmentId = saved?.attachmentId;
                    if (!attachmentId) return;
                    void changeImage(
                      fieldKey,
                      { ...saved, uploading: true },
                      t("toasts.attachmentRemoved"),
                      (version) =>
                        formsApi.removeFormRecordAttachment(
                          form.id,
                          detail.id,
                          attachmentId,
                          version,
                          csrf,
                        ),
                    );
                  },
                }}
              />
            </fieldset>
          </form>
        ) : (
          <>
            <AnswerList
              schema={schema}
              values={detail.values}
              imageUrl={(fieldKey) =>
                savedImage(form.id, detail, fieldKey)?.contentUrl
              }
            />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex min-w-0 items-center gap-2">
                <MonitorPlay className="size-4 shrink-0" aria-hidden="true" />
                {displaySummary(detail, t, locale)}
              </span>
              {detail.canEdit && (
                <>
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto p-0 any-pointer-coarse:min-h-11"
                    onClick={() => edit("display")}
                  >
                    {t("review.changeDisplay")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="ms-auto"
                    onClick={() => edit("answers")}
                  >
                    <Pencil data-icon="inline-start" aria-hidden="true" />
                    {t("review.editAnswers")}
                  </Button>
                </>
              )}
            </div>
            <Comments
              comments={detail.comments}
              canComment={detail.canComment}
              send={async (body) => {
                await formsApi.addFormRecordComment(
                  form.id,
                  detail.id,
                  body,
                  csrf,
                );
                await reload();
              }}
            />
            <History events={detail.events} workflow={form.workflow} />
          </>
        )}
      </div>

      <div role="status">
        {notice && (
          <p
            id={`${formId}-notice`}
            className="flex items-center gap-2 border-t border-border bg-muted/50 px-4 py-2 text-sm sm:px-6"
          >
            <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 wrap-anywhere">{notice}</span>
          </p>
        )}
      </div>
      {answers ? (
        <Footer>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setEditing(null)}
          >
            {commonT("actions.cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            className="ms-auto"
            disabled={busy || !dirty}
          >
            {busy && <Spinner data-icon="inline-start" aria-hidden="true" />}
            {commonT("actions.saveChanges")}
          </Button>
        </Footer>
      ) : (
        detail.availableTransitions.length > 0 && (
          <Footer label={t("review.decisionSection")}>
            {others.map((transition) => (
              <Button
                key={transition.to}
                variant="outline"
                disabled={busy}
                onClick={() => start(transition)}
              >
                {transition.label}
              </Button>
            ))}
            {main && (
              <Button
                className="ms-auto"
                disabled={busy}
                onClick={() => start(main)}
              >
                {busy && !deciding && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                {main.label}
              </Button>
            )}
          </Footer>
        )
      )}

      <Dialog
        open={deciding !== null}
        onOpenChange={(open) => {
          if (!open) cancelDecision();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("review.decisionTitle", { label: deciding?.label ?? "" })}
            </DialogTitle>
            <DialogDescription>
              {deciding?.requiresNote
                ? t("review.noteRequired", {
                    label: deciding.label.toLowerCase(),
                  })
                : t("review.noteOptional")}
            </DialogDescription>
          </DialogHeader>
          {failure}
          <Field>
            <FieldLabel htmlFor={`${formId}-note`}>
              {t("review.noteLabel")}
            </FieldLabel>
            <Textarea
              id={`${formId}-note`}
              rows={3}
              value={note}
              placeholder={t("review.notePlaceholder")}
              onChange={(event) => setNote(event.target.value)}
            />
            <FieldDescription>{t("review.noteHint")}</FieldDescription>
          </Field>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={cancelDecision}>
              {commonT("actions.cancel")}
            </Button>
            <Button
              variant={deciding?.requiresNote ? "default" : "destructive"}
              disabled={busy || (deciding?.requiresNote && note.trim() === "")}
              onClick={() => deciding && void decide(deciding)}
            >
              {busy && <Spinner data-icon="inline-start" aria-hidden="true" />}
              {deciding?.label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={display !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("review.displayTitle")}</DialogTitle>
            <DialogDescription>{t("review.displayBody")}</DialogDescription>
          </DialogHeader>
          {failure}
          {display && (
            <form
              id={`${formId}-display`}
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <fieldset className="contents" disabled={busy}>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-display-title`}>
                      {t("review.titleLabel")}
                    </FieldLabel>
                    <Input
                      id={`${formId}-display-title`}
                      value={display.values.title}
                      onChange={(event) =>
                        setDisplay({ title: event.target.value })
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-from-date`}>
                      {t("review.fromLabel")}
                    </FieldLabel>
                    <DateTimeInput
                      id={`${formId}-from`}
                      aria-label={t("review.fromLabel")}
                      timeLabel={t("review.displayTime")}
                      value={display.values.displayAt}
                      onChange={(displayAt) => setDisplay({ displayAt })}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-until-date`}>
                      {t("review.expiresLabel")}
                    </FieldLabel>
                    <DateTimeInput
                      id={`${formId}-until`}
                      aria-label={t("review.expiresLabel")}
                      timeLabel={t("review.expiryTime")}
                      value={display.values.expiresAt}
                      min={display.values.displayAt}
                      onChange={(expiresAt) => setDisplay({ expiresAt })}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-priority`}>
                      {t("review.priorityLabel")}
                    </FieldLabel>
                    <Input
                      id={`${formId}-priority`}
                      type="number"
                      className="w-28"
                      value={display.values.priority}
                      aria-describedby={`${formId}-priority-hint`}
                      onChange={(event) =>
                        setDisplay({ priority: event.target.value })
                      }
                    />
                    <FieldDescription id={`${formId}-priority-hint`}>
                      {t("review.priorityHint")}
                    </FieldDescription>
                  </Field>
                </FieldGroup>
              </fieldset>
            </form>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              {commonT("actions.cancel")}
            </Button>
            <Button
              type="submit"
              form={`${formId}-display`}
              disabled={busy || !dirty}
            >
              {busy && <Spinner data-icon="inline-start" aria-hidden="true" />}
              {commonT("actions.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {leaveDialog}
    </article>
  );
}

function Footer({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div
      role={label ? "group" : undefined}
      aria-label={label}
      className="flex flex-wrap items-center gap-2 border-t border-border bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6"
    >
      {children}
    </div>
  );
}

function Comments({
  comments,
  canComment,
  send,
}: {
  comments: FormRecordComment[];
  canComment: boolean;
  send: (body: string) => Promise<void>;
}) {
  const { t } = usePluginTranslation("forms", en);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  if (comments.length === 0 && !canComment) return null;

  const submit = async () => {
    setSending(true);
    setError("");
    try {
      await send(draft.trim());
      setDraft("");
    } catch (err) {
      setError(
        err instanceof Error
          ? apiErrorMessage(err)
          : t("review.commentFallback"),
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label={t("review.commentsSection")}
      className="grid gap-4 border-t border-border pt-5"
    >
      <h3 className="text-sm font-semibold">{t("review.commentsSection")}</h3>
      {comments.length > 0 && (
        <ul className="grid gap-4">
          {comments.map((comment) => (
            <li key={comment.id} className="flex gap-3">
              <Avatar size="sm" aria-hidden="true">
                <AvatarFallback>{initials(comment.authorName)}</AvatarFallback>
              </Avatar>
              <div className="grid min-w-0 gap-0.5">
                <p className="flex flex-wrap gap-x-2 text-sm">
                  <span className="font-medium">{comment.authorName}</span>
                  <TimeAgo
                    iso={comment.createdAt}
                    className="text-muted-foreground"
                  />
                </p>
                <p className="text-sm whitespace-pre-wrap wrap-anywhere">
                  {comment.body}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {canComment && (
        <form
          className="grid justify-items-start gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Textarea
            rows={2}
            value={draft}
            placeholder={t("review.addComment")}
            aria-label={t("review.addComment")}
            onChange={(event) => setDraft(event.target.value)}
          />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {draft.trim() !== "" && (
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={sending}
            >
              {t("review.commentButton")}
            </Button>
          )}
        </form>
      )}
    </section>
  );
}

function History({
  events,
  workflow,
}: {
  events: FormRecordDetail["events"];
  workflow: FormWorkflow;
}) {
  const { t } = usePluginTranslation("forms", en);
  if (events.length === 0) return null;
  return (
    <Collapsible className="border-t border-border pt-3">
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" className="group -ms-2.5" />}
      >
        <ChevronRight
          data-icon="inline-start"
          aria-hidden="true"
          className="transition-transform group-data-panel-open:rotate-90 rtl:rotate-180"
        />
        {t("review.historySection")}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="grid gap-2 pt-2 text-sm">
          {events.map((event) => (
            <li key={event.id} className="flex flex-wrap gap-x-2">
              <span className="wrap-anywhere">
                {describeEvent(event, workflow, t)}
              </span>
              <TimeAgo
                iso={event.createdAt}
                className="text-muted-foreground"
              />
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function stateOf(workflow: FormWorkflow, key: string) {
  return workflow.states.find((state) => state.key === key);
}

/** A move that nothing follows, such as a rejection. */
function isFinal(transition: FormAvailableTransition, workflow: FormWorkflow) {
  const target = stateOf(workflow, transition.to);
  return Boolean(target?.terminal && !target.eligibleForOutput);
}

/**
 * The approving or forward move stands apart from the ones that hold back. A
 * move that belongs to the submitter is never the main one here.
 */
function arrangeDecisions(
  transitions: FormAvailableTransition[],
  workflow: FormWorkflow,
) {
  const reviewing = transitions.filter(
    ({ requiredCapability }) => requiredCapability !== "submit",
  );
  const main =
    reviewing.find(
      ({ to }) => stateOf(workflow, to)?.eligibleForOutput === true,
    ) ??
    reviewing.find(
      (transition) =>
        !transition.requiresNote && !isFinal(transition, workflow),
    );
  return {
    main,
    others: transitions.filter((transition) => transition !== main),
  };
}

function displaySummary(
  { displayAt, expiresAt }: FormRecordDetail,
  t: FormsT,
  locale: string,
): string {
  const format = (iso: string) =>
    new Date(iso).toLocaleString(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  if (expiresAt && new Date(expiresAt).getTime() <= Date.now())
    return t("review.display.ended", { end: format(expiresAt) });
  if (displayAt && expiresAt)
    return t("review.display.range", {
      start: format(displayAt),
      end: format(expiresAt),
    });
  if (displayAt) return t("review.display.from", { start: format(displayAt) });
  if (expiresAt) return t("review.display.until", { end: format(expiresAt) });
  return t("review.display.always");
}

function initials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => Array.from(part)[0]?.toLocaleUpperCase() ?? "")
      .join("") || "?"
  );
}

function describeEvent(
  event: FormRecordDetail["events"][number],
  workflow: FormWorkflow,
  t: FormsT,
): string {
  const name = event.actorName;
  switch (event.eventType) {
    case "created":
      return name
        ? t("review.events.createdBy", { name })
        : t("review.events.created");
    case "edited":
      return name
        ? t("review.events.editedBy", { name })
        : t("review.events.edited");
    case "transition": {
      const from = event.fromState
        ? stateLabel(workflow, event.fromState)
        : "?";
      const to = event.toState ? stateLabel(workflow, event.toState) : "?";
      return name
        ? t("review.events.movedBy", { from, to, name })
        : t("review.events.moved", { from, to });
    }
    case "comment":
      return name
        ? t("review.events.commentedBy", { name })
        : t("review.events.commented");
    case "attachment_added":
      return name
        ? t("review.events.attachmentAddedBy", { name })
        : t("review.events.attachmentAdded");
    case "attachment_removed":
      return name
        ? t("review.events.attachmentRemovedBy", { name })
        : t("review.events.attachmentRemoved");
    default:
      return t("review.events.unknown", {
        type: event.eventType,
        actor: name ? t("review.events.byActor", { name }) : "",
      });
  }
}

function savedImage(
  formId: string,
  detail: FormRecordDetail,
  fieldKey: string,
): ImageFieldState | undefined {
  const attachment = detail.attachments.find(
    (candidate) => candidate.fieldKey === fieldKey,
  );
  return (
    attachment && {
      attachmentId: attachment.id,
      contentUrl: formsApi.formAttachmentContentUrl(
        formId,
        detail.id,
        attachment.id,
      ),
    }
  );
}

/** Takes a saved image into the edits without making them look changed. */
function withImage(
  editing: Extract<Editing, { part: "answers" }>,
  fieldKey: string,
  updated: FormRecordDetail,
): Editing {
  const image = coerceScalar(updated.values[fieldKey]);
  return {
    ...editing,
    version: updated.version,
    values: { ...editing.values, [fieldKey]: image },
    started: JSON.stringify({
      ...(JSON.parse(editing.started) as FormValues),
      [fieldKey]: image,
    }),
  };
}
