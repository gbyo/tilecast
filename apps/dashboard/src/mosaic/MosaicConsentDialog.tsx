import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ShieldCheckIcon } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/auth/AuthProvider";
import { ApiError } from "@/api/errors";
import {
  saveMosaicPreferences,
  type MosaicCategories,
  type MosaicDecision,
  type MosaicStatus,
} from "@/api/domains/mosaic";
import { mosaicKeys } from "@/data/mosaic";
import { apiErrorMessage } from "@/i18n";
import { MosaicCategoryFields } from "./MosaicCategoryFields";
import { MosaicReportPreview } from "./MosaicReportPreview";
import { MosaicMark } from "./MosaicMark";
import { Spinner } from "@/components/ui/spinner";

/**
 * The Mosaic consent dialog. The checked boxes are a recommendation only:
 * nothing is stored and nothing is sent until the administrator chooses
 * Continue or Don't share. Closing the dialog leaves Mosaic pending.
 */
export function MosaicConsentDialog({
  status,
  open,
  onOpenChange,
}: {
  status: MosaicStatus;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("settings");
  const auth = useAuth();
  const client = useQueryClient();
  const initial =
    status.consent === "enabled" ? status.categories : status.recommended;
  const [draft, setDraft] = useState(() => ({
    categories: initial,
    revision: status.revision,
  }));
  const categories = draft.categories;
  const setCategories = (next: MosaicCategories) =>
    setDraft((previous) => ({ ...previous, categories: next }));
  useEffect(() => {
    if (open) setDraft({ categories: initial, revision: status.revision });
    // Reset only when the dialog opens; edits must survive refetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = useMutation({
    mutationFn: (decision: MosaicDecision) =>
      saveMosaicPreferences(
        { revision: draft.revision, decision, categories },
        auth.status?.csrfToken ?? "",
      ),
    onSuccess: (next) => {
      client.setQueryData(mosaicKeys.status, next);
      void client.invalidateQueries({ queryKey: mosaicKeys.all });
      toast.add({
        title:
          next.consent === "enabled"
            ? t("mosaic.dialog.savedSharing")
            : t("mosaic.dialog.savedDeclined"),
        type: "success",
      });
      onOpenChange(false);
    },
    onError: (error) => {
      if (
        error instanceof ApiError &&
        error.code === "mosaic_preferences_changed"
      ) {
        // Someone else decided first. Show their decision instead of
        // overwriting it.
        void client.invalidateQueries({ queryKey: mosaicKeys.all });
        toast.add({ title: t("mosaic.dialog.conflict"), type: "info" });
        onOpenChange(false);
      }
    },
  });
  const conflict =
    save.error instanceof ApiError &&
    save.error.code === "mosaic_preferences_changed";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] max-w-lg flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          <DialogHeader className="relative isolate gap-3 overflow-hidden border-b border-violet-200/50 bg-linear-to-br from-violet-100/80 via-purple-50/60 to-popover p-5 pe-14 sm:p-6 sm:pe-14 dark:border-violet-900/50 dark:from-violet-950/70 dark:via-violet-950/25">
            <div className="flex items-center gap-2.5">
              <MosaicMark className="size-10" />
              <span className="text-sm font-semibold tracking-tight text-violet-800 dark:text-violet-300">
                {t("mosaic.title")}
              </span>
            </div>
            <DialogTitle className="text-2xl leading-tight font-semibold tracking-tight text-foreground">
              {t("mosaic.dialog.title")}
            </DialogTitle>
            <DialogDescription className="max-w-prose leading-relaxed">
              {t("mosaic.dialog.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 p-5 sm:p-6">
            {status.consent === "pending" ? (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t("mosaic.pending.body")}
              </p>
            ) : null}
            <MosaicCategoryFields
              value={categories}
              onChange={setCategories}
              disabled={save.isPending}
              appearance="cards"
            />
            <div className="flex items-start gap-2.5 text-sm leading-relaxed text-muted-foreground">
              <ShieldCheckIcon
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-violet-700 dark:text-violet-300"
              />
              <p>
                {t("mosaic.dialog.privacy")}{" "}
                <a
                  href={status.documentation}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {t("mosaic.privacyLink")}
                </a>
              </p>
            </div>
            <MosaicReportPreview categories={categories} />
            {save.error && !conflict ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {t("mosaic.dialog.saveFailed", {
                    error: apiErrorMessage(save.error),
                  })}
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        </div>
        {/* Keep both choices visible while the report preview scrolls. */}
        <DialogFooter className="mx-0 mb-0 shrink-0 flex-col gap-2 bg-popover p-4 sm:flex-row sm:px-6">
          <Button
            variant="outline"
            className="min-h-11 flex-1 whitespace-normal"
            disabled={save.isPending}
            onClick={() => save.mutate("decline")}
          >
            {save.isPending && save.variables === "decline" ? (
              <Spinner aria-hidden="true" />
            ) : null}
            {t("mosaic.dialog.decline")}
          </Button>
          <Button
            className="min-h-11 flex-1 border-violet-700 bg-violet-700 whitespace-normal text-white hover:bg-violet-800 dark:border-violet-600 dark:bg-violet-600 dark:hover:bg-violet-700"
            disabled={save.isPending}
            onClick={() => save.mutate("share")}
          >
            {save.isPending && save.variables === "share" ? (
              <Spinner aria-hidden="true" />
            ) : null}
            {categories.installation
              ? t("mosaic.dialog.continue")
              : t("mosaic.actions.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
