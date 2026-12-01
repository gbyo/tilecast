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
import { Button } from "../../../components/ui/button";
import { WatchedJob } from "../MaintenanceJob";
import { remaining } from "./model";
import { NetworkChecks } from "./NetworkChecks";

/** The Network page path, appended to the new origin in instructions. */
export const NETWORK_PATH = "/settings/system/network";

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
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
}: {
  view: ManagedNetworkView;
  transaction: ManagedNetworkTransaction;
}) {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const { isOwner } = useCapabilities();
  const client = useQueryClient();
  const waiting = transaction.phase === "awaiting-confirmation";
  const now = useNow(waiting);
  const left = remaining(transaction.deadline, now);
  const here = window.location.origin === transaction.candidateOrigin;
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
  const newAddress = transaction.candidateOrigin + NETWORK_PATH;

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
                <div className="flex flex-wrap gap-2">
                  {here ? (
                    <Button
                      disabled={confirm.isPending || cancel.isPending}
                      onClick={() => confirm.mutate()}
                    >
                      <ShieldCheck aria-hidden="true" />
                      {t("network.pending.confirm")}
                    </Button>
                  ) : (
                    <Button
                      nativeButton={false}
                      render={
                        <a href={newAddress} target="_blank" rel="noopener" />
                      }
                    >
                      <ExternalLink aria-hidden="true" />
                      {t("network.pending.open")}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    disabled={confirm.isPending || cancel.isPending}
                    onClick={() => cancel.mutate()}
                  >
                    <Undo2 aria-hidden="true" />
                    {t("network.pending.cancel")}
                  </Button>
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {t("network.pending.recovery", { url: view.recoveryUrl })}
              </p>
            </>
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
