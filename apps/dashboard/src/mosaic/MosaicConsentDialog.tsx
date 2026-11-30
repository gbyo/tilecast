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
  const [categories, setCategories] = useState<MosaicCategories>(initial);
  useEffect(() => {
    if (open) setCategories(initial);
    // Reset only when the dialog opens; edits must survive refetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = useMutation({
    mutationFn: (decision: MosaicDecision) =>
      saveMosaicPreferences(
        { revision: status.revision, decision, categories },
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
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <span
            aria-hidden="true"
            className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary"
          >
            <ShieldCheckIcon className="size-5" />
          </span>
          <DialogTitle className="text-lg">
            {t("mosaic.dialog.title")}
          </DialogTitle>
          <DialogDescription>
            {t("mosaic.dialog.description")}
          </DialogDescription>
        </DialogHeader>
        <MosaicCategoryFields
          value={categories}
          onChange={setCategories}
          disabled={save.isPending}
        />
        <p className="rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
          {t("mosaic.dialog.privacy")}{" "}
          <a
            href={status.documentation}
            target="_blank"
            rel="noreferrer noopener"
            className="font-medium text-foreground underline underline-offset-4"
          >
            {t("mosaic.privacyLink")}
          </a>
        </p>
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
        {/* Both choices stay in view while the preview is open. */}
        <DialogFooter className="sticky -bottom-4 z-10 bg-popover">
          <Button
            variant="outline"
            disabled={save.isPending}
            onClick={() => save.mutate("decline")}
          >
            {t("mosaic.dialog.decline")}
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate("share")}
          >
            {t("mosaic.dialog.continue")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
