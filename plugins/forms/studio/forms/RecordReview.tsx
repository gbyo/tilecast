import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { toast } from "@tilecast/studio/ui/toast";
import type {
  FormAvailableTransition,
  FormDataSource,
  FormRecordDetail,
} from "../types";
import { formsApi } from "../api";
import {
  ApiError,
  DateTimeInput,
  apiErrorMessage,
  useFormatLocale,
  usePluginTranslation,
} from "@tilecast/studio";
import en from "../locales/en.json";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Avatar, AvatarFallback } from "@tilecast/studio/ui/avatar";
import { Badge } from "@tilecast/studio/ui/badge";
import { Bubble, BubbleContent } from "@tilecast/studio/ui/bubble";
import { Button } from "@tilecast/studio/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tilecast/studio/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import { Spinner } from "@tilecast/studio/ui/spinner";
import { Textarea } from "@tilecast/studio/ui/textarea";
import { formToneBadgeProps } from "./formBadge";
import type { FormsT } from "./formSchema";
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
import { stateLabel, stateTone } from "./formStatus";

// RecordReview is the single record-detail component shared by the Responses tab and the central
// Approvals inbox. It renders a record's values against its immutable revision schema, its image
// attachments, submitter/status/metadata, comments and event history, and the exact transition
// controls the server authorized (availableTransitions) — never hardcoding which capabilities the
// viewer has. When the server marks the record editable it also allows editing values and display
// metadata. All actions include the current version and handle 409 by refreshing while preserving
// an unsent note.
export function RecordReview({
  form,
  recordId,
  csrf,
  onAfterTransition,
  onDirtyChange,
}: {
  form: FormDataSource;
  recordId: string;
  csrf: string;
  onAfterTransition?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const queryClient = useQueryClient();
  const detailQuery = useQuery({
    queryKey: ["form-record", form.id, recordId],
    queryFn: () => formsApi.getFormRecord(form.id, recordId),
  });

  if (detailQuery.isLoading)
    return <Spinner aria-label={t("review.loading")} />;
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{t("review.unavailable")}</AlertTitle>
        <AlertDescription>{t("review.unavailableBody")}</AlertDescription>
      </Alert>
    );
  }
  return (
    <RecordReviewBody
      key={detailQuery.data.id}
      form={form}
      detail={detailQuery.data}
      csrf={csrf}
      onDirtyChange={onDirtyChange}
      onChanged={() => {
        void queryClient.invalidateQueries({
          queryKey: ["form-record", form.id, recordId],
        });
        void queryClient.invalidateQueries({
          queryKey: ["form-records", form.id],
        });
        void queryClient.invalidateQueries({
          queryKey: ["data-source", form.id],
        });
        void queryClient.invalidateQueries({ queryKey: ["approvals"] });
        void queryClient.invalidateQueries({ queryKey: ["forms"] });
        onAfterTransition?.();
      }}
    />
  );
}

function RecordReviewBody({
  form,
  detail,
  csrf,
  onChanged,
  onDirtyChange,
}: {
  form: FormDataSource;
  detail: FormRecordDetail;
  csrf: string;
  onChanged: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const { t: commonT } = useTranslation("common");
  const { t: tErrors } = useTranslation("errors");
  const locale = useFormatLocale();
  const schema = detail.revision?.schema ??
    form.publishedRevision?.schema ?? { fields: [] };
  const [version, setVersion] = useState(detail.version);
  const [values, setValues] = useState<FormValues>(() =>
    recordValuesToForm(schema, detail.values),
  );
  const [images, setImages] = useState<Record<string, ImageFieldState>>(() =>
    imagesFromDetail(form.id, detail),
  );
  const [displayTitle, setDisplayTitle] = useState(detail.displayTitle);
  const [priority, setPriority] = useState(String(detail.priority));
  const [displayAt, setDisplayAt] = useState(
    rfc3339ToLocalDateTime(detail.displayAt ?? ""),
  );
  const [expiresAt, setExpiresAt] = useState(
    rfc3339ToLocalDateTime(detail.expiresAt ?? ""),
  );
  const [note, setNote] = useState("");
  const [pendingTransition, setPendingTransition] =
    useState<FormAvailableTransition | null>(null);
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const baseline = useRef(
    JSON.stringify({ values, displayTitle, priority, displayAt, expiresAt }),
  );

  // resyncFrom replaces all local edit state with a freshly fetched server record and resets the
  // dirty baseline. Used for 409 recovery so stale local values are never paired with a newer
  // server version; the caller preserves only the unsent transition note.
  function resyncFrom(fresh: FormRecordDetail) {
    const nextValues = recordValuesToForm(schema, fresh.values);
    const nextDisplayTitle = fresh.displayTitle;
    const nextPriority = String(fresh.priority);
    const nextDisplayAt = rfc3339ToLocalDateTime(fresh.displayAt ?? "");
    const nextExpiresAt = rfc3339ToLocalDateTime(fresh.expiresAt ?? "");
    setValues(nextValues);
    setDisplayTitle(nextDisplayTitle);
    setPriority(nextPriority);
    setDisplayAt(nextDisplayAt);
    setExpiresAt(nextExpiresAt);
    setImages(imagesFromDetail(form.id, fresh));
    setVersion(fresh.version);
    baseline.current = JSON.stringify({
      values: nextValues,
      displayTitle: nextDisplayTitle,
      priority: nextPriority,
      displayAt: nextDisplayAt,
      expiresAt: nextExpiresAt,
    });
  }

  async function recover() {
    try {
      const fresh = await formsApi.getFormRecord(form.id, detail.id);
      resyncFrom(fresh);
    } catch {
      // If the refetch also fails, the surrounding query invalidation will retry.
    }
    onChanged();
  }

  const canEdit = detail.canEdit;
  const canComment = detail.canComment;
  const dirty =
    JSON.stringify({ values, displayTitle, priority, displayAt, expiresAt }) !==
    baseline.current;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  async function saveEdits(): Promise<number> {
    const payload = formValuesToPayload(schema, values);
    const updated = await formsApi.updateFormRecord(
      form.id,
      detail.id,
      {
        values: payload,
        displayTitle,
        priority: priority === "" ? 0 : Number(priority),
        displayAt: displayAt ? localDateTimeToRfc3339(displayAt) : null,
        expiresAt: expiresAt ? localDateTimeToRfc3339(expiresAt) : null,
        version,
      },
      csrf,
    );
    setVersion(updated.version);
    // The title can follow the answers. Sending the old one again would fix it.
    setDisplayTitle(updated.displayTitle);
    baseline.current = JSON.stringify({
      values,
      displayTitle: updated.displayTitle,
      priority,
      displayAt,
      expiresAt,
    });
    onChanged();
    return updated.version;
  }

  async function handleSave() {
    setError("");
    setBusy(true);
    try {
      await saveEdits();
      toast.add({ title: t("toasts.submissionUpdated"), type: "success" });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await recover();
      }
      setError(conflictMessage(err, tErrors));
    } finally {
      setBusy(false);
    }
  }

  async function runTransition(
    transition: FormAvailableTransition,
    noteText: string,
  ) {
    setError("");
    if (transition.requiresNote && noteText.trim() === "") {
      setError(
        t("review.noteRequired", { label: transition.label.toLowerCase() }),
      );
      return;
    }
    setBusy(true);
    try {
      // Persist any unsaved value/metadata edits first so the transition acts on the latest data.
      let currentVersion = version;
      if (canEdit && dirty) currentVersion = await saveEdits();
      const record = await formsApi.transitionFormRecord(
        form.id,
        detail.id,
        {
          toState: transition.to,
          note: noteText.trim() || undefined,
          version: currentVersion,
        },
        csrf,
      );
      setVersion(record.version);
      setNote("");
      setPendingTransition(null);
      toast.add({
        title: t("review.decisionRecorded"),
        type: "success",
      });
      onChanged();
    } catch (err) {
      // On a conflict, fully refresh from the server (values, metadata, images, state, version) and
      // reset the edit baseline, preserving only the unsent note, so stale local state is never
      // paired with a newer server version.
      if (err instanceof ApiError && err.status === 409) {
        await recover();
        setError(t("review.refreshedConflict"));
      } else {
        setError(
          err instanceof Error
            ? apiErrorMessage(err)
            : t("review.applyFallback"),
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function addComment() {
    if (comment.trim() === "") return;
    setBusy(true);
    setError("");
    try {
      await formsApi.addFormRecordComment(
        form.id,
        detail.id,
        comment.trim(),
        csrf,
      );
      setComment("");
      toast.add({ title: t("toasts.commentAdded"), type: "success" });
      onChanged();
    } catch (err) {
      setError(
        err instanceof Error
          ? apiErrorMessage(err)
          : t("review.commentFallback"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleImageSelect(fieldKey: string, file: File) {
    setImages((current) => ({ ...current, [fieldKey]: { uploading: true } }));
    try {
      const updated = await formsApi.uploadFormRecordAttachment(
        form.id,
        detail.id,
        file,
        fieldKey,
        version,
        csrf,
      );
      setImages(imagesFromDetail(form.id, updated));
      setValues((current) => ({
        ...current,
        [fieldKey]: coerceScalar(updated.values[fieldKey]),
      }));
      setVersion(updated.version);
      toast.add({ title: t("toasts.attachmentUploaded"), type: "success" });
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) await recover();
      setImages((current) => ({
        ...current,
        [fieldKey]: { error: conflictMessage(err, tErrors) },
      }));
    }
  }

  async function handleImageRemove(fieldKey: string) {
    const attachmentId = images[fieldKey]?.attachmentId;
    if (!attachmentId) return;
    try {
      const updated = await formsApi.removeFormRecordAttachment(
        form.id,
        detail.id,
        attachmentId,
        version,
        csrf,
      );
      setImages(imagesFromDetail(form.id, updated));
      setValues((current) => ({ ...current, [fieldKey]: "" }));
      setVersion(updated.version);
      toast.add({ title: t("toasts.attachmentRemoved"), type: "success" });
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) await recover();
      setImages((current) => ({
        ...current,
        [fieldKey]: {
          ...current[fieldKey],
          error: conflictMessage(err, tErrors),
        },
      }));
    }
  }

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid gap-0.5">
          <h2 className="text-xl font-semibold tracking-tight">
            {detail.displayTitle || t("review.untitled")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("review.submittedBy", {
              name: detail.submitterName || t("review.unknownSubmitter"),
            })}{" "}
            · {new Date(detail.createdAt).toLocaleString(locale)}
            {detail.revision && (
              <>
                {" "}
                {t("review.revision", {
                  number: detail.revision.revisionNumber,
                })}
              </>
            )}
          </p>
        </div>
        <Badge {...formToneBadgeProps(stateTone(form.workflow, detail.state))}>
          {stateLabel(form.workflow, detail.state)}
        </Badge>
      </header>

      {error && (
        <Alert variant="destructive">
          <AlertTitle>{t("review.actionFailed")}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <FormRenderer
        schema={schema}
        values={values}
        readOnly={!canEdit}
        onChange={
          canEdit
            ? (key, value) =>
                setValues((current) => ({ ...current, [key]: value }))
            : undefined
        }
        imageHandlers={{
          state: (fieldKey) => images[fieldKey],
          onSelect: (fieldKey, file) => void handleImageSelect(fieldKey, file),
          onRemove: (fieldKey) => void handleImageRemove(fieldKey),
        }}
      />

      <section
        className="grid gap-3 rounded-xl border border-border p-4"
        aria-label={t("review.displaySection")}
      >
        <h3 className="text-base font-semibold">{t("review.displayTitle")}</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="record-review-title">
              {t("review.titleLabel")}
            </FieldLabel>
            <Input
              id="record-review-title"
              value={displayTitle}
              disabled={!canEdit}
              onChange={(event) => setDisplayTitle(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="record-review-priority">
              {t("review.priorityLabel")}
            </FieldLabel>
            <Input
              id="record-review-priority"
              type="number"
              value={priority}
              disabled={!canEdit}
              onChange={(event) => setPriority(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="record-review-display-at-date">
              {t("review.fromLabel")}
            </FieldLabel>
            <DateTimeInput
              id="record-review-display-at"
              aria-label={t("review.fromLabel")}
              timeLabel={t("review.displayTime")}
              value={displayAt}
              disabled={!canEdit}
              onChange={setDisplayAt}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="record-review-expires-at-date">
              {t("review.expiresLabel")}
            </FieldLabel>
            <DateTimeInput
              id="record-review-expires-at"
              aria-label={t("review.expiresLabel")}
              timeLabel={t("review.expiryTime")}
              value={expiresAt}
              min={displayAt}
              disabled={!canEdit}
              onChange={setExpiresAt}
            />
          </Field>
        </div>
        {canEdit && (
          <Button
            variant="secondary"
            disabled={busy || !dirty}
            aria-busy={busy || undefined}
            onClick={() => void handleSave()}
          >
            {busy && <Spinner aria-hidden="true" />}
            {commonT("actions.saveChanges")}
          </Button>
        )}
      </section>

      {detail.availableTransitions.length > 0 && (
        <section
          className="grid gap-3 rounded-xl border border-border p-4"
          aria-label={t("review.decisionSection")}
        >
          <h3 className="text-base font-semibold">
            {t("review.decisionSection")}
          </h3>
          <div className="flex flex-wrap gap-2">
            {detail.availableTransitions.map((transition) => (
              <Button
                key={`${transition.to}`}
                variant={transition.requiresNote ? "secondary" : "default"}
                disabled={busy}
                onClick={() => {
                  if (transition.requiresNote) {
                    setPendingTransition(transition);
                  } else {
                    void runTransition(transition, note);
                  }
                }}
              >
                {transition.label}
              </Button>
            ))}
          </div>
        </section>
      )}

      <Dialog
        open={pendingTransition !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingTransition(null);
            setNote("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {pendingTransition
                ? t("review.decisionTitle", {
                    label: pendingTransition.label,
                  })
                : t("review.decisionFallback")}
            </DialogTitle>
            <DialogDescription>
              {pendingTransition
                ? t("review.noteRequired", {
                    label: pendingTransition.label.toLowerCase(),
                  })
                : ""}
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="record-review-note">
              {t("review.noteLabel")}
            </FieldLabel>
            <Textarea
              id="record-review-note"
              rows={3}
              value={note}
              aria-label={t("review.noteLabel")}
              placeholder={t("review.notePlaceholder")}
              onChange={(event) => setNote(event.target.value)}
            />
            <FieldDescription>{t("review.noteHint")}</FieldDescription>
          </Field>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setPendingTransition(null);
                setNote("");
              }}
            >
              {commonT("actions.cancel")}
            </Button>
            <Button
              disabled={busy || note.trim() === ""}
              onClick={() => {
                if (pendingTransition)
                  void runTransition(pendingTransition, note);
              }}
            >
              {pendingTransition?.label ?? commonT("actions.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <section
        className="grid gap-3 rounded-xl border border-border p-4"
        aria-label={t("review.commentsSection")}
      >
        <h3 className="text-base font-semibold">
          {t("review.commentsSection")}
        </h3>
        {detail.comments.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("review.noComments")}
          </p>
        ) : (
          <ul className="grid gap-3">
            {detail.comments.map((entry) => (
              <li key={entry.id} className="grid gap-2">
                <div className="flex items-center gap-2">
                  <Avatar size="sm" aria-hidden="true">
                    <AvatarFallback>
                      {nameInitials(entry.authorName)}
                    </AvatarFallback>
                  </Avatar>
                  <strong className="text-sm">{entry.authorName}</strong>
                  <time
                    dateTime={entry.createdAt}
                    className="text-xs text-muted-foreground"
                  >
                    {new Date(entry.createdAt).toLocaleString(locale)}
                  </time>
                </div>
                <Bubble variant="secondary">
                  <BubbleContent className="whitespace-pre-wrap">
                    {entry.body}
                  </BubbleContent>
                </Bubble>
              </li>
            ))}
          </ul>
        )}
        {canComment && (
          <div className="grid gap-2">
            <Textarea
              rows={2}
              value={comment}
              placeholder={t("review.addComment")}
              aria-label={t("review.addComment")}
              onChange={(event) => setComment(event.target.value)}
            />
            <Button
              variant="secondary"
              disabled={busy || comment.trim() === ""}
              onClick={() => void addComment()}
            >
              {t("review.commentButton")}
            </Button>
          </div>
        )}
      </section>

      <section
        className="grid gap-3 rounded-xl border border-border p-4"
        aria-label={t("review.historySection")}
      >
        <h3 className="text-base font-semibold">
          {t("review.historySection")}
        </h3>
        <ul className="grid gap-1 text-sm">
          {detail.events.map((event) => (
            <li
              key={event.id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span>{describeEvent(event, t)}</span>
              <span className="text-xs text-muted-foreground">
                {new Date(event.createdAt).toLocaleString(locale)}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function nameInitials(name: string) {
  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0]?.toLocaleUpperCase() ?? "")
    .join("");
  return initials || "?";
}

function describeEvent(
  event: FormRecordDetail["events"][number],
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
      const from = event.fromState ?? "?";
      const to = event.toState ?? "?";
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

function imagesFromDetail(
  formId: string,
  detail: FormRecordDetail,
): Record<string, ImageFieldState> {
  const result: Record<string, ImageFieldState> = {};
  for (const attachment of detail.attachments) {
    result[attachment.fieldKey] = {
      attachmentId: attachment.id,
      contentUrl: formsApi.formAttachmentContentUrl(
        formId,
        detail.id,
        attachment.id,
      ),
    };
  }
  return result;
}

function messageOf(error: unknown, t: TFunction<"errors">): string {
  return error instanceof Error
    ? apiErrorMessage(error)
    : t("fallback.somethingWentWrong");
}

function conflictMessage(error: unknown, t: TFunction<"errors">): string {
  if (error instanceof ApiError && error.status === 409) {
    return "This submission changed elsewhere. Reload to see the latest version, then try again.";
  }
  return messageOf(error, t);
}
