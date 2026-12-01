import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { InstallationStatus } from "../../api/domains/installation";
import { installationQueries } from "../../data/installation";
import { useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { formatDateTime } from "../../lib/dateTime";
import {
  ConnectionNotice,
  FactList,
  FactListSkeleton,
  PageLink,
  StatusText,
  SystemSection,
  useInstallationStatus,
  type Fact,
  type Tone,
} from "./shared";
import { WatchedJob } from "./MaintenanceJob";
import { issueFamily, sortIssues } from "./issues";
import { formatUptime } from "./format";

const healthTone: Record<InstallationStatus["health"], Tone> = {
  healthy: "success",
  attention: "warning",
  critical: "danger",
  unknown: "neutral",
};

export function useReleaseFacts(status: InstallationStatus | undefined) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  if (!status) return [];
  const release = status.release;
  const verification: Record<typeof release.verification, [Tone, string]> = {
    verified: ["success", t("release.verified")],
    unverified: ["warning", t("release.unverified")],
    not_applicable: ["neutral", t("release.notApplicable")],
    unknown: ["neutral", t("release.unknown")],
  };
  const [tone, label] = verification[release.verification];
  const facts: Fact[] = [
    { label: t("facts.version"), value: release.version },
    {
      label: t("facts.channel"),
      value: t(
        `release.channels.${release.channel === "beta" ? "beta" : release.channel === "stable" ? "stable" : "development"}`,
      ),
    },
    {
      label: t("facts.verification"),
      value: <StatusText tone={tone}>{label}</StatusText>,
      hint:
        release.verification === "verified" && release.verifiedAt
          ? t("release.verifiedAt", {
              date: formatDateTime(release.verifiedAt, locale),
            })
          : release.verification === "not_applicable"
            ? t("release.notApplicableHint")
            : release.verification === "unverified"
              ? t("release.unverifiedHint")
              : undefined,
    },
  ];
  return facts;
}

export function SystemOverview() {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const status = useInstallationStatus();
  const storage = useQuery(installationQueries.storage());
  const releaseFacts = useReleaseFacts(status.data);
  const data = status.data;
  const managed = data?.method === "managed";
  const issues = sortIssues(data?.issues ?? []);
  const dataFilesystem = storage.data?.filesystems.find(
    (fs) => fs.id === "data",
  );

  return (
    <div className="grid gap-8 pt-2">
      <ConnectionNotice status={data} error={status.error} />
      {!data ? (
        status.isPending ? (
          <FactListSkeleton rows={5} />
        ) : null
      ) : (
        <>
          <section aria-labelledby="system-health" className="grid gap-2">
            <h3
              id="system-health"
              className="text-lg font-semibold tracking-tight"
            >
              <StatusText tone={healthTone[data.health]} className="gap-2">
                {t(`health.${data.health}.title`)}
              </StatusText>
            </h3>
            <p className="max-w-prose text-sm text-muted-foreground">
              {managed
                ? t(`health.${data.health}.managed`)
                : t(`health.${data.health}.container`)}
            </p>
          </section>

          {data.runningJob ? (
            <SystemSection
              title={t("overview.maintenanceTitle")}
              description={t("overview.maintenanceHint")}
            >
              <div className="rounded-xl bg-muted/40 p-4">
                <WatchedJob id={data.runningJob.id} />
              </div>
            </SystemSection>
          ) : null}

          {issues.length > 0 ? (
            <SystemSection
              title={t("overview.issuesTitle", { count: issues.length })}
              action={
                <PageLink to="/settings/system/diagnostics">
                  {t("overview.reviewIssues")}
                </PageLink>
              }
            >
              <ul className="divide-y divide-border rounded-xl bg-muted/40 px-4">
                {issues.slice(0, 3).map((issue) => {
                  const family = issueFamily(issue);
                  return (
                    <li key={issue.key} className="py-3 text-sm">
                      <StatusText
                        tone={
                          issue.severity === "critical" ? "danger" : "warning"
                        }
                      >
                        {family
                          ? t(`issues.${family}.title`, {
                              service: t(
                                `services.${issue.service === "postgres" ? "database" : "server"}`,
                              ),
                              free: "",
                            })
                          : issue.title}
                      </StatusText>
                    </li>
                  );
                })}
              </ul>
            </SystemSection>
          ) : null}

          <SystemSection title={t("overview.installationTitle")}>
            <FactList
              facts={[
                {
                  label: t("facts.method"),
                  value: managed ? t("method.managed") : t("method.container"),
                  hint: managed
                    ? t("method.managedHint")
                    : t("method.containerHint"),
                },
                ...releaseFacts,
                ...(data.supervisor?.version
                  ? [
                      {
                        label: t("facts.supervisorVersion"),
                        value: data.supervisor.version,
                      },
                    ]
                  : []),
                {
                  label: t("facts.uptime"),
                  value: formatUptime(data.server.uptimeSeconds, locale),
                },
              ]}
            />
          </SystemSection>

          <SystemSection
            title={t("overview.servicesTitle")}
            description={t("overview.servicesHint")}
          >
            <FactList
              facts={[
                {
                  label: t("services.server"),
                  value: (
                    <StatusText tone="success">
                      {t("services.states.running")}
                    </StatusText>
                  ),
                },
                {
                  label: t("services.database"),
                  value: (() => {
                    const ok =
                      data.checks.find((check) => check.id === "database")
                        ?.status === "pass";
                    return (
                      <StatusText tone={ok ? "success" : "danger"}>
                        {ok
                          ? t("services.states.running")
                          : t("services.states.unavailable")}
                      </StatusText>
                    );
                  })(),
                },
                ...(data.checks.some(
                  (check) => check.id === "media" && check.status !== "skip",
                )
                  ? [
                      {
                        label: t("services.media"),
                        value: (() => {
                          const ok =
                            data.checks.find((check) => check.id === "media")
                              ?.status === "pass";
                          return (
                            <StatusText tone={ok ? "success" : "danger"}>
                              {ok
                                ? t("services.states.ready")
                                : t("services.states.unavailable")}
                            </StatusText>
                          );
                        })(),
                      },
                    ]
                  : []),
                ...(managed
                  ? [
                      {
                        label: t("services.supervisor"),
                        value: (
                          <StatusText
                            tone={
                              data.connection?.state === "connected"
                                ? "success"
                                : data.connection?.state === "incompatible"
                                  ? "warning"
                                  : "neutral"
                            }
                          >
                            {t(
                              `connection.state.${data.connection?.state ?? "unavailable"}`,
                            )}
                          </StatusText>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          </SystemSection>

          {dataFilesystem ? (
            <SystemSection
              title={t("overview.storageTitle")}
              action={
                <PageLink to="/settings/system/storage">
                  {t("overview.openStorage")}
                </PageLink>
              }
            >
              <FactList
                facts={[
                  {
                    label: t("storage.freeSpace"),
                    value: t("storage.freeOfTotal", {
                      free: formatBytes(dataFilesystem.freeBytes, locale),
                      total: formatBytes(dataFilesystem.totalBytes, locale),
                    }),
                    hint: storage.data?.low ? t("storage.lowHint") : undefined,
                  },
                ]}
              />
            </SystemSection>
          ) : null}
        </>
      )}
    </div>
  );
}
