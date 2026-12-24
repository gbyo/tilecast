import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Eye } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";
import {
  ActionMenuButton,
  toast,
  useNavigationWarning,
  usePluginTranslation,
  useStudioSession,
  type StudioActionGroup,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Badge } from "@tilecast/studio/ui/badge";
import { Button } from "@tilecast/studio/ui/button";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type { FormDataSource, FormSchema, FormView } from "../types";
import { FormCanvas } from "./FormCanvas";
import {
  DeleteFormDialog,
  DuplicateFormDialog,
  FormDialogFrame,
  RenameFormDialog,
  type FormDialog,
} from "./FormDialogs";
import { FormPreviewDialog } from "./FormPreviewDialog";
import { FormTabs } from "./FormTabs";
import { isPresentationControl, publishedOutputKeys } from "./formSchema";
import { toSchema } from "./questionModel";
import {
  formQueryKey,
  useFormDraft,
  type FormDraftController,
} from "./useFormDraft";

/** A form its manager edits. Without `form`, a new one that is not saved. */
export function FormEditor({
  form,
  starter = { fields: [] },
  onCreated,
}: {
  form?: FormDataSource;
  starter?: FormSchema;
  onCreated?: (form: FormDataSource) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const csrf = useStudioSession().csrfToken;
  const controller = useFormDraft({ form, starter, csrf, onCreated });
  const [activeId, setActiveId] = useState<string | null>(null);
  const published = useMemo(() => publishedOutputKeys(form), [form]);
  const viewKeys = useMemo(
    () => new Set((form?.views ?? []).flatMap(keysOfView)),
    [form],
  );
  const viewValues = useMemo(() => valuesOfViews(form?.views ?? []), [form]);

  return (
    <section className="mx-auto flex min-h-full w-full max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6">
      {/* The draft can fail to save while another tab is open. */}
      {controller.stuck && <LeaveGuard isDiscarded={controller.isDiscarded} />}
      <EditorHeader
        form={form}
        csrf={csrf}
        controller={controller}
        onProblem={setActiveId}
      />
      <FormTabs
        form={form}
        csrf={csrf}
        questions={
          <>
            {controller.error && (
              <Alert variant="destructive">
                <AlertTitle>{t("builder.draftError")}</AlertTitle>
                <AlertDescription className="grid justify-items-start gap-2">
                  {controller.error}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={controller.saving}
                    onClick={() =>
                      void controller.flush().catch(() => undefined)
                    }
                  >
                    {t("builder.retrySave")}
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            <FormCanvas
              draft={controller.draft}
              edit={controller.edit}
              problems={controller.problems}
              published={published}
              viewKeys={viewKeys}
              viewValues={viewValues}
              activeId={activeId}
              onActivate={setActiveId}
            />
          </>
        }
      />
    </section>
  );
}

function keysOfView(view: FormView): string[] {
  return [
    ...view.outputFields,
    ...view.fieldFilters.map((filter) => filter.field),
    ...view.sort.map((sort) => sort.field),
    view.timeFilter.startField ?? "",
    view.timeFilter.endField ?? "",
  ];
}

/** The answers that saved views filter by, by question key. */
function valuesOfViews(views: FormView[]): Map<string, Set<string>> {
  const values = new Map<string, Set<string>>();
  for (const { field, value } of views.flatMap((view) => view.fieldFilters)) {
    values.set(field, (values.get(field) ?? new Set()).add(value));
  }
  return values;
}

/**
 * Asks before leaving the form with edits that cannot be saved as they are.
 * They stay when the author only opens another tab.
 */
function LeaveGuard({ isDiscarded }: { isDiscarded: () => boolean }) {
  const { t } = usePluginTranslation("forms", en);
  return useNavigationWarning({
    dirty: true,
    title: t("builder.leave.title"),
    body: t("builder.leave.body"),
    shouldBlock: (current, next) =>
      !isDiscarded() && current.pathname !== next.pathname,
  });
}

function EditorHeader({
  form,
  csrf,
  controller,
  onProblem,
}: {
  form?: FormDataSource;
  csrf: string;
  controller: FormDraftController;
  onProblem: (questionId: string) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const session = useStudioSession();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [dialog, setDialog] = useState<
    FormDialog | "preview" | "publish" | null
  >(null);
  // A dialog that opens again starts from the form as it is then.
  const [dialogRun, setDialogRun] = useState(0);
  const open = (next: typeof dialog) => {
    setDialogRun((run) => run + 1);
    setDialog(next);
  };
  const close = () => setDialog(null);

  const { draft, problems, dirty, saving, error, stuck, unpublished } =
    controller;
  const hasQuestions = draft.questions.some(
    (question) => !isPresentationControl(question.control),
  );
  const state = !form?.publishedRevision
    ? t("plugin.draft")
    : unpublished
      ? t("builder.state.changed")
      : t("builder.state.published");
  const saveStatus =
    error || stuck
      ? t("builder.status.saveFailed")
      : saving || (form && dirty)
        ? t("builder.status.saving")
        : form
          ? t("builder.status.saved")
          : "";

  const onQuestions =
    !searchParams.has("record") &&
    (searchParams.get("tab") ?? "form") === "form";
  const requestPublish = () => {
    const [firstProblem] = problems.keys();
    if (!firstProblem) {
      open("publish");
      return;
    }
    if (!onQuestions) {
      setSearchParams({ tab: "form" }, { replace: true });
    }
    onProblem(firstProblem);
  };

  const actions: StudioActionGroup[] = [
    {
      actions: [
        {
          id: "rename",
          label: t("detail.editDetails"),
          icon: "rename",
          onSelect: () => open("rename"),
        },
        ...(session.can("datasource.manage")
          ? [
              {
                id: "duplicate",
                label: t("actions.duplicate"),
                icon: "duplicate",
                onSelect: () => open("duplicate"),
              },
            ]
          : []),
      ],
    },
    {
      actions: [
        {
          id: "delete",
          label: t("actions.delete"),
          icon: "delete",
          role: "destructive",
          onSelect: () => open("delete"),
        },
      ],
    },
  ];
  // Edits can rename the form before they are saved.
  const named = form && { ...form, name: controller.name };

  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="min-w-0 text-xl font-semibold tracking-tight wrap-anywhere">
          {controller.name}
        </h1>
        <Badge variant="secondary">{state}</Badge>
        <span role="status" className="text-sm text-muted-foreground">
          {saveStatus}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* The Views tab has a preview of its own. */}
        {onQuestions && (
          <Button variant="outline" onClick={() => open("preview")}>
            <Eye data-icon="inline-start" aria-hidden="true" />
            {t("builder.preview.open")}
          </Button>
        )}
        <Button
          disabled={!hasQuestions || !unpublished}
          onClick={requestPublish}
        >
          {t("builder.publish")}
        </Button>
        {named && (
          <ActionMenuButton
            label={t("actions.menu", { name: named.name })}
            actions={actions}
          />
        )}
      </div>

      <FormPreviewDialog
        key={`preview-${dialogRun}`}
        schema={toSchema(draft, t)}
        open={dialog === "preview"}
        onClose={close}
      />
      <PublishDialog
        form={form}
        csrf={csrf}
        flush={controller.flush}
        open={dialog === "publish"}
        onClose={close}
      />
      {named && (
        <>
          <RenameFormDialog
            key={`rename-${dialogRun}`}
            form={named}
            csrf={csrf}
            before={controller.flush}
            open={dialog === "rename"}
            onClose={close}
          />
          <DuplicateFormDialog
            key={`duplicate-${dialogRun}`}
            form={named}
            csrf={csrf}
            before={controller.flush}
            open={dialog === "duplicate"}
            onClose={close}
            onDuplicated={(copy) => {
              toast.add({
                title: t("actions.duplicated", { name: copy.name }),
                type: "success",
              });
              void navigate(`/plugins/forms/${copy.id}`);
            }}
          />
          <DeleteFormDialog
            form={named}
            csrf={csrf}
            open={dialog === "delete"}
            onClose={close}
            onDeleted={() => {
              controller.discard();
              toast.add({
                title: t("actions.deleted", { name: named.name }),
                type: "success",
              });
              void navigate("/plugins/forms", { replace: true });
            }}
          />
        </>
      )}
    </header>
  );
}

function PublishDialog({
  form,
  csrf,
  flush,
  open,
  onClose,
}: {
  form?: FormDataSource;
  csrf: string;
  flush: () => Promise<FormDataSource>;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const queryClient = useQueryClient();
  const publish = useMutation({
    mutationFn: async () => {
      const saved = await flush();
      const revision = await formsApi.publishForm(saved.id, csrf);
      return { id: saved.id, revision };
    },
    onSuccess: ({ id, revision }) => {
      queryClient.setQueryData<FormDataSource>(
        formQueryKey(id),
        (current) => current && { ...current, publishedRevision: revision },
      );
      void queryClient.invalidateQueries({ queryKey: formQueryKey(id) });
      void queryClient.invalidateQueries({ queryKey: ["forms"] });
      void queryClient.invalidateQueries({ queryKey: ["data-source", id] });
      toast.add({ title: t("toasts.published"), type: "success" });
      onClose();
    },
  });
  const again = Boolean(form?.publishedRevision);
  return (
    <FormDialogFrame
      open={open}
      onClose={() => {
        publish.reset();
        onClose();
      }}
      title={t(again ? "builder.publishAgainTitle" : "builder.publishTitle")}
      description={t(
        again ? "builder.publishAgainBody" : "builder.publishBody",
      )}
      action={t("builder.publish")}
      errorTitle={t("builder.publishFallback")}
      error={publish.error}
      pending={publish.isPending}
      onSubmit={() => publish.mutate()}
    />
  );
}
