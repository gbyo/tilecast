import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, ShieldCheck, Undo2 } from "lucide-react";
import { api } from "../../../api/client";
import type {
  ManagedNetworkTransaction,
  ManagedNetworkView,
} from "../../../api/domains/installation";
import { useAuth } from "../../../auth/AuthProvider";
import { useCapabilities } from "../../../auth/capabilities";
import { installationKeys } from "../../../data/installation";
import { apiErrorMessage } from "../../../i18n";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "../../../components/ui/alert";
import { Button, buttonVariants } from "../../../components/ui/button";
import { WatchedJob } from "../MaintenanceJob";
import { NETWORK_PATH, remaining } from "./model";
import { NetworkChecks } from "./NetworkChecks";

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * A network change that is not committed. While the Supervisor applies and
 * checks it, the job shows its progress. When the Studio address moves, the
 * change waits for an Owner to confirm it from the new address; without
 * that, the Supervisor restores the previous settings at the deadline.
 */
export function PendingChange({
  view,
  transaction,
  returnPath = NETWORK_PATH,
}: {
  view: ManagedNetworkView;
  transaction: ManagedNetworkTransaction;
  /** The page opened at the new address to confirm the change there. */
  returnPath?: string;
}) {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const client = useQueryClient();
  const waiting = transaction.phase === "awaiting-confirmation";
  const refresh = () =>
    void client.invalidateQueries({ queryKey: installationKeys.network });
  const confirm = useMutation({
    mutationFn: () =>
      api.confirmManagedNetwork(transaction.id, auth.status?.csrfToken ?? ""),
    onSettled: refresh,
  });
  const cancel = useMutation({
    mutationFn: () =>
      api.cancelManagedNetwork(transaction.id, auth.status?.csrfToken ?? ""),
    onSettled: refresh,
  });

  return (
    <div className="grid gap-4">
      <Alert role="status">
        <ShieldCheck aria-hidden="true" />
        <AlertTitle>
          {waiting
            ? t("network.pending.waitingTitle")
            : t("network.pending.applyingTitle")}
        </AlertTitle>
        <AlertDescription className="grid gap-3">
          {waiting ? (
            <ConfirmationDetails
              view={view}
              transaction={transaction}
              returnPath={returnPath}
              busy={confirm.isPending || cancel.isPending}
              onConfirm={() => confirm.mutate()}
              onCancel={() => cancel.mutate()}
            />
          ) : (
            <p>{t("network.pending.applying")}</p>
          )}
          {confirm.error ? (
            <p role="alert" className="text-[var(--tc-status-danger)]">
              {apiErrorMessage(confirm.error)}
            </p>
          ) : null}
          {cancel.error ? (
            <p role="alert" className="text-[var(--tc-status-danger)]">
              {apiErrorMessage(cancel.error)}
            </p>
          ) : null}
        </AlertDescription>
      </Alert>
      {transaction.jobId ? <WatchedJob id={transaction.jobId} /> : null}
      {transaction.checks.length > 0 ? (
        <NetworkChecks checks={transaction.checks} />
      ) : null}
    </div>
  );
}

function ConfirmationDetails({
  view,
  transaction,
  returnPath,
  busy,
  onConfirm,
  onCancel,
}: {
  view: ManagedNetworkView;
  transaction: ManagedNetworkTransaction;
  returnPath: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("system");
  const { isOwner } = useCapabilities();
  const now = useNow();
  const left = remaining(transaction.deadline, now);
  const here = window.location.origin === transaction.candidateOrigin;
  return (
    <>
      <p>
        {here
          ? t("network.pending.confirmHere", {
              origin: transaction.candidateOrigin,
            })
          : t("network.pending.confirmThere", {
              origin: transaction.candidateOrigin,
            })}
      </p>
      {left ? (
        <p className="font-medium tabular-nums">
          {t("network.pending.deadline", {
            minutes: left.minutes,
            seconds: String(left.seconds).padStart(2, "0"),
          })}
        </p>
      ) : null}
      {isOwner ? (
        <ConfirmationActions
          here={here}
          target={transaction.candidateOrigin + returnPath}
          busy={busy}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t("network.pending.recovery", { url: view.recoveryUrl })}
      </p>
    </>
  );
}

function ConfirmationActions({
  here,
  target,
  busy,
  onConfirm,
  onCancel,
}: {
  here: boolean;
  target: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("system");
  return (
    <div className="flex flex-wrap gap-2">
      {here ? (
        <Button disabled={busy} onClick={onConfirm}>
          <ShieldCheck aria-hidden="true" />
          {t("network.pending.confirm")}
        </Button>
      ) : (
        <a
          className={buttonVariants()}
          href={target}
          target="_blank"
          rel="noopener"
        >
          <ExternalLink aria-hidden="true" />
          {t("network.pending.open")}
        </a>
      )}
      <Button variant="outline" disabled={busy} onClick={onCancel}>
        <Undo2 aria-hidden="true" />
        {t("network.pending.cancel")}
      </Button>
    </div>
  );
}
