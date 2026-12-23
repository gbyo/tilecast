import { useId } from "react";
import { ArrowRight, ListChecks } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  apiErrorMessage,
  toast,
  useConfirm,
  useFormatLocale,
  usePluginTranslation,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { buttonVariants } from "@tilecast/studio/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@tilecast/studio/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@tilecast/studio/ui/field";
import { RadioGroup, RadioGroupItem } from "@tilecast/studio/ui/radio-group";
import { Switch } from "@tilecast/studio/ui/switch";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type { FormDataSource } from "../types";
import { hasCapability } from "./capabilities";
import { formQueryKey } from "./useFormDraft";
import {
  pathToScreens,
  reviewChoice,
  waitingCount,
  withReviewChoice,
  type ReviewChoice,
} from "./workflowModel";

const NAMES_SHOWN = 3;

/** Refreshes what follows from a form's workflow. */
export function useWorkflowSaved() {
  const queryClient = useQueryClient();
  return (updated: FormDataSource) => {
    queryClient.setQueryData(formQueryKey(updated.id), updated);
    for (const queryKey of [
      ["form-records", updated.id],
      ["form-outputs", updated.id],
      ["approvals"],
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
}

/** One choice for how the form is reviewed. A change applies at once. */
export function ReviewSettings({
  form,
  csrf,
}: {
  form: FormDataSource;
  csrf: string;
}) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const saved = useWorkflowSaved();
  const { confirm, dialog } = useConfirm();
  const choice = reviewChoice(form.workflow);
  const waiting = waitingCount(form.workflow);

  const save = useMutation({
    mutationFn: (next: ReviewChoice) =>
      formsApi.configureFormWorkflow(
        form.id,
        withReviewChoice(
          form.workflow,
          next,
          t("settings.review.requestChangesLabel"),
        ),
        csrf,
      ),
    onSuccess: (updated) => {
      saved(updated);
      toast.add({ title: t("settings.review.saved"), type: "success" });
    },
  });
  // The control shows the new choice while it is saved.
  const shown = save.isPending ? save.variables : choice;

  const changeMode = async (mode: ReviewChoice["mode"]) => {
    if (!choice || mode === choice.mode) return;
    if (mode === "direct") {
      const ok = await confirm({
        title: t("settings.review.directTitle"),
        body: [
          t("settings.review.directBody"),
          ...(form.everyoneCanSubmit
            ? [t("settings.review.directEveryone")]
            : []),
          ...(waiting > 0
            ? [t("settings.review.directWaiting", { count: waiting })]
            : []),
        ].join(" "),
        action: t("settings.review.directAction"),
      });
      if (!ok) return;
    }
    save.mutate({ ...choice, mode });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-title`}>{t("settings.review.title")}</h2>
        </CardTitle>
        <CardDescription>{t("settings.review.description")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {save.isError && (
          <Alert variant="destructive">
            <AlertTitle>{t("settings.review.error")}</AlertTitle>
            <AlertDescription>{apiErrorMessage(save.error)}</AlertDescription>
          </Alert>
        )}
        {shown ? (
          <>
            <RadioGroup
              aria-labelledby={`${id}-title`}
              value={shown.mode}
              disabled={save.isPending}
              onValueChange={(mode) =>
                void changeMode(mode as ReviewChoice["mode"])
              }
            >
              {(["approval", "direct"] as const).map((mode) => (
                <FieldLabel key={mode} htmlFor={`${id}-${mode}`}>
                  <Field orientation="horizontal">
                    <FieldContent>
                      <FieldTitle>{t(`settings.review.${mode}`)}</FieldTitle>
                      <FieldDescription id={`${id}-${mode}-hint`}>
                        {t(`settings.review.${mode}Hint`)}
                      </FieldDescription>
                    </FieldContent>
                    <RadioGroupItem
                      id={`${id}-${mode}`}
                      value={mode}
                      aria-label={t(`settings.review.${mode}`)}
                      aria-describedby={`${id}-${mode}-hint`}
                    />
                  </Field>
                </FieldLabel>
              ))}
            </RadioGroup>
            {shown.mode === "approval" ? (
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel htmlFor={`${id}-changes`}>
                    {t("settings.review.requestChanges")}
                  </FieldLabel>
                  <FieldDescription id={`${id}-changes-hint`}>
                    {t("settings.review.requestChangesHint")}
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id={`${id}-changes`}
                  aria-describedby={`${id}-changes-hint`}
                  checked={shown.requestChanges}
                  disabled={save.isPending}
                  onCheckedChange={(requestChanges) =>
                    save.mutate({ ...shown, requestChanges })
                  }
                />
              </Field>
            ) : (
              waiting > 0 && (
                <p className="text-sm">
                  {t("settings.review.waiting", { count: waiting })}{" "}
                  <Link className="text-link" to="?tab=responses">
                    {t("settings.review.openWaiting")}
                  </Link>
                </p>
              )
            )}
          </>
        ) : (
          <CustomSteps form={form} />
        )}
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-3">
        <Approvers form={form} />
        <Link
          className={buttonVariants({ variant: "outline", size: "sm" })}
          to="?tab=settings&steps=edit"
        >
          <ListChecks data-icon="inline-start" aria-hidden="true" />
          {t("settings.review.customize")}
        </Link>
      </CardFooter>
      {dialog}
    </Card>
  );
}

function CustomSteps({ form }: { form: FormDataSource }) {
  const { t } = usePluginTranslation("forms", en);
  const path = pathToScreens(form.workflow);
  return (
    <div className="grid gap-2">
      <p className="font-medium">{t("settings.review.custom")}</p>
      {path.length > 0 && (
        <ol
          aria-label={t("settings.review.path")}
          className="flex list-none flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground"
        >
          {path.map((label, index) => (
            <li key={index} className="flex items-center gap-2 wrap-anywhere">
              {index > 0 && (
                <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              {label}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Approvers({ form }: { form: FormDataSource }) {
  const { t } = usePluginTranslation("forms", en);
  const locale = useFormatLocale();
  // The People section below shows this query's loading and error states.
  const { data } = useQuery({
    queryKey: ["form-access", form.id],
    queryFn: () => formsApi.listFormAccess(form.id),
  });
  const approvers = (data ?? []).filter((entry) =>
    hasCapability(entry.capabilities, "approve"),
  );
  if (approvers.length === 0) return <span />;
  const names = approvers
    .slice(0, NAMES_SHOWN)
    .map(({ name, username }) => name || username);
  const others = approvers.length - names.length;
  if (others > 0) names.push(t("settings.review.others", { count: others }));
  return (
    <div className="min-w-0">
      <p className="font-medium">
        {t("settings.review.approvers", { count: approvers.length })}
      </p>
      <p className="text-muted-foreground wrap-anywhere">
        {new Intl.ListFormat(locale).format(names)}
      </p>
    </div>
  );
}
