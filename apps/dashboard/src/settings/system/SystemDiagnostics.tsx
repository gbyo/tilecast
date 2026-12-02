import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, RefreshCw, Stethoscope, Wrench } from "lucide-react";
import { api } from "../../api/client";
import type {
  InstallationStatus,
  ManagedIssue,
  ManagedJob,
  ManagedRestartTarget,
} from "../../api/domains/installation";
import { useCapabilities } from "../../auth/capabilities";
import { useConfirm } from "../../components/ConfirmDialog";
import {
  installationKeys,
  installationQueries,
  isReconnecting,
  jobBusy,
  jobFinished,
} from "../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { formatDateTime } from "../../lib/dateTime";
import { writeTextToClipboard } from "../../lib/clipboard";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/ui/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import {
  NativeSelect,
  NativeSelectOption,
} from "../../components/ui/native-select";
import { toast } from "../../components/ui/toast";
import { MosaicPanel } from "../../mosaic/MosaicPanel";
import { SystemPanel } from "../SettingsOperations";
import { MaintenanceJobView, WatchedJob, useJobTitle } from "./MaintenanceJob";
import {
  ConnectionNotice,
  HostCommand,
  Loading,
  OwnerOnly,
  StatusText,
  SystemSection,
  useInstallationStatus,
  type Tone,
} from "./shared";
import {
  issueFamily,
  issueImpact,
  sortIssues,
  type IssueImpact,
} from "./issues";
import { useMaintenanceOperation } from "./useOperation";

const impactTone: Record<IssueImpact, Tone> = {
  running: "success",
  degraded: "warning",
  down: "danger",
};

type Repair = "repair" | "restart";

function IssueRow({
  issue,
  canRepair,
  operations,
  busy,
  onRepair,
}: {
  issue: ManagedIssue;
  canRepair: boolean;
  operations: readonly string[];
  busy: boolean;
  onRepair: (repair: Repair, issue: ManagedIssue) => void;
}) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const family = issueFamily(issue);
  const values = {
    service: t(
      `services.${issue.service === "postgres" ? "database" : "server"}`,
    ),
    free: formatBytes(issue.freeBytes ?? 0, locale),
  };
  const impact = issueImpact(issue);
  const repairs = (issue.repairs ?? []).filter(
    (repair): repair is Repair => repair === "repair" || repair === "restart",
  );
  const available = new Set(operations);
  return (
    <li className="grid gap-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <StatusText
          tone={issue.severity === "critical" ? "danger" : "warning"}
          className="font-medium"
        >
          {family ? t(`issues.${family}.title`, values) : issue.title}
        </StatusText>
        <span className="text-xs text-muted-foreground">
          {t("issues.since", { date: formatDateTime(issue.since, locale) })}
        </span>
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-[minmax(8rem,10rem)_1fr]">
        <dt className="text-muted-foreground">{t("issues.why")}</dt>
        <dd>
          {family
            ? t(`issues.${family}.impact`, values)
            : t("issues.unknownImpact")}
        </dd>
        <dt className="text-muted-foreground">{t("issues.availability")}</dt>
        <dd>
          <StatusText tone={impactTone[impact]}>
            {t(`issues.impact.${impact}`)}
          </StatusText>
        </dd>
        <dt className="text-muted-foreground">{t("issues.whatToDo")}</dt>
        <dd>
          {family
            ? t(`issues.${family}.action`, values)
            : t("issues.unknownAction")}
        </dd>
      </dl>
      {repairs.length > 0 ? (
        canRepair ? (
          <div className="flex flex-wrap gap-2">
            {repairs.map((repair) => (
              <Button
                key={repair}
                variant="secondary"
                size="sm"
                disabled={busy || !available.has(repair)}
                onClick={() => onRepair(repair, issue)}
              >
                <Wrench aria-hidden="true" />
                {t(`repairs.${repair}.action`)}
              </Button>
            ))}
          </div>
        ) : (
          <OwnerOnly />
        )
      ) : null}
    </li>
  );
}

function JobHistory({ active }: { active: boolean }) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const title = useJobTitle();
  const query = useQuery(installationQueries.jobs(active));
  const [open, setOpen] = useState<string>();
  if (query.error)
    return (
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
      </Alert>
    );
  if (!query.data) return <Loading label={t("jobs.loadingHistory")} />;
  if (query.data.length === 0)
    return <p className="text-sm text-muted-foreground">{t("jobs.none")}</p>;
  const tone = (job: ManagedJob): Tone =>
    job.status === "succeeded"
      ? "success"
      : job.status === "failed"
        ? "danger"
        : job.status === "interrupted"
          ? "warning"
          : "info";
  return (
    <ul className="divide-y divide-border rounded-xl bg-muted/40 px-4">
      {query.data.map((job) => (
        <li key={job.id} className="py-3">
          <Collapsible
            open={open === job.id}
            onOpenChange={(next) => setOpen(next ? job.id : undefined)}
          >
            <CollapsibleTrigger className="flex w-full flex-wrap items-center justify-between gap-2 text-left text-sm">
              <span className="font-medium">{title(job)}</span>
              <span className="flex items-center gap-3 text-muted-foreground">
                <span>{formatDateTime(job.createdAt, locale)}</span>
                <StatusText tone={tone(job)}>
                  {t(`jobs.status.${job.status}`)}
                </StatusText>
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="pt-3">
                <MaintenanceJobView job={job} />
              </div>
            </CollapsibleContent>
          </Collapsible>
        </li>
      ))}
    </ul>
  );
}

function Logs() {
  const { t } = useTranslation("system");
  const [service, setService] = useState<"server" | "postgres">("server");
  const [tail, setTail] = useState(200);
  const [shown, setShown] = useState(false);
  const query = useQuery({
    ...installationQueries.logs(service, tail),
    enabled: shown,
  });
  if (!shown)
    return (
      <Button
        variant="secondary"
        className="w-fit"
        onClick={() => setShown(true)}
      >
        {t("logs.show")}
      </Button>
    );
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">
          <span className="text-muted-foreground">{t("logs.service")}</span>
          <NativeSelect
            value={service}
            onChange={(event) =>
              setService(
                event.target.value === "postgres" ? "postgres" : "server",
              )
            }
          >
            <NativeSelectOption value="server">
              {t("services.server")}
            </NativeSelectOption>
            <NativeSelectOption value="postgres">
              {t("services.database")}
            </NativeSelectOption>
          </NativeSelect>
        </label>
        <label className="grid gap-1 text-sm">
          <span className="text-muted-foreground">{t("logs.lines")}</span>
          <NativeSelect
            value={String(tail)}
            onChange={(event) => setTail(Number(event.target.value))}
          >
            {[100, 200, 500, 1000].map((value) => (
              <NativeSelectOption key={value} value={String(value)}>
                {value}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <Button
          variant="ghost"
          size="sm"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw aria-hidden="true" />
          {t("common.refresh")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!query.data}
          onClick={() => {
            void writeTextToClipboard(query.data?.lines.join("\n") ?? "").then(
              (ok) =>
                toast.add({
                  title: ok ? t("logs.copied") : t("logs.copyFailed"),
                  type: ok ? "success" : "error",
                }),
            );
          }}
        >
          <Copy aria-hidden="true" />
          {t("logs.copy")}
        </Button>
      </div>
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : !query.data ? (
        <Loading label={t("logs.loading")} />
      ) : (
        <>
          <pre
            tabIndex={0}
            aria-label={t("logs.outputLabel", {
              service:
                service === "postgres"
                  ? t("services.database")
                  : t("services.server"),
            })}
            className="max-h-96 overflow-auto rounded-xl bg-muted/60 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words"
          >
            {query.data.lines.length > 0
              ? query.data.lines.join("\n")
              : t("logs.empty")}
          </pre>
          <p className="text-xs text-muted-foreground">
            {query.data.truncated
              ? t("logs.truncated")
              : t("logs.redactedHint")}
          </p>
        </>
      )}
    </div>
  );
}

function Checks() {
  const { t } = useTranslation("system");
  const client = useQueryClient();
  const [requested, setRequested] = useState(false);
  const query = useQuery({
    ...installationQueries.diagnostics(),
    enabled: requested,
  });
  const tone: Record<string, Tone> = {
    pass: "success",
    warn: "warning",
    fail: "danger",
    skip: "neutral",
  };
  return (
    <div className="grid gap-3">
      <Button
        variant="secondary"
        className="w-fit"
        disabled={query.isFetching}
        onClick={() => {
          if (requested)
            void client.invalidateQueries({
              queryKey: installationKeys.diagnostics,
            });
          setRequested(true);
        }}
      >
        <Stethoscope aria-hidden="true" />
        {query.isFetching ? t("diagnostics.running") : t("diagnostics.run")}
      </Button>
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : null}
      {query.data ? (
        <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
          {query.data.checks.map((check) => (
            <li key={check.id}>
              <StatusText tone={tone[check.status] ?? "neutral"}>
                {t(`diagnostics.checks.${checkName(check.id)}`, {
                  id: check.id,
                })}{" "}
                — {t(`diagnostics.results.${check.status}`)}
              </StatusText>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const namedChecks = {
  state: "state",
  deployment: "deployment",
  release: "release",
  secrets: "secrets",
  systemd: "systemd",
  docker: "runtime",
  services: "services",
  readiness: "readiness",
  "server-link": "link",
  "disk-state": "diskState",
  "disk-docker": "diskRuntime",
  "service-server": "serviceServer",
  "service-postgres": "serviceDatabase",
  "unit-docker.service": "runtimeUnit",
  "unit-tilecast-supervisor.service": "supervisorUnit",
} as const;
function checkName(
  id: string,
): (typeof namedChecks)[keyof typeof namedChecks] | "other" {
  return id in namedChecks
    ? namedChecks[id as keyof typeof namedChecks]
    : "other";
}

function Unavailable() {
  const { t } = useTranslation("system");
  return (
    <p className="text-sm text-muted-foreground">{t("common.unavailable")}</p>
  );
}

function restartTargetFor(issue?: ManagedIssue): ManagedRestartTarget {
  if (issue?.service === "postgres" || issue?.service === "server")
    return issue.service;
  return "all";
}

function CurrentJob({ id, onDismiss }: { id: string; onDismiss: () => void }) {
  const { t } = useTranslation("system");
  const query = useQuery(installationQueries.job(id));
  const ended =
    (query.data && jobFinished(query.data)) ||
    (query.error && !isReconnecting(query.error));
  return (
    <div className="grid gap-3 rounded-xl bg-muted/40 p-4">
      <WatchedJob id={id} />
      {ended ? (
        <Button variant="ghost" size="sm" className="w-fit" onClick={onDismiss}>
          {t("common.dismiss")}
        </Button>
      ) : null}
    </div>
  );
}

function IssueList({
  issues,
  connected,
  canRepair,
  operations,
  busy,
  onRepair,
}: {
  issues: ManagedIssue[];
  connected: boolean;
  canRepair: boolean;
  operations: readonly string[];
  busy: boolean;
  onRepair: (kind: Repair, issue: ManagedIssue) => void;
}) {
  const { t } = useTranslation("system");
  if (!connected)
    return (
      <p className="text-sm text-muted-foreground">{t("issues.unavailable")}</p>
    );
  if (issues.length === 0)
    return (
      <Empty className="rounded-xl bg-muted/40 py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Stethoscope aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{t("issues.noneTitle")}</EmptyTitle>
          <EmptyDescription>{t("issues.noneDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <ul className="divide-y divide-border">
      {issues.map((issue) => (
        <IssueRow
          key={issue.key}
          issue={issue}
          canRepair={canRepair}
          operations={operations}
          busy={busy || !connected}
          onRepair={onRepair}
        />
      ))}
    </ul>
  );
}

function RepairActions({
  isOwner,
  busy,
  canRepair,
  canRestart,
  onRepair,
  onRestart,
}: {
  isOwner: boolean;
  busy: boolean;
  canRepair: boolean;
  canRestart: boolean;
  onRepair: () => void;
  onRestart: (service: ManagedRestartTarget) => void;
}) {
  const { t } = useTranslation("system");
  return (
    <>
      {isOwner ? (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={busy || !canRepair}
            onClick={onRepair}
          >
            {t("repairs.repair.action")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy || !canRestart}
            onClick={() => onRestart("server")}
          >
            {t("repairs.restartServer")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy || !canRestart}
            onClick={() => onRestart("postgres")}
          >
            {t("repairs.restartDatabase")}
          </Button>
        </div>
      ) : (
        <OwnerOnly />
      )}
      <div className="grid gap-2 text-sm text-muted-foreground">
        {isOwner && (!canRepair || !canRestart) ? (
          <p>{t("common.unavailable")}</p>
        ) : null}
        <p>{t("repairs.hostOnly")}</p>
        <HostCommand command="sudo tilecast-admin stop" />
      </div>
    </>
  );
}

function LogsAccess({
  isOwner,
  supported,
}: {
  isOwner: boolean;
  supported: boolean;
}) {
  if (!isOwner) return <OwnerOnly />;
  return supported ? <Logs /> : <Unavailable />;
}

/** The Supervisor-backed part of Diagnostics on a Managed installation. */
function ManagedDiagnostics({
  data,
  failed,
}: {
  data: InstallationStatus;
  failed: boolean;
}) {
  const { t } = useTranslation("system");
  const { isOwner } = useCapabilities();
  const { confirm, dialog } = useConfirm();
  const connected = !failed && data.connection?.state === "connected";
  const supported = (name: string) =>
    connected && data.operations.some((operation) => operation === name);
  const operation = useMaintenanceOperation(
    (
      input:
        { kind: "repair" } | { kind: "restart"; service: ManagedRestartTarget },
      csrf: string,
    ) =>
      input.kind === "repair"
        ? api.repairInstallation(csrf)
        : api.restartServices(input.service, csrf),
  );
  const watched = operation.jobId;
  const watchedQuery = useQuery({
    ...installationQueries.job(watched ?? ""),
    enabled: watched !== undefined,
  });
  const busy =
    operation.pending ||
    data.maintenance ||
    jobBusy(watched, watchedQuery.data, watchedQuery.error);

  const restart = async (service: ManagedRestartTarget) => {
    const ok = await confirm({
      title: t("repairs.restart.confirmTitle", {
        service: t(`repairs.targets.${service}`),
      }),
      body: t("repairs.restart.confirmBody"),
      action: t("repairs.restart.action"),
    });
    if (ok) operation.run({ kind: "restart", service });
  };

  const repair = async () => {
    const ok = await confirm({
      title: t("repairs.repair.confirmTitle"),
      body: t("repairs.repair.confirmBody"),
      action: t("repairs.repair.action"),
    });
    if (ok) operation.run({ kind: "repair" });
  };

  const startRepair = (kind: Repair, issue?: ManagedIssue) =>
    kind === "repair" ? repair() : restart(restartTargetFor(issue));

  return (
    <>
      {dialog}
      {watched ? (
        <SystemSection title={t("diagnostics.currentTitle")}>
          <CurrentJob id={watched} onDismiss={operation.dismiss} />
        </SystemSection>
      ) : null}
      {operation.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {apiErrorMessage(operation.error)}
          </AlertDescription>
        </Alert>
      ) : null}
      <SystemSection title={t("issues.title")} description={t("issues.hint")}>
        <IssueList
          issues={sortIssues(data.issues)}
          connected={connected}
          canRepair={isOwner}
          operations={data.operations}
          busy={busy}
          onRepair={(kind, target) => void startRepair(kind, target)}
        />
      </SystemSection>
      <SystemSection title={t("repairs.title")} description={t("repairs.hint")}>
        <RepairActions
          isOwner={isOwner}
          busy={busy}
          canRepair={supported("repair")}
          canRestart={supported("restart")}
          onRepair={() => void repair()}
          onRestart={(service) => void restart(service)}
        />
      </SystemSection>
      <SystemSection
        title={t("jobs.historyTitle")}
        description={t("jobs.historyHint")}
      >
        {supported("jobs") ? <JobHistory active={busy} /> : <Unavailable />}
      </SystemSection>
      <SystemSection
        title={t("diagnostics.title")}
        description={t("diagnostics.hint")}
      >
        {supported("diagnostics") ? <Checks /> : <Unavailable />}
      </SystemSection>
      <SystemSection title={t("logs.title")} description={t("logs.hint")}>
        <LogsAccess isOwner={isOwner} supported={supported("logs")} />
      </SystemSection>
    </>
  );
}

/**
 * Diagnostics and repairs: what went wrong, why it matters, whether Tilecast
 * keeps running, what to do, and the repairs that are safe to start from a
 * browser. Stopping Tilecast stays on the host, because a stopped Server
 * cannot be started again from Studio.
 */
export function SystemDiagnostics() {
  const { t } = useTranslation("system");
  const { can } = useCapabilities();
  const status = useInstallationStatus();
  const data = status.data;

  return (
    <div className="grid gap-10 pt-2">
      <ConnectionNotice status={data} error={status.error} />
      {data?.method === "managed" ? (
        <ManagedDiagnostics data={data} failed={Boolean(status.error)} />
      ) : data ? (
        <SystemSection
          title={t("diagnostics.containerTitle")}
          description={t("diagnostics.containerHint")}
        >
          {null}
        </SystemSection>
      ) : null}
      <SystemSection
        title={t("diagnostics.applicationTitle")}
        description={t("diagnostics.applicationHint")}
      >
        <SystemPanel canManage={can("system.manage")} />
      </SystemSection>
      {can("system.manage") ? <MosaicPanel /> : null}
    </div>
  );
}
