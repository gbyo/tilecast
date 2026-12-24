import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast, usePluginTranslation } from "@tilecast/studio";
import { Alert, AlertDescription } from "@tilecast/studio/ui/alert";
import { Button, buttonVariants } from "@tilecast/studio/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tilecast/studio/ui/dialog";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type { FormDataSource } from "../types";
import { FormDialogFrame } from "./FormDialogs";
import { FormLink, FormQr } from "./FormLink";
import { AudienceChoice } from "./SubmitSettings";
import { formQueryKey } from "./useFormDraft";
import { submitsToScreens } from "./workflowModel";

/**
 * The first time, it asks who can submit and then shows where. After that it
 * only confirms. Mount with a new key to start from the form as it is then.
 */
export function PublishDialog({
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
  const id = useId();
  const queryClient = useQueryClient();
  // Publishing gives the form a revision while the dialog is still open.
  const [again] = useState(Boolean(form?.publishedRevision));
  const [everyone, setEveryone] = useState(Boolean(form?.everyoneCanSubmit));
  const publish = useMutation({
    mutationFn: async () => {
      let saved = await flush();
      if (!again && Boolean(saved.everyoneCanSubmit) !== everyone) {
        const { everyoneCanSubmit } = await formsApi.updateFormAudience(
          saved.id,
          { everyoneCanSubmit: everyone },
          csrf,
        );
        saved = { ...saved, everyoneCanSubmit };
        // The Server has it even if publishing fails, so a retry compares
        // with it.
        queryClient.setQueryData<FormDataSource>(
          formQueryKey(saved.id),
          (current) => current && { ...current, everyoneCanSubmit },
        );
      }
      const revision = await formsApi.publishForm(saved.id, csrf);
      return { ...saved, publishedRevision: revision };
    },
    onSuccess: (published) => {
      const key = formQueryKey(published.id);
      queryClient.setQueryData<FormDataSource>(
        key,
        (current) =>
          current && {
            ...current,
            everyoneCanSubmit: published.everyoneCanSubmit,
            publishedRevision: published.publishedRevision,
          },
      );
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ["forms"] });
      void queryClient.invalidateQueries({
        queryKey: ["data-source", published.id],
      });
      if (!again) return;
      toast.add({ title: t("toasts.published"), type: "success" });
      onClose();
    },
  });

  if (!again && publish.data) {
    return (
      <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("builder.publishedTitle")}</DialogTitle>
            <DialogDescription>
              {t(
                everyone
                  ? "builder.publishedEveryone"
                  : "builder.publishedChosen",
              )}
            </DialogDescription>
          </DialogHeader>
          <FormLink formId={publish.data.id} />
          <FormQr formId={publish.data.id} />
          <DialogFooter>
            {!everyone && (
              <Link
                className={buttonVariants({ variant: "outline" })}
                to={`/plugins/forms/${publish.data.id}?tab=settings`}
                onClick={onClose}
              >
                {t("builder.addPeople")}
              </Link>
            )}
            <Button type="button" onClick={onClose}>
              {t("settings.steps.done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <FormDialogFrame
      open={open}
      onClose={onClose}
      title={t(again ? "builder.publishAgainTitle" : "builder.publishTitle")}
      description={t(
        again ? "builder.publishAgainBody" : "settings.submit.description",
      )}
      action={t("builder.publish")}
      errorTitle={t("builder.publishFallback")}
      error={publish.error}
      pending={publish.isPending}
      onSubmit={() => publish.mutate()}
    >
      {!again && (
        <div className="grid gap-3">
          <p id={`${id}-who`} className="text-sm font-medium">
            {t("settings.submit.title")}
          </p>
          <AudienceChoice
            labelledBy={`${id}-who`}
            everyone={everyone}
            disabled={publish.isPending}
            onChange={setEveryone}
          />
          {everyone && form && submitsToScreens(form.workflow) && (
            <Alert>
              <AlertDescription>
                {t("settings.submit.noReview")}
              </AlertDescription>
            </Alert>
          )}
        </div>
      )}
    </FormDialogFrame>
  );
}
