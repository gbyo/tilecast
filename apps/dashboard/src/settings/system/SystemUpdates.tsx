import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Circle,
  CircleCheck,
  CircleDot,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import {
  checkManagedUpdates,
  installManagedUpdate,
  planManagedUpdate,
  recoverManagedUpdate,
  setManagedUpdatePolicy,
  updateManagedSupervisor,
  type ManagedAvailableRelease,
  type ManagedUpdatePlan,
  type ManagedUpdateResult,
  type ManagedUpdates as ManagedUpdatesView,
} from "../../api/domains/installation";
import { useAuth } from "../../auth/AuthProvider";
import { useCapabilities } from "../../auth/capabilities";
import {
  installationKeys,
  installationQueries,
  isReconnecting,
  jobFinished,
} from "../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { formatDateTime } from "../../lib/dateTime";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { Switch } from "../../components/ui/switch";
import { DismissibleJob, WatchedJob } from "./MaintenanceJob";
import {
  ConnectionNotice,
  FactList,
  FactListSkeleton,
  HostCommand,
  Loading,
  OwnerOnly,
  PageLink,
  StatusText,
  SystemSection,
  useInstallationStatus,
  type Tone,
} from "./shared";
import { useReleaseFacts } from "./SystemOverview";
import { useMaintenanceOperation } from "./useOperation";
import { stageOf, stages } from "./updateStages";

type T = TFunction<"system">;

/**
 * Tilecast Server and Supervisor updates. A Managed installation installs a
 * release only from the signed release metadata, after a verified recovery
 * point, and restores that point when the new version fails. A Container
 * installation updates the way it was installed. Player updates are a
 * different feature with their own page.
 */
export function SystemUpdates() {
  const { t } = useTranslation("system");
  const status = useInstallationStatus();
  const facts = useReleaseFacts(status.data);
  const managed = status.data?.method === "managed";
  const connected = managed && status.data?.connection?.state === "connected";
  return (
    <div className="grid gap-8 pt-2">
      <ConnectionNotice status={status.data} error={status.error} />
      <SystemSection
        title={t("updates.installedTitle")}
        description={t("updates.installedHint")}
      >
        {status.data ? (
          <FactList
            facts={[
              ...facts,
              ...(status.data.server.commit
                ? [
                    {
                      label: t("updates.build"),
                      value: `${status.data.server.commit.slice(0, 12)} · ${status.data.server.buildDate}`,
                    },
                  ]
                : []),
            ]}
          />
        ) : (
          <FactListSkeleton rows={4} />
        )}
      </SystemSection>
      {connected ? (
        <ManagedUpdates />
      ) : (
        <SystemSection title={t("updates.howTitle")}>
          <p className="max-w-prose text-sm text-muted-foreground">
            {managed
              ? t("updates.managedDisconnected")
              : t("updates.containerHow")}
          </p>
        </SystemSection>
      )}
      <SystemSection
        title={t("updates.playersTitle")}
        description={t("updates.playersHint")}
        action={
          <PageLink to="/settings/player/updates">
            {t("updates.openPlayerUpdates")}
          </PageLink>
        }
      >
        {null}
      </SystemSection>
    </div>
  );
}

function ManagedUpdates() {
  const { t } = useTranslation("system");
  const { isOwner } = useCapabilities();
  const query = useQuery(installationQueries.updates());
  const reconnecting = isReconnecting(query.error);
  if (!query.data) {
    if (query.error && !reconnecting)
      return (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      );
    return <Loading label={t("updates.loading")} />;
  }
  const view = query.data;
  return (
    <>
      {reconnecting ? (
        <Alert>
          <RefreshCw aria-hidden="true" className="motion-safe:animate-spin" />
          <AlertTitle>{t("updates.reconnectingTitle")}</AlertTitle>
          <AlertDescription>{t("updates.reconnecting")}</AlertDescription>
        </Alert>
      ) : null}
      <ServerUpdate view={view} owner={isOwner} />
      <ReleasePolicy view={view} owner={isOwner} />
      <UpdateHistory history={view.history} />
      <SupervisorUpdate view={view} owner={isOwner} />
    </>
  );
}

function ServerUpdate({
  view,
  owner,
}: {
  view: ManagedUpdatesView;
  owner: boolean;
}) {
  const { t } = useTranslation("system");
  const [reviewing, setReviewing] = useState(false);
  const operation = useMaintenanceOperation(
    (input: { version: string; password: string }, csrf: string) =>
      installManagedUpdate(input, csrf),
    "server-update",
  );
  const check = useUpdateCheck();
  const last = view.check;
  const offered = last?.available?.assessment.newer
    ? last.available
    : undefined;
  const busy = Boolean(view.pending) || Boolean(operation.jobId);
  return (
    <SystemSection
      title={t("updates.serverTitle")}
      description={t("updates.serverHint")}
      action={
        owner ? (
          <CheckUpdatesButton check={check} disabled={!view.configured} />
        ) : undefined
      }
    >
      <div className="grid gap-4">
        <UpdateCheckStatus view={view} checkError={check.error} />
        {view.pending ? <PendingUpdate view={view} owner={owner} /> : null}
        {operation.jobId ? (
          <DismissibleJob
            id={operation.jobId}
            onDismiss={operation.dismiss}
            className="grid gap-3 rounded-lg border p-4"
          >
            <UpdateProgress jobId={operation.jobId} />
          </DismissibleJob>
        ) : null}
        {!busy && offered ? (
          <AvailableRelease
            release={offered}
            owner={owner}
            onReview={() => setReviewing(true)}
          />
        ) : null}
        {!busy && last?.succeeded && !offered ? (
          <StatusText tone="success" className="text-sm">
            {t("updates.upToDate")}
          </StatusText>
        ) : null}
      </div>
      {reviewing && offered ? (
        <UpdateDialog
          release={offered}
          onClose={() => setReviewing(false)}
          onInstall={(password) => {
            operation.run(
              { version: offered.version, password },
              { onSuccess: () => setReviewing(false) },
            );
          }}
          pending={operation.pending}
          error={operation.error}
        />
      ) : null}
    </SystemSection>
  );
}

function useUpdateCheck() {
  const auth = useAuth();
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => checkManagedUpdates(auth.status?.csrfToken ?? ""),
    retry: false,
    onSuccess: () =>
      client.invalidateQueries({ queryKey: installationKeys.updates }),
  });
}

function CheckUpdatesButton({
  check,
  disabled,
}: {
  check: ReturnType<typeof useUpdateCheck>;
  disabled: boolean;
}) {
  const { t } = useTranslation("system");
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => check.mutate()}
      disabled={check.isPending || disabled}
    >
      <RefreshCw
        aria-hidden="true"
        className={check.isPending ? "motion-safe:animate-spin" : ""}
      />
      {check.isPending ? t("updates.checking") : t("updates.check")}
    </Button>
  );
}

/** When releases were last checked, and why a check failed. */
function UpdateCheckStatus({
  view,
  checkError,
}: {
  view: ManagedUpdatesView;
  checkError: Error | null;
}) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const last = view.check;
  return (
    <>
      {!view.configured ? (
        <Alert>
          <AlertDescription>{t("updates.notConfigured")}</AlertDescription>
        </Alert>
      ) : null}
      <p className="text-sm text-muted-foreground">
        {last
          ? t("updates.lastChecked", {
              time: formatDateTime(last.checkedAt, locale),
            })
          : t("updates.neverChecked")}
      </p>
      {checkError ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(checkError)}</AlertDescription>
        </Alert>
      ) : null}
      {last?.error ? (
        <Alert variant="destructive">
          <AlertTitle>{t("updates.checkFailed")}</AlertTitle>
          <AlertDescription>
            {t(`updates.releaseErrors.${releaseError(last.error.code)}`)}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

const releaseErrorCodes = [
  "release_not_configured",
  "metadata_expired",
  "metadata_unavailable",
  "unknown_release",
  "verification_failed",
  "provenance_failed",
] as const;

function releaseError(code: string) {
  return releaseErrorCodes.find((known) => known === code) ?? "other";
}

const requirementCodes = [
  "installed",
  "downgrade",
  "minimum_upgrade",
  "deployment_schema",
  "supervisor_protocol",
  "architecture",
  "proxy_image_missing",
  "tunnel_image_missing",
  "postgres_major",
  "postgres_unknown",
  "postgres_restart",
  "beta",
] as const;

function requirementText(t: T, code: string | undefined, detail: string) {
  const known = requirementCodes.find((value) => value === code);
  return known ? t(`updates.requirements.${known}`) : detail;
}

function AvailableRelease({
  release,
  owner,
  onReview,
}: {
  release: ManagedAvailableRelease;
  owner: boolean;
  onReview: () => void;
}) {
  const { t } = useTranslation("system");
  const assessment = release.assessment;
  return (
    <div className="grid gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">
          {t("updates.available", { version: release.version })}
        </p>
        <Badge variant={release.channel === "beta" ? "secondary" : "outline"}>
          {release.channel === "beta"
            ? t("updates.channels.beta")
            : t("updates.channels.stable")}
        </Badge>
      </div>
      {release.notes ? (
        <div className="grid gap-1 text-sm">
          {/* Plain text from the signed inventory, never rendered as HTML. */}
          <p className="whitespace-pre-line text-muted-foreground">
            {release.notes.summary}
          </p>
          <a
            href={release.notes.url}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex w-fit items-center gap-1 font-medium underline-offset-4 hover:underline focus-visible:underline"
          >
            {t("updates.releaseNotes")}
            <ExternalLink aria-hidden="true" className="size-3.5" />
          </a>
        </div>
      ) : null}
      {release.inheritedServer ? (
        <p className="text-xs text-muted-foreground">
          {t("updates.inherited", {
            commit: release.serverCommit.slice(0, 12),
          })}
        </p>
      ) : null}
      {assessment.blockers.length > 0 ? (
        <Alert>
          <AlertTitle>{t("updates.blockedTitle")}</AlertTitle>
          <AlertDescription>
            <ul className="grid gap-1">
              {assessment.blockers.map((blocker) => (
                <li key={blocker.code}>
                  {requirementText(t, blocker.code, blocker.detail)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {assessment.installable ? (
        owner ? (
          <Button className="w-fit" onClick={onReview}>
            {t("updates.review")}
          </Button>
        ) : (
          <OwnerOnly>{t("updates.ownerOnly")}</OwnerOnly>
        )
      ) : null}
    </div>
  );
}

function UpdateDialog({
  release,
  onClose,
  onInstall,
  pending,
  error,
}: {
  release: ManagedAvailableRelease;
  onClose: () => void;
  onInstall: (password: string) => void;
  pending: boolean;
  error: unknown;
}) {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const [password, setPassword] = useState("");
  // Planning is read-only, although the endpoint uses POST with CSRF.
  // Never reuse a prior preflight or refetch it in the background.
  const plan = useQuery({
    queryKey: [...installationKeys.updates, "plan", release.version],
    queryFn: () =>
      planManagedUpdate(release.version, auth.status?.csrfToken ?? ""),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const result: ManagedUpdatePlan | undefined = plan.data;
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t("updates.dialogTitle", { version: release.version })}
          </DialogTitle>
          <DialogDescription>{t("updates.dialogHint")}</DialogDescription>
        </DialogHeader>
        <ul className="grid list-disc gap-1.5 pl-5 text-sm">
          <li>{t("updates.explain.restart")}</li>
          <li>{t("updates.explain.screens")}</li>
          <li>{t("updates.explain.recoveryPoint")}</li>
          <li>{t("updates.explain.rollback")}</li>
        </ul>
        {plan.isPending ? <Loading label={t("updates.planning")} /> : null}
        {plan.error ? (
          <Alert variant="destructive">
            <AlertDescription>{apiErrorMessage(plan.error)}</AlertDescription>
          </Alert>
        ) : null}
        {result ? <PlanChecks plan={result} /> : null}
        {result?.installable ? (
          <form
            id="install-update"
            onSubmit={(event) => {
              event.preventDefault();
              if (password && result.installable && !plan.isFetching)
                onInstall(password);
            }}
          >
            <Field>
              <FieldLabel htmlFor="update-password">
                {t("updates.password")}
              </FieldLabel>
              <Input
                id="update-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <FieldDescription>{t("updates.passwordHint")}</FieldDescription>
            </Field>
          </form>
        ) : null}
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form="install-update"
            disabled={
              !result?.installable || plan.isFetching || !password || pending
            }
          >
            {pending ? t("updates.starting") : t("updates.install")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const checkTone: Record<"pass" | "warn" | "fail", Tone> = {
  pass: "success",
  warn: "warning",
  fail: "danger",
};

const planCheckIds = [
  "release",
  "compatibility",
  "provenance",
  "runtime",
  "jobs",
  "transactions",
  "deployment",
  "server",
  "rollback-image",
  "storage",
] as const;

const serviceNames = ["server", "postgres", "proxy", "tunnel"] as const;

function PlanChecks({ plan }: { plan: ManagedUpdatePlan }) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  return (
    <div className="grid gap-2">
      {plan.recoveryEstimateBytes > 0 ? (
        <p className="text-sm">
          {t("updates.recoveryEstimate", {
            size: formatBytes(plan.recoveryEstimateBytes, locale),
          })}
        </p>
      ) : null}
      <p className="text-sm">
        {t("updates.restarts", {
          services: plan.restarts
            .map((service) => {
              const name = serviceNames.find((known) => known === service);
              return name ? t(`updates.services.${name}`) : service;
            })
            .join(", "),
        })}
      </p>
      <ul
        className="grid gap-1.5 text-sm"
        aria-label={t("updates.checksLabel")}
      >
        {Array.from(
          new Map(
            plan.checks.map(
              (check) =>
                [
                  JSON.stringify([
                    check.id,
                    check.code,
                    check.status,
                    check.detail,
                  ]),
                  check,
                ] as const,
            ),
          ),
        ).map(([key, check]) => {
          const id = planCheckIds.find((known) => known === check.id);
          return (
            <li key={key} className="grid gap-0.5">
              <StatusText tone={checkTone[check.status]}>
                {id ? t(`updates.checks.${id}`) : check.id}
              </StatusText>
              {check.status !== "pass" && check.detail ? (
                <span className="pl-6 text-muted-foreground">
                  {requirementText(t, check.code, check.detail)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The stages of an update and where the job is. It shows steps, not a
 * percentage: the Supervisor reports what it does, not how long it takes.
 */
function UpdateProgress({ jobId }: { jobId: string }) {
  const { t } = useTranslation("system");
  const query = useQuery(installationQueries.job(jobId));
  const job = query.data;
  if (!job) return null;
  const current = stageOf(job);
  const finished = jobFinished(job);
  const restoring =
    current === "restoring-previous-version" ||
    Boolean(
      job.checkpoints?.some(
        (checkpoint) => checkpoint.name === "recovery-point-restored",
      ),
    );
  const index = stages.findIndex((stage) => stage === current);
  return (
    <ol className="grid gap-1.5 text-sm" aria-label={t("updates.stagesLabel")}>
      {stages.map((stage, position) => {
        const done =
          (finished && job.status === "succeeded") ||
          (index >= 0 && position < index);
        const active = !finished && position === index;
        const Icon = done ? CircleCheck : active ? CircleDot : Circle;
        return (
          <li
            key={stage}
            className="flex items-center gap-2"
            aria-current={active ? "step" : undefined}
          >
            <Icon
              aria-hidden="true"
              className={
                done
                  ? "size-4 text-[var(--tc-status-success)]"
                  : active
                    ? "size-4 text-[var(--tc-status-info)]"
                    : "size-4 text-muted-foreground"
              }
            />
            <span
              className={
                active ? "font-medium" : done ? "" : "text-muted-foreground"
              }
            >
              {t(`updates.stages.${stage}`)}
            </span>
          </li>
        );
      })}
      {restoring ? (
        <li
          className="flex items-center gap-2 font-medium"
          aria-current={finished ? undefined : "step"}
        >
          <CircleDot
            aria-hidden="true"
            className="size-4 text-[var(--tc-status-warning)]"
          />
          {t("updates.stages.restoring-previous-version")}
        </li>
      ) : null}
    </ol>
  );
}

function PendingUpdate({
  view,
  owner,
}: {
  view: ManagedUpdatesView;
  owner: boolean;
}) {
  const { t } = useTranslation("system");
  const pending = view.pending!;
  const status = useInstallationStatus();
  const running = Boolean(status.data?.maintenance);
  const recover = useMaintenanceOperation(
    (input: { password: string }, csrf: string) =>
      recoverManagedUpdate(input, csrf),
    "update-recover",
  );
  const [password, setPassword] = useState("");
  const failed = pending.phase === "rollback-failed";
  const committing = pending.phase === "committing";
  return (
    <div className="grid gap-3 rounded-lg border p-4">
      <p className="font-medium">
        {t("updates.pendingTitle", { from: pending.from, to: pending.to })}
      </p>
      <UpdateProgress jobId={pending.jobId} />
      {failed ? (
        <Alert variant="destructive">
          <AlertTitle>{t("updates.rollbackFailedTitle")}</AlertTitle>
          <AlertDescription>{t("updates.rollbackFailed")}</AlertDescription>
        </Alert>
      ) : null}
      {(failed || !running) && owner && !recover.jobId ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (password) recover.run({ password });
          }}
        >
          <p className="text-sm text-muted-foreground">
            {t(committing ? "updates.reconnecting" : "updates.recoverHint")}
          </p>
          <Field>
            <FieldLabel htmlFor="recover-password">
              {t("updates.password")}
            </FieldLabel>
            <Input
              id="recover-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <Button
            type="submit"
            className="w-fit"
            disabled={!password || recover.pending}
          >
            {t(
              committing
                ? "updates.stages.completing-update"
                : "updates.recover",
            )}
          </Button>
          <p className="text-xs text-muted-foreground">
            {t("updates.recoverLocal")}
          </p>
          <HostCommand command="sudo tilecast-admin update recover" />
        </form>
      ) : null}
      {recover.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(recover.error)}</AlertDescription>
        </Alert>
      ) : null}
      {recover.jobId ? <WatchedJob id={recover.jobId} /> : null}
    </div>
  );
}

const versionPattern =
  /^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})(-beta\.[1-9][0-9]{0,3})?$/;

function makePolicySchema(t: T) {
  return z
    .object({
      channel: z.enum(["stable", "beta"]),
      pinnedVersion: z.string().trim(),
      automaticChecks: z.boolean(),
    })
    .superRefine((value, context) => {
      if (value.pinnedVersion && !versionPattern.test(value.pinnedVersion))
        context.addIssue({
          code: "custom",
          path: ["pinnedVersion"],
          message: t("updates.policy.pinInvalid"),
        });
      if (value.channel === "stable" && value.pinnedVersion.includes("-beta."))
        context.addIssue({
          code: "custom",
          path: ["pinnedVersion"],
          message: t("updates.policy.pinBeta"),
        });
    });
}

type PolicyValues = z.infer<ReturnType<typeof makePolicySchema>>;

function ReleasePolicy({
  view,
  owner,
}: {
  view: ManagedUpdatesView;
  owner: boolean;
}) {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const client = useQueryClient();
  const form = useForm<PolicyValues>({
    resolver: zodResolver(makePolicySchema(t)),
    values: {
      channel: view.policy.channel,
      pinnedVersion: view.policy.pinnedVersion ?? "",
      automaticChecks: view.policy.automaticChecks,
    },
  });
  const save = useMutation({
    mutationFn: (values: PolicyValues) =>
      setManagedUpdatePolicy(
        {
          channel: values.channel,
          pinnedVersion: values.pinnedVersion || undefined,
          automaticChecks: values.automaticChecks,
        },
        auth.status?.csrfToken ?? "",
      ),
    retry: false,
    onSuccess: () =>
      client.invalidateQueries({ queryKey: installationKeys.updates }),
  });
  const channel = form.watch("channel");
  return (
    <SystemSection
      title={t("updates.policy.title")}
      description={t("updates.policy.hint")}
    >
      <form
        className="grid max-w-xl gap-4"
        onSubmit={(event) =>
          void form.handleSubmit((values) => save.mutate(values))(event)
        }
      >
        <FieldGroup>
          <Field>
            <FieldLabel id="release-channel">
              {t("updates.policy.channel")}
            </FieldLabel>
            <RadioGroup
              aria-labelledby="release-channel"
              value={channel}
              onValueChange={(value) =>
                form.setValue("channel", value === "beta" ? "beta" : "stable", {
                  shouldDirty: true,
                })
              }
              disabled={!owner}
            >
              {(["stable", "beta"] as const).map((value) => (
                <label key={value} className="flex items-start gap-2 text-sm">
                  <RadioGroupItem value={value} />
                  <span className="grid gap-0.5">
                    <span className="font-medium">
                      {t(`updates.channels.${value}`)}
                    </span>
                    <span className="text-muted-foreground">
                      {t(`updates.policy.${value}Hint`)}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          </Field>
          <Field data-invalid={Boolean(form.formState.errors.pinnedVersion)}>
            <FieldLabel htmlFor="release-pin">
              {t("updates.policy.pin")}
            </FieldLabel>
            <Input
              id="release-pin"
              placeholder="0.29.0"
              disabled={!owner}
              {...form.register("pinnedVersion")}
            />
            <FieldDescription>{t("updates.policy.pinHint")}</FieldDescription>
            <FieldError>
              {form.formState.errors.pinnedVersion?.message}
            </FieldError>
          </Field>
          <Field orientation="horizontal">
            <Switch
              id="automatic-checks"
              checked={form.watch("automaticChecks")}
              onCheckedChange={(checked) =>
                form.setValue("automaticChecks", checked, { shouldDirty: true })
              }
              disabled={!owner}
            />
            <FieldLabel htmlFor="automatic-checks">
              {t("updates.policy.automatic")}
            </FieldLabel>
          </Field>
          <FieldDescription>
            {t("updates.policy.automaticHint")}
          </FieldDescription>
        </FieldGroup>
        {save.error ? (
          <Alert variant="destructive">
            <AlertDescription>{apiErrorMessage(save.error)}</AlertDescription>
          </Alert>
        ) : null}
        {owner ? (
          <Button
            type="submit"
            className="w-fit"
            disabled={!form.formState.isDirty || save.isPending}
          >
            {t("updates.policy.save")}
          </Button>
        ) : (
          <OwnerOnly />
        )}
      </form>
    </SystemSection>
  );
}

const results = [
  "committed",
  "rolled-back",
  "failed",
  "interrupted",
  "rollback-failed",
  "in-progress",
] as const;

const resultTone: Record<(typeof results)[number], Tone> = {
  committed: "success",
  "rolled-back": "warning",
  failed: "danger",
  interrupted: "warning",
  "rollback-failed": "danger",
  "in-progress": "info",
};

function UpdateHistory({ history }: { history: ManagedUpdateResult[] }) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  return (
    <SystemSection
      title={t("updates.historyTitle")}
      description={t("updates.historyHint")}
    >
      {history.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("updates.historyEmpty")}
        </p>
      ) : (
        <ul className="grid gap-3">
          {history.map((entry) => {
            const result = results.find((known) => known === entry.result);
            return (
              <li
                key={entry.id}
                className="grid gap-1 rounded-lg border p-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {t("updates.historyEntry", {
                      from: entry.from,
                      to: entry.to,
                    })}
                  </span>
                  <StatusText tone={result ? resultTone[result] : "neutral"}>
                    {result ? t(`updates.results.${result}`) : entry.result}
                  </StatusText>
                </div>
                <span className="text-muted-foreground">
                  {formatDateTime(entry.finishedAt, locale)}
                </span>
                {entry.result !== "committed" && entry.message ? (
                  <span className="text-muted-foreground">{entry.message}</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </SystemSection>
  );
}

function SupervisorUpdate({
  view,
  owner,
}: {
  view: ManagedUpdatesView;
  owner: boolean;
}) {
  const { t } = useTranslation("system");
  const supervisor = view.supervisor;
  const operation = useMaintenanceOperation(
    (input: { version: string; password: string }, csrf: string) =>
      updateManagedSupervisor(input, csrf),
    "supervisor-update",
  );
  const available = supervisor.available?.newer
    ? supervisor.available
    : undefined;
  const installable = available && !supervisor.pending && !operation.jobId;
  return (
    <SystemSection
      title={t("updates.supervisor.title")}
      description={t("updates.supervisor.hint")}
    >
      <div className="grid gap-3">
        <FactList
          facts={[
            {
              label: t("updates.supervisor.version"),
              value: supervisor.version,
            },
            {
              label: t("updates.supervisor.protocol"),
              value: String(supervisor.protocol),
            },
          ]}
        />
        {supervisor.pending ? (
          <StatusText tone="info" className="text-sm">
            {t("updates.supervisor.pending")}
          </StatusText>
        ) : null}
        {supervisor.last ? (
          <LastSupervisorUpdate last={supervisor.last} />
        ) : null}
        {supervisor.development ? (
          <p className="text-sm text-muted-foreground">
            {t("updates.supervisor.development")}
          </p>
        ) : null}
        {installable && owner ? (
          <SupervisorInstallForm
            available={available}
            pending={operation.pending}
            onInstall={(password) =>
              operation.run({ version: available.version, password })
            }
          />
        ) : null}
        {installable && !owner ? <OwnerOnly /> : null}
        {operation.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {apiErrorMessage(operation.error)}
            </AlertDescription>
          </Alert>
        ) : null}
        {operation.jobId ? (
          <DismissibleJob id={operation.jobId} onDismiss={operation.dismiss} />
        ) : null}
      </div>
    </SystemSection>
  );
}

type SupervisorView = ManagedUpdatesView["supervisor"];

const supervisorResultKeys = {
  succeeded: "updates.supervisor.lastSucceeded",
  "rolled-back": "updates.supervisor.lastRolledBack",
} as const;

function LastSupervisorUpdate({
  last,
}: {
  last: NonNullable<SupervisorView["last"]>;
}) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const key =
    last.result === "succeeded" || last.result === "rolled-back"
      ? supervisorResultKeys[last.result]
      : "updates.supervisor.lastFailed";
  return (
    <p className="text-sm text-muted-foreground">
      {t(key, {
        version: last.to,
        time: formatDateTime(last.finishedAt, locale),
      })}
    </p>
  );
}

function SupervisorInstallForm({
  available,
  pending,
  onInstall,
}: {
  available: NonNullable<SupervisorView["available"]>;
  pending: boolean;
  onInstall: (password: string) => void;
}) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const [password, setPassword] = useState("");
  return (
    <form
      className="grid max-w-md gap-3 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (password) onInstall(password);
      }}
    >
      <p className="font-medium">
        {t("updates.supervisor.available", {
          version: available.version,
          size: formatBytes(available.sizeBytes, locale),
        })}
      </p>
      <p className="text-sm text-muted-foreground">
        {t("updates.supervisor.explain")}
      </p>
      <Field>
        <FieldLabel htmlFor="supervisor-password">
          {t("updates.password")}
        </FieldLabel>
        <Input
          id="supervisor-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
      <Button type="submit" className="w-fit" disabled={!password || pending}>
        {t("updates.supervisor.install")}
      </Button>
    </form>
  );
}
