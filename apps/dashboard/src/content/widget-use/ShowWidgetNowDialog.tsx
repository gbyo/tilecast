/**
 * Show now for one Widget: the Quick Present session Studio starts from a
 * screen, with the content already chosen.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { ApiError } from "@/api/errors";
import type { Asset } from "@/api/types";
import { hasCapability } from "@/auth/capabilities";
import { useAuth } from "@/auth/AuthProvider";
import {
  QuickPresentOptions,
  useQuickPresent,
} from "@/components/QuickPresentOptions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { contentQueries } from "@/data/content";
import { apiErrorMessage } from "@/i18n";
import { DestinationField } from "./DestinationField";
import type { Destination } from "./destinations";

export function ShowWidgetNowDialog({
  asset,
  onClose,
}: {
  asset: Asset;
  onClose: () => void;
}) {
  const { t } = useTranslation(["content", "alerts", "common"]);
  const auth = useAuth();
  const [destination, setDestination] = useState<Destination | null>(null);
  const { present, options } = useQuickPresent({
    csrfToken: auth.status?.csrfToken ?? "",
    onStarted: onClose,
  });
  const show = (
    contentType: "asset" | "playlist" | "layout",
    contentId: string,
  ) => {
    if (!destination) return;
    present.mutate({
      targetType: destination.type,
      targetId: destination.id,
      contentType,
      contentId,
    });
  };
  const needsReview =
    present.error instanceof ApiError &&
    present.error.code === "content_not_approved";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !present.isPending) onClose();
      }}
    >
      <DialogContent className="max-h-[min(90dvh,54rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("widgets.use.showNow")}</DialogTitle>
          <DialogDescription>
            {t("widgets.use.showNowBody", { name: asset.name })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <DestinationField
            value={destination}
            onChange={(next) => {
              present.reset();
              setDestination(next);
            }}
            disabled={present.isPending}
          />
          <QuickPresentOptions options={options} />
          {needsReview ? (
            <ApprovedContent
              asset={asset}
              disabled={present.isPending}
              onShow={show}
            />
          ) : (
            present.error && (
              <Alert variant="destructive">
                <AlertDescription>
                  {apiErrorMessage(present.error)}
                </AlertDescription>
              </Alert>
            )
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={present.isPending}
            onClick={onClose}
          >
            {t("common:actions.cancel")}
          </Button>
          <Button
            type="button"
            disabled={present.isPending || !destination || needsReview}
            onClick={() => show("asset", asset.id)}
          >
            {present.isPending
              ? t("alerts:quickPresent.showing")
              : t("alerts:quickPresent.showNow")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What can be shown instead while content review applies: the playlists
 * and published Layouts that play the Widget.
 */
function ApprovedContent({
  asset,
  disabled,
  onShow,
}: {
  asset: Asset;
  disabled: boolean;
  onShow: (type: "playlist" | "layout", id: string) => void;
}) {
  const { t } = useTranslation("content");
  const auth = useAuth();
  // A list read carries no usage.
  const detail = useQuery(contentQueries.asset(asset.id));
  const usage = detail.data ?? asset;
  const choices = [
    ...(usage.playlistsUsing ?? [])
      .filter((playlist) => playlist.plays)
      .map(({ id, name }) => ({ type: "playlist" as const, id, name })),
    // The published revision, not a draft or an older one, holds the Widget.
    ...(usage.layoutUsage ?? [])
      .filter((layout) => layout.published && layout.plays)
      .map(({ id, name }) => ({ type: "layout" as const, id, name })),
  ];
  return (
    <Alert>
      <AlertTitle>{t("widgets.use.review.title")}</AlertTitle>
      <AlertDescription className="grid gap-3">
        <p>
          {choices.length > 0
            ? t("widgets.use.review.choose")
            : t("widgets.use.review.none")}
        </p>
        <div className="flex flex-wrap gap-2">
          {choices.map((choice) => (
            <Button
              key={`${choice.type}:${choice.id}`}
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => onShow(choice.type, choice.id)}
            >
              {t("widgets.use.review.show", { name: choice.name })}
            </Button>
          ))}
          {choices.length === 0 &&
            hasCapability(auth.status, "playlist.edit") && (
              <Link
                to="/playlists"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {t("widgets.use.review.openPlaylists")}
              </Link>
            )}
        </div>
      </AlertDescription>
    </Alert>
  );
}
