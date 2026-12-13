import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, RefreshCw } from "lucide-react";
import type { ManagedJob } from "../../api/domains/installation";
import {
  installationQueries,
  isReconnecting,
  jobFinished,
} from "../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { formatDateTime } from "../../lib/dateTime";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/ui/collapsible";
import { Spinner } from "../../components/ui/spinner";
import { KNOWN_CHECK_CODES } from "./network/model";
import { StatusText, type Tone } from "./shared";

const statusTone: Record<ManagedJob["status"], Tone> = {
  queued: "neutral",
  running: "info",
  succeeded: "success",
  failed: "danger",
  interrupted: "warning",
};

const knownKinds = [
  "reconcile",
  "start",
  "stop",
  "restart",
  "setup-code",
  "email-settings",
  "tuning-settings",
  "server-credential",
  "network-change",
  "network-confirm",
  "network-reset",
  "cloudflare-provision",
  "cloudflare-cleanup",
  "server-update",
  "update-recover",
  "supervisor-update",
  "backup-destination",
  "backup-replicate",
  "backup-check",
  "backup-stage",
  "backup-retention",
  "backup-unlock",
  "backup-create",
  "backup-verify",
  "backup-restore",
  "installation-restore",
  "archive-import",
  "adoption",
  "adoption-recover",
  "detach",
  "attach",
] as const;

const knownCheckpoints = [
  "rendered",
  "services-up",
  "verified",
  "committed",
  "secret-stored",
  "generation-stored",
  "rolled-back",
  "rollback-failed",
  "setup-code-stored",
  "start-done",
  "stop-done",
  "restart-done",
  "network-prepared",
  "network-applied",
  "network-verified",
  "network-confirmed",
  "network-rolled-back",
  "release-verified",
  "images-ready",
  "transaction-stored",
  "recovery-point-created",
  "recovery-point-verified",
  "recovery-point-protected",
  "candidate-applied",
  "candidate-healthy",
  "update-committed",
  "recovery-point-restored",
  "update-rolled-back",
  "request-stored",
  "handed-off",
  "executor-succeeded",
  "executor-rolled-back",
  "executor-rollback-failed",
  "destination-configured",
  "archive-copied",
  "off-site-complete",
  "repository-checked",
  "snapshot-staged",
  "retention-applied",
  "installation-restored",
  "archive-imported",
  "adoption-prepared",
  "adoption-committed",
  "container-exported",
  "detached",
  "attached",
] as const;

const knownPhases = [
  "cloudflare-check",
  "cloudflare-tunnel",
  "cloudflare-route",
  "cloudflare-dns",
  "cloudflare-rules",
  "cloudflare-connector",
  "cloudflare-cleanup",
  "prepare",
  "render",
  "apply",
  "verify",
  "rollback",
  "start",
  "stop",
  "restart",
  "setup-code",
  "server-credential",
  "preflight",
  "verify-routes",
  "awaiting-confirmation",
  "checking-compatibility",
  "verifying-release",
  "downloading-update",
  "creating-backup",
  "verifying-backup",
  "installing-update",
  "checking-health",
  "completing-update",
  "restoring-previous-version",
  "validating",
  "connecting",
  "creating-repository",
  "copying-archive",
  "confirming-snapshot",
  "recovery-material",
  "retention",
  "checking-repository",
  "downloading",
  "staging",
  "verifying",
  "forgetting",
  "pruning",
  "stopping-server",
  "starting-server",
  "checking",
  "restoring",
  "backup",
  "credentials",
  "download",
  "stopping",
  "starting",
  "committing",
  "rolling-back",
  "exporting",
] as const;

const knownErrors = [
  "apply_failed",
  "verify_failed",
  "change_rolled_back",
  "rollback_failed",
  "interrupted",
  "docker_unavailable",
  "project_conflict",
  "render_failed",
  "secret_write_failed",
  "revision_conflict",
  "state_unavailable",
  "preflight_failed",
  "confirmation_expired",
  "cancelled",
  "proxy_config_failed",
  "network_change_pending",
  "invalid_setting",
  "commit_failed",
  "update_pending",
  "update_changed",
  "insufficient_storage",
  "backup_failed",
  "recovery_point_unverified",
  "recovery_point_unprotected",
  "candidate_not_ready",
  "candidate_start_failed",
  "build_identity_mismatch",
  "identity_mismatch",
  "identity_unavailable",
  "maintenance_unsupported",
  "download_failed",
  "rollback_image_unavailable",
  "metadata_expired",
  "metadata_unavailable",
  "verification_failed",
  "provenance_failed",
  "package_incompatible",
  "previous_package_unavailable",
  "executor_unavailable",
  "handoff_timeout",
  "restic_unavailable",
  "repository_unreachable",
  "repository_missing",
  "repository_locked",
  "repository_corrupt",
  "wrong_password",
  "host_key_mismatch",
  "copy_incomplete",
  "check_failed",
  "archive_unavailable",
  "archive_corrupt",
  "snapshot_not_found",
  "credentials_missing",
  "destination_refused",
  "commit_incomplete",
  "recovery_unavailable",
  "server_update_required",
  "installation_not_found",
  "archive_identity_mismatch",
  "restore_failed",
  "stage_failed",
  "upload_incomplete",
  "insufficient_space",
  "adoption_interrupted",
  "plan_changed",
  "stop_failed",
  "export_failed",
] as const;

function known<T extends string>(
  list: readonly T[],
  value: string | undefined,
) {
  return list.find((item) => item === value);
}

/** The name of a job in product language. */
export function useJobTitle() {
  const { t } = useTranslation("system");
  return (job: Pick<ManagedJob, "kind">) => {
    const kind = known(knownKinds, job.kind);
    return kind ? t(`jobs.kinds.${kind}`) : t("jobs.kinds.other");
  };
}

function Requester({ job }: { job: ManagedJob }) {
  const { t } = useTranslation("system");
  if (job.requester === "studio")
    return (
      <>
        {job.actor?.name
          ? t("jobs.requester.studioUser", { name: job.actor.name })
          : t("jobs.requester.studio")}
      </>
    );
  if (job.requester === "supervisor")
    return <>{t("jobs.requester.supervisor")}</>;
  return <>{t("jobs.requester.local")}</>;
}

function JobProgress({
  phase,
  reconnecting,
}: {
  phase: string | undefined;
  reconnecting: boolean;
}) {
  const { t } = useTranslation("system");
  const knownPhase = known(knownPhases, phase);
  let label = t("jobs.phases.waiting");
  if (reconnecting) label = t("jobs.reconnecting");
  else if (knownPhase) label = t(`jobs.phases.${knownPhase}`);
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      {reconnecting ? (
        <RefreshCw
          aria-hidden="true"
          className="size-4 motion-safe:animate-spin"
        />
      ) : (
        <Spinner aria-hidden="true" />
      )}
      {label}
    </p>
  );
}

function JobCheckpoints({
  checkpoints,
}: {
  checkpoints: NonNullable<ManagedJob["checkpoints"]>;
}) {
  const { t } = useTranslation("system");
  return (
    <ol className="grid gap-1.5 text-sm" aria-label={t("jobs.stepsLabel")}>
      {checkpoints.map((checkpoint) => {
        const name = known(knownCheckpoints, checkpoint.name);
        return (
          <li
            key={`${checkpoint.name}-${checkpoint.at}`}
            className="flex items-center gap-2"
          >
            <CircleCheck
              aria-hidden="true"
              className="size-4 shrink-0 text-[var(--tc-status-success)]"
            />
            <span>
              {name ? t(`jobs.checkpoints.${name}`) : checkpoint.name}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function JobFailure({ job }: { job: ManagedJob }) {
  const { t } = useTranslation("system");
  const errorCode = known(knownErrors, job.error?.code);
  const routeCode = known(KNOWN_CHECK_CODES, job.error?.code);
  let message = t("jobs.errors.other");
  if (errorCode) message = t(`jobs.errors.${errorCode}`);
  else if (routeCode) message = t(`network.checks.${routeCode}`, { value: "" });
  return (
    <div className="grid gap-1 rounded-lg bg-[var(--tc-status-danger-bg)] px-3 py-2 text-sm">
      <p className="font-medium text-[var(--tc-status-danger)]">{message}</p>
      <p className="text-muted-foreground">
        {job.status === "interrupted"
          ? t("jobs.interruptedHint")
          : t("jobs.failedHint")}
      </p>
    </div>
  );
}

function JobTechnicalDetails({ job }: { job: ManagedJob }) {
  const { t } = useTranslation("system");
  return (
    <Collapsible>
      <CollapsibleTrigger className="w-fit text-xs font-medium text-muted-foreground underline-offset-4 hover:underline focus-visible:underline">
        {t("jobs.technicalDetails")}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 grid gap-1 rounded-lg bg-muted/50 p-3 font-mono text-xs">
          {job.error ? (
            <p className="break-words">
              {/* architecture-ignore: raw Supervisor detail under Technical details; JobFailure shows the translated explanation */}
              {job.error.code}: {job.error.message}
            </p>
          ) : null}
          {job.resources?.map((resource) => (
            <p key={resource.id} className="break-words">
              {resource.id} — {resource.text}
              {resource.state ? ` (${resource.state})` : ""}
            </p>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * One maintenance job: what it does, the step it is on, the steps it
 * finished, what the container runtime reported, and how it ended. While
 * the job runs, progress is indeterminate: the Supervisor reports steps, not
 * a measured percentage.
 */
export function MaintenanceJobView({
  job,
  reconnecting = false,
}: {
  job: ManagedJob;
  reconnecting?: boolean;
}) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const title = useJobTitle()(job);
  const hasCheckpoints = (job.checkpoints?.length ?? 0) > 0;
  const hasDetails = (job.resources?.length ?? 0) > 0 || Boolean(job.error);
  return (
    <div className="grid gap-3" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{title}</p>
        <StatusText tone={statusTone[job.status]} className="text-sm">
          {t(`jobs.status.${job.status}`)}
        </StatusText>
      </div>
      {jobFinished(job) ? null : (
        <JobProgress phase={job.phase} reconnecting={reconnecting} />
      )}
      {hasCheckpoints ? (
        <JobCheckpoints checkpoints={job.checkpoints ?? []} />
      ) : null}
      {job.error ? <JobFailure job={job} /> : null}
      <dl className="grid gap-x-6 gap-y-1 text-xs text-muted-foreground sm:grid-cols-[auto_1fr]">
        <dt>{t("jobs.requestedBy")}</dt>
        <dd>
          <Requester job={job} />
        </dd>
        <dt>{t("jobs.started")}</dt>
        <dd>{formatDateTime(job.startedAt ?? job.createdAt, locale)}</dd>
        {job.finishedAt ? (
          <>
            <dt>{t("jobs.finished")}</dt>
            <dd>{formatDateTime(job.finishedAt, locale)}</dd>
          </>
        ) : null}
      </dl>
      {hasDetails ? <JobTechnicalDetails job={job} /> : null}
    </div>
  );
}

/**
 * Follows a job by its ID until it finishes. The job lives in the
 * Supervisor, so it survives a Server restart and a browser reload.
 */
export function WatchedJob({ id }: { id: string }) {
  const { t } = useTranslation("system");
  const query = useQuery(installationQueries.job(id));
  const reconnecting = isReconnecting(query.error);
  if (query.error && !reconnecting)
    return (
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
      </Alert>
    );
  if (!query.data)
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Spinner aria-hidden="true" />
        {reconnecting ? t("jobs.reconnecting") : t("jobs.loading")}
      </p>
    );
  return <MaintenanceJobView job={query.data} reconnecting={reconnecting} />;
}

/**
 * A followed job with the control that stops following it, so a finished
 * job never hides the form that started it.
 */
export function DismissibleJob({
  id,
  onDismiss,
  className = "grid gap-2",
  children,
}: {
  id: string;
  onDismiss: () => void;
  className?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation("system");
  return (
    <div className={className}>
      {children}
      <WatchedJob id={id} />
      <Button variant="ghost" size="sm" className="w-fit" onClick={onDismiss}>
        {t("updates.dismiss")}
      </Button>
    </div>
  );
}
