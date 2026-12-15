import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ConfirmDialog";
import { useAuth } from "@/auth/AuthProvider";
import { ApiError } from "@/api/errors";
import {
  deleteMosaicData,
  saveMosaicPreferences,
  sendMosaicReport,
  type MosaicCategories,
  type MosaicStatus,
} from "@/api/domains/mosaic";
import { mosaicKeys, mosaicQueries } from "@/data/mosaic";
import { apiErrorMessage, useFormatLocale } from "@/i18n";
import { formatDateTime } from "@/lib/dateTime";
import { MosaicCategoryFields } from "./MosaicCategoryFields";
import { MosaicConsentDialog } from "./MosaicConsentDialog";
import { MosaicReportPreview } from "./MosaicReportPreview";
import { MosaicLogo } from "./MosaicLogo";

type Translate = ReturnType<typeof useTranslation<"settings">>["t"];

function sameCategories(a: MosaicCategories, b: MosaicCategories) {
  return (
    a.installation === b.installation &&
    a.reliability === b.reliability &&
    a.features === b.features
  );
}

function participationBadge(status: MosaicStatus, t: Translate) {
  if (status.reporting.availability === "disabled_by_deployment")
    return <Badge variant="secondary">{t("mosaic.state.disabled")}</Badge>;
  switch (status.consent) {
    case "enabled":
      return <Badge>{t("mosaic.state.enabled")}</Badge>;
    case "declined":
      return <Badge variant="secondary">{t("mosaic.state.declined")}</Badge>;
    default:
      return <Badge variant="outline">{t("mosaic.state.pending")}</Badge>;
  }
}

function availabilityNotice(status: MosaicStatus, t: Translate) {
  switch (status.reporting.availability) {
    case "disabled_by_deployment":
      return {
        title: t("mosaic.availability.disabledTitle"),
        body: t("mosaic.availability.disabledBody"),
      };
    case "development_build":
      return {
        title: t("mosaic.availability.developmentTitle"),
        body: t("mosaic.availability.developmentBody"),
      };
    case "demo":
      return {
        title: t("mosaic.availability.demoTitle"),
        body: t("mosaic.availability.demoBody"),
      };
    default:
      return null;
  }
}

/** Mosaic settings under Settings → System. */
export function MosaicPanel() {
  const { t } = useTranslation("settings");
  const auth = useAuth();
  const client = useQueryClient();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const query = useQuery({
    ...mosaicQueries.status(),
    refetchInterval: 60_000,
  });
  const status = query.data;
  const [draft, setDraft] = useState<MosaicCategories | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  useEffect(() => {
    // A save elsewhere replaces the saved choice; drop a stale draft.
    setDraft(null);
  }, [status?.revision]);

  const csrf = auth.status?.csrfToken ?? "";
  const onSaved = (next: MosaicStatus) => {
    client.setQueryData(mosaicKeys.status, next);
    void client.invalidateQueries({ queryKey: mosaicKeys.all });
  };
  const onFailed = (error: unknown) => {
    if (
      error instanceof ApiError &&
      error.code === "mosaic_preferences_changed"
    ) {
      void client.invalidateQueries({ queryKey: mosaicKeys.all });
      toast.add({ title: t("mosaic.dialog.conflict"), type: "info" });
      return;
    }
    toast.add({
      title: t("mosaic.actions.failed", { error: apiErrorMessage(error) }),
      type: "error",
    });
  };
  const save = useMutation({
    mutationFn: (input: {
      decision: "share" | "decline";
      categories: MosaicCategories;
    }) =>
      saveMosaicPreferences(
        { revision: status?.revision ?? 0, ...input },
        csrf,
      ),
    onSuccess: (next) => {
      onSaved(next);
      setDraft(null);
      toast.add({ title: t("mosaic.actions.saved"), type: "success" });
    },
    onError: onFailed,
  });
  const report = useMutation({
    mutationFn: () => sendMosaicReport(csrf),
    onSuccess: (next) => {
      onSaved(next);
      toast.add({
        title:
          next.reporting.status === "sent"
            ? t("mosaic.actions.reportSent")
            : t(`mosaic.status.${next.reporting.status}`),
        type: next.reporting.status === "sent" ? "success" : "info",
      });
    },
    onError: onFailed,
  });
  const removal = useMutation({
    mutationFn: () => deleteMosaicData(csrf),
    onSuccess: (next) => {
      onSaved(next);
      toast.add({
        title:
          next.deletion.status === "completed"
            ? t("mosaic.deletion.completed")
            : t("mosaic.deletion.pending"),
        type: "success",
      });
    },
    onError: onFailed,
  });

  if (query.error)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {t("mosaic.loadError", { error: apiErrorMessage(query.error) })}
        </AlertDescription>
      </Alert>
    );
  if (!status)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden="true" />
        {t("mosaic.loading")}
      </p>
    );

  const policyLocked =
    status.reporting.availability === "disabled_by_deployment";
  const current = draft ?? status.categories;
  const dirty = draft !== null && !sameCategories(draft, status.categories);
  const busy = save.isPending || report.isPending || removal.isPending;

  const stopSharing = async () => {
    const ok = await confirm({
      title: t("mosaic.actions.disableConfirmTitle"),
      body: t("mosaic.actions.disableConfirmBody"),
      action: t("mosaic.actions.disable"),
    });
    if (ok)
      save.mutate({
        decision: "decline",
        categories: {
          installation: false,
          reliability: false,
          features: false,
        },
      });
  };
  const deleteData = async () => {
    const ok = await confirm({
      title: t("mosaic.deletion.confirmTitle"),
      body: t("mosaic.deletion.confirmBody"),
      action: t("mosaic.deletion.action"),
      destructive: true,
    });
    if (ok) removal.mutate();
  };

  return (
    <section
      aria-labelledby="mosaic-heading"
      className="grid gap-4 rounded-xl border border-border p-4"
    >
      {confirmDialog}
      <MosaicConsentDialog
        status={status}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        initialCategories={draft ?? undefined}
      />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <div className="flex items-center gap-2">
            <MosaicLogo className="w-28" />
            <h3 id="mosaic-heading" className="sr-only">
              {t("mosaic.title")}
            </h3>
          </div>
          <p className="max-w-prose text-sm text-muted-foreground">
            {t("mosaic.summary")}
          </p>
        </div>
        {participationBadge(status, t)}
      </header>

      <MosaicNotices status={status} onReview={() => setDialogOpen(true)} />

      <MosaicCategoryFields
        value={current}
        onChange={setDraft}
        disabled={policyLocked || busy || status.consent === "pending"}
        showReliabilityNotice={!policyLocked && status.consent !== "pending"}
      />
      {dirty ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              if (status.consent !== "enabled" && current.installation) {
                setDialogOpen(true);
              } else {
                save.mutate({ decision: "share", categories: current });
              }
            }}
          >
            {t("mosaic.actions.save")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setDraft(null)}
          >
            {t("mosaic.actions.discard")}
          </Button>
        </div>
      ) : null}

      <MosaicReportingDetails status={status} />

      <MosaicReportPreview />

      <MosaicActions
        status={status}
        busy={busy}
        sending={report.isPending}
        onSend={() => report.mutate()}
        onDisable={() => void stopSharing()}
        onDelete={() => void deleteData()}
      />
    </section>
  );
}

function Detail({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

function MosaicNotices({
  status,
  onReview,
}: {
  status: MosaicStatus;
  onReview: () => void;
}) {
  const { t } = useTranslation("settings");
  const policyLocked =
    status.reporting.availability === "disabled_by_deployment";
  const notice = availabilityNotice(status, t);
  return (
    <>
      {notice ? (
        <Alert role="status">
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription>{notice.body}</AlertDescription>
        </Alert>
      ) : null}

      {!policyLocked && status.consent === "pending" ? (
        <Alert role="status">
          <AlertTitle>{t("mosaic.pending.title")}</AlertTitle>
          <AlertDescription className="grid gap-2">
            <span>{t("mosaic.pending.body")}</span>
            <span>
              <Button size="sm" onClick={onReview}>
                {t("mosaic.pending.action")}
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      {!policyLocked && status.reviewRequired ? (
        <Alert role="status">
          <AlertTitle>{t("mosaic.review.title")}</AlertTitle>
          <AlertDescription className="grid gap-2">
            <span>{t("mosaic.review.body")}</span>
            <span>
              <Button size="sm" onClick={onReview}>
                {t("mosaic.review.action")}
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

function MosaicReportingDetails({ status }: { status: MosaicStatus }) {
  const { t } = useTranslation("settings");
  const locale = useFormatLocale();
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2">
      <Detail label={t("mosaic.details.frequency")}>
        {status.reporting.intervalHours === 24
          ? t("mosaic.details.daily")
          : t("mosaic.details.everyHours", {
              hours: status.reporting.intervalHours,
            })}
      </Detail>
      <Detail label={t("mosaic.details.status")}>
        {t(`mosaic.status.${status.reporting.status}`)}
      </Detail>
      <Detail label={t("mosaic.details.lastSuccess")}>
        {formatDateTime(
          status.reporting.lastSuccessAt,
          locale,
          t("mosaic.details.never"),
        )}
      </Detail>
      <Detail label={t("mosaic.details.next")}>
        {formatDateTime(
          status.reporting.nextReportAt,
          locale,
          t("mosaic.details.notScheduled"),
        )}
      </Detail>
      <Detail label={t("mosaic.details.destination")}>
        <span className="font-mono text-xs break-all">
          {status.reporting.destination}
        </span>
      </Detail>
      <Detail label={t("mosaic.details.deletion")}>
        {t(`mosaic.deletion.state.${status.deletion.status}`)}
      </Detail>
    </dl>
  );
}

function MosaicActions({
  status,
  busy,
  sending,
  onSend,
  onDisable,
  onDelete,
}: {
  status: MosaicStatus;
  busy: boolean;
  sending: boolean;
  onSend: () => void;
  onDisable: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("settings");
  const locale = useFormatLocale();
  const policyLocked =
    status.reporting.availability === "disabled_by_deployment";
  const canSend =
    status.consent === "enabled" &&
    status.reporting.availability === "available" &&
    !status.reporting.manualAvailableAt;
  const canDelete =
    status.identityAssigned &&
    status.deletion.status !== "pending" &&
    (status.reporting.lastSuccessAt !== undefined ||
      status.reporting.lastAttemptAt !== undefined);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !canSend}
          onClick={onSend}
        >
          {sending ? <Spinner aria-hidden="true" /> : null}
          {t("mosaic.actions.sendNow")}
        </Button>
        {status.consent === "enabled" && !policyLocked ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onDisable}
          >
            {t("mosaic.actions.disable")}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="destructive"
          disabled={busy || !canDelete}
          onClick={onDelete}
        >
          {t("mosaic.deletion.action")}
        </Button>
        <a
          href={status.documentation}
          target="_blank"
          rel="noreferrer noopener"
          className="ms-auto text-sm font-medium underline underline-offset-4"
        >
          {t("mosaic.privacyLink")}
        </a>
      </div>
      {status.reporting.manualAvailableAt ? (
        <p className="text-xs text-muted-foreground">
          {t("mosaic.actions.sendLater", {
            time: formatDateTime(status.reporting.manualAvailableAt, locale),
          })}
        </p>
      ) : null}
    </>
  );
}
