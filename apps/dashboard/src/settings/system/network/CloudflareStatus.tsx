import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { Cloud, CloudOff, Undo2 } from "lucide-react";
import { api } from "../../../api/client";
import type {
  CloudflareAuthorization,
  CloudflareOperation,
  ManagedNetworkView,
} from "../../../api/domains/installation";
import { useAuth } from "../../../auth/AuthProvider";
import { useCapabilities } from "../../../auth/capabilities";
import {
  installationKeys,
  rememberWatchedJob,
} from "../../../data/installation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { WatchedJob } from "../MaintenanceJob";
import {
  knownCode,
  operationActive,
  operationResources,
  remainingResources,
} from "./cloudflare";
import {
  CloudflareAuthorize,
  ResourceList,
  useCloudflareError,
} from "./CloudflareSetup";

/**
 * The automatic Cloudflare setup that is running, needs cleanup, or just
 * finished. The network change it starts shows in the pending change
 * above it.
 */
export function CloudflareStatus({ view }: { view: ManagedNetworkView }) {
  const operation = view.cloudflare?.operation;
  const result = view.cloudflare?.result;
  if (operation?.phase === "cleanup-required")
    return <CleanupRequired view={view} operation={operation} />;
  if (operation && operationActive(operation))
    return <Running operation={operation} transaction={!!view.transaction} />;
  if (!operation && result) return <Result result={result} />;
  return null;
}

/** The operation and its job change on the Server after every action. */
function refreshOperation(client: QueryClient) {
  return Promise.all([
    client.invalidateQueries({ queryKey: installationKeys.network }),
    client.invalidateQueries({ queryKey: installationKeys.jobs }),
  ]);
}

function Running({
  operation,
  transaction,
}: {
  operation: CloudflareOperation;
  transaction: boolean;
}) {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const { isOwner } = useCapabilities();
  const client = useQueryClient();
  const describe = useCloudflareError();
  const cancel = useMutation({
    mutationFn: () =>
      api.cancelCloudflare(operation.id, auth.status?.csrfToken ?? ""),
    onSettled: () => refreshOperation(client),
  });
  return (
    <div className="grid gap-4">
      <Alert role="status">
        <Cloud aria-hidden="true" />
        <AlertTitle>
          {operation.phase === "cleaning"
            ? t("network.cloudflare.status.cleaningTitle")
            : t("network.cloudflare.status.runningTitle", {
                hostname: operation.hostname,
              })}
        </AlertTitle>
        <AlertDescription className="grid gap-3">
          <p>
            {operation.phase === "cleaning"
              ? t("network.cloudflare.status.cleaning")
              : t("network.cloudflare.status.running")}
          </p>
          {isOwner && operation.phase === "provisioning" && !transaction ? (
            <Button
              variant="outline"
              className="w-fit"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              <Undo2 aria-hidden="true" />
              {t("network.cloudflare.status.cancel")}
            </Button>
          ) : null}
          {cancel.error ? (
            <p role="alert" className="text-[var(--tc-status-danger)]">
              {describe(cancel.error)}
            </p>
          ) : null}
        </AlertDescription>
      </Alert>
      {operation.jobId && !transaction ? (
        <WatchedJob id={operation.jobId} />
      ) : null}
      <ResourceList resources={operationResources(operation)} />
    </div>
  );
}

function CleanupRequired({
  view,
  operation,
}: {
  view: ManagedNetworkView;
  operation: CloudflareOperation;
}) {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const { isOwner } = useCapabilities();
  const client = useQueryClient();
  const describe = useCloudflareError();
  const [authorization, setAuthorization] = useState<CloudflareAuthorization>();
  const csrf = auth.status?.csrfToken ?? "";
  const cleanup = useMutation({
    mutationFn: (authorizationId: string) =>
      api.cleanupCloudflare(operation.id, authorizationId, csrf),
    onSuccess: (job) => {
      rememberWatchedJob(job.id);
      client.setQueryData(installationKeys.job(job.id), job);
    },
    onSettled: () => refreshOperation(client),
  });
  const dismiss = useMutation({
    mutationFn: () => api.dismissCloudflare(operation.id, csrf),
    onSettled: () => refreshOperation(client),
  });
  const code = knownCode(operation.code);
  return (
    <Alert>
      <CloudOff aria-hidden="true" />
      <AlertTitle>{t("network.cloudflare.status.cleanupTitle")}</AlertTitle>
      <AlertDescription className="grid gap-3">
        <p>
          {code
            ? t(`network.cloudflare.codes.${code}`)
            : (operation.message ?? t("network.cloudflare.status.stopped"))}
        </p>
        <p>
          {operation.cleanupCode === "cleanup_failed"
            ? t("network.cloudflare.status.cleanupFailed")
            : t("network.cloudflare.status.cleanupAuthorization")}
        </p>
        <ResourceList resources={remainingResources(operation)} />
        {isOwner && !authorization ? (
          <CloudflareAuthorize
            view={view}
            rules={operation.rule?.state === "created"}
            compact
            onAuthorized={setAuthorization}
          />
        ) : null}
        {isOwner ? (
          <div className="flex flex-wrap gap-2">
            {authorization ? (
              <Button
                disabled={cleanup.isPending}
                onClick={() => cleanup.mutate(authorization.id)}
              >
                {t("network.cloudflare.status.remove")}
              </Button>
            ) : null}
            <Button
              variant="outline"
              disabled={dismiss.isPending}
              onClick={() => dismiss.mutate()}
            >
              {t("network.cloudflare.status.dismiss")}
            </Button>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t("network.cloudflare.status.dismissHint")}
        </p>
        {cleanup.error || dismiss.error ? (
          <p role="alert" className="text-[var(--tc-status-danger)]">
            {describe(cleanup.error ?? dismiss.error)}
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function Result({ result }: { result: CloudflareOperation }) {
  const { t } = useTranslation(["system", "common"]);
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const code = knownCode(result.code);
  const kept = operationResources(result).filter(
    (resource) =>
      resource.state === "kept" ||
      resource.state === "created" ||
      resource.state === "unknown",
  );
  let title = t("network.cloudflare.result.rolledBack");
  if (result.phase === "committed")
    title = t("network.cloudflare.result.committed", {
      hostname: result.hostname,
    });
  else if (result.phase === "dismissed")
    title = t("network.cloudflare.result.dismissed");
  return (
    <Alert role="status">
      <Cloud aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="grid gap-2">
        {result.phase === "committed" ? (
          <p>{t("network.cloudflare.result.revoke")}</p>
        ) : (
          <p>
            {code
              ? t(`network.cloudflare.codes.${code}`)
              : (result.message ?? t("network.cloudflare.status.stopped"))}
          </p>
        )}
        {(result.warnings ?? []).map((warning) => (
          <p key={warning.code}>
            {t("network.cloudflare.result.compatibility")}
          </p>
        ))}
        {result.phase !== "committed" && kept.length > 0 ? (
          <>
            <p>{t("network.cloudflare.result.kept")}</p>
            <ResourceList resources={kept} />
          </>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="w-fit"
          onClick={() => setDismissed(true)}
        >
          {t("common.dismiss")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
