import { useId } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  apiErrorMessage,
  toast,
  useConfirm,
  usePluginTranslation,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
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
import type { FormAudienceInput, FormDataSource } from "../types";
import { FormLink } from "./FormLink";
import { useWorkflowSaved } from "./ReviewSettings";
import { submitsToScreens } from "./workflowModel";

export function AudienceChoice({
  everyone,
  disabled,
  labelledBy,
  onChange,
}: {
  everyone: boolean;
  disabled: boolean;
  labelledBy: string;
  onChange: (everyone: boolean) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      value={everyone ? "everyone" : "chosen"}
      disabled={disabled}
      onValueChange={(value) => onChange(value === "everyone")}
    >
      {(["everyone", "chosen"] as const).map((value) => (
        <FieldLabel key={value} htmlFor={`${id}-${value}`}>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>{t(`settings.submit.${value}`)}</FieldTitle>
              <FieldDescription id={`${id}-${value}-hint`}>
                {t(`settings.submit.${value}Hint`)}
              </FieldDescription>
            </FieldContent>
            <RadioGroupItem
              id={`${id}-${value}`}
              value={value}
              aria-label={t(`settings.submit.${value}`)}
              aria-describedby={`${id}-${value}-hint`}
            />
          </Field>
        </FieldLabel>
      ))}
    </RadioGroup>
  );
}

/** Who can submit the form, how often, and where. A change applies at once. */
export function SubmitSettings({
  form,
  csrf,
}: {
  form: FormDataSource;
  csrf: string;
}) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const { confirm, dialog } = useConfirm();
  const saved = useWorkflowSaved();
  const save = useMutation({
    mutationFn: (input: FormAudienceInput) =>
      formsApi.updateFormAudience(form.id, input, csrf),
    onSuccess: (updated) => {
      saved(updated);
      toast.add({ title: t("settings.submit.saved"), type: "success" });
    },
  });

  // While a change saves, the controls show what was chosen.
  const shown = { ...form, ...(save.isPending ? save.variables : {}) };

  const change = async (everyoneCanSubmit: boolean) => {
    if (everyoneCanSubmit && submitsToScreens(form.workflow)) {
      const ok = await confirm({
        title: t("settings.submit.confirmTitle"),
        body: t("settings.submit.noReview"),
        action: t("settings.submit.confirmAction"),
      });
      if (!ok) return;
    }
    save.mutate({ everyoneCanSubmit });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-title`}>{t("settings.submit.title")}</h2>
        </CardTitle>
        <CardDescription>{t("settings.submit.description")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {save.isError && (
          <Alert variant="destructive">
            <AlertTitle>{t("settings.submit.error")}</AlertTitle>
            <AlertDescription>{apiErrorMessage(save.error)}</AlertDescription>
          </Alert>
        )}
        <AudienceChoice
          labelledBy={`${id}-title`}
          everyone={Boolean(shown.everyoneCanSubmit)}
          disabled={save.isPending}
          onChange={(everyone) => void change(everyone)}
        />
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={`${id}-once`}>
              {t("settings.submit.once")}
            </FieldLabel>
            <FieldDescription id={`${id}-once-hint`}>
              {t("settings.submit.onceHint")}
            </FieldDescription>
          </FieldContent>
          <Switch
            id={`${id}-once`}
            aria-describedby={`${id}-once-hint`}
            checked={Boolean(shown.oneResponsePerPerson)}
            disabled={save.isPending}
            onCheckedChange={(oneResponsePerPerson) =>
              save.mutate({ oneResponsePerPerson })
            }
          />
        </Field>
        {form.publishedRevision ? (
          <FormLink formId={form.id} withQr />
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("settings.submit.unpublished")}
          </p>
        )}
      </CardContent>
      {dialog}
    </Card>
  );
}
