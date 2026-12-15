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
import { MosaicLogo } from "./MosaicLogo";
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
  initialCategories,
}: {
  status: MosaicStatus;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialCategories?: MosaicCategories;
}) {
  const { t } = useTranslation("settings");
  const auth = useAuth();
  const client = useQueryClient();
  const initial =
    initialCategories ??
    (status.consent === "enabled" ? status.categories : status.recommended);
  const [draft, setDraft] = useState(() => ({
    categories: initial,
    revision: status.revision,
    policyVersion: status.currentPolicyVersion,
  }));
  const categories = draft.categories;
  const setCategories = (next: MosaicCategories) =>
    setDraft((previous) => ({ ...previous, categories: next }));
  useEffect(() => {
    if (open)
      setDraft({
        categories: initial,
        revision: status.revision,
        policyVersion: status.currentPolicyVersion,
      });
    // Reset only when the dialog opens; edits must survive refetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = useMutation({
    mutationFn: (decision: MosaicDecision) =>
      saveMosaicPreferences(
        {
          revision: draft.revision,
          decision,
          categories,
          ...(decision === "share" && categories.installation
            ? { reviewedPolicyVersion: draft.policyVersion }
            : {}),
        },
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
        (error.code === "mosaic_preferences_changed" ||
          error.code === "mosaic_policy_review_required")
      ) {
        // Someone else decided first. Show their decision instead of
        // overwriting it.
        void client.invalidateQueries({ queryKey: mosaicKeys.all });
        toast.add({
          title: t(
            error.code === "mosaic_policy_review_required"
              ? "mosaic.review.title"
              : "mosaic.dialog.conflict",
          ),
          type: "info",
        });
        onOpenChange(false);
      }
    },
  });
  const conflict =
    save.error instanceof ApiError &&
    (save.error.code === "mosaic_preferences_changed" ||
      save.error.code === "mosaic_policy_review_required");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] max-w-lg flex-col gap-0 overflow-hidden p-0">
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          <DialogHeader className="gap-2 bg-linear-to-b from-violet-100/60 to-popover px-5 pt-5 pb-2 sm:px-6 sm:pt-6 dark:from-violet-950/40">
            <div className="flex items-center pe-10">
              <MosaicLogo className="w-36" />
              <span className="sr-only">{t("mosaic.title")}</span>
            </div>
            <DialogTitle className="text-xl leading-snug font-semibold">
              {t("mosaic.dialog.title")}
            </DialogTitle>
            <DialogDescription className="leading-normal">
              {t("mosaic.dialog.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 px-5 pt-2 pb-5 sm:px-6 sm:pb-6">
            {status.consent === "pending" ? (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t("mosaic.pending.body")}
              </p>
            ) : null}
            {draft.policyVersion >= 3 ? (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t("mosaic.review.releaseAttribution")}
              </p>
            ) : null}
            <MosaicCategoryFields
              value={categories}
              onChange={setCategories}
              disabled={save.isPending}
              appearance="grouped"
            />
            <Alert role="note" className="bg-muted/30">
              <ShieldCheckIcon aria-hidden="true" />
              <AlertDescription className="text-start">
                {t("mosaic.dialog.privacy")}{" "}
                <a
                  href={status.documentation}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="rounded-sm font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {t("mosaic.privacyLink")}
                </a>
              </AlertDescription>
            </Alert>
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
        <DialogFooter className="mx-0 mb-0 shrink-0 flex-col sm:flex-row sm:px-6">
          <Button
            variant="outline"
            className="h-auto min-h-10 flex-1 py-2 whitespace-normal"
            disabled={save.isPending}
            onClick={() => save.mutate("decline")}
          >
            {save.isPending && save.variables === "decline" ? (
              <Spinner aria-hidden="true" />
            ) : null}
            {t("mosaic.dialog.decline")}
          </Button>
          <Button
            className="h-auto min-h-10 flex-1 py-2 whitespace-normal"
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
