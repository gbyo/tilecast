import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { ResourceReport } from "../../api/domains/installation";
import { installationQueries } from "../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { TuningControls } from "./TuningControls";
import { FactList, FactListSkeleton, SystemSection, type Fact } from "./shared";
import { formatPercent } from "./format";

type Container = NonNullable<ResourceReport["containers"]>[number];

/**
 * What Tilecast uses, kept apart from what the host has: the Server's own
 * measurements, the container runtime's measurement of each Tilecast
 * container, and the host capacity.
 */
export function SystemPerformance() {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const query = useQuery(installationQueries.resources());
  const report = query.data;
  const numberFormat = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const number = (value: number) => numberFormat.format(value);

  const container = (item: Container): Fact => ({
    label: t(`services.${item.service === "postgres" ? "database" : "server"}`),
    value: t("performance.containerUse", {
      memory: formatBytes(item.memoryBytes, locale),
      cpu:
        item.cpuPercent == null
          ? t("performance.notMeasured")
          : formatPercent(item.cpuPercent / 100, locale),
    }),
    hint: item.memoryLimitBytes
      ? t("performance.memoryLimit", {
          limit: formatBytes(item.memoryLimitBytes, locale),
        })
      : undefined,
  });

  return (
    <div className="grid gap-8 pt-2">
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : null}
      <SystemSection
        title={t("performance.tilecastTitle")}
        description={t("performance.tilecastHint")}
      >
        {report ? (
          <FactList
            facts={[
              {
                label: t("performance.serverMemory"),
                value: formatBytes(report.process.heapBytes, locale),
                hint: t("performance.serverMemoryHint", {
                  reserved: formatBytes(report.process.reservedBytes, locale),
                }),
              },
              {
                label: t("performance.databaseConnections"),
                value: t("performance.connectionsInUse", {
                  inUse: number(report.database.inUse),
                  maximum: number(report.database.maximum),
                }),
              },
              {
                label: t("performance.mediaProcessing"),
                value: t("performance.mediaJobs", {
                  running: number(report.work.mediaJobsRunning),
                  queued: number(report.work.mediaJobsQueued),
                }),
                hint: t("performance.mediaWorkers", {
                  count: report.work.mediaWorkers,
                }),
              },
              {
                label: t("performance.connectedScreens"),
                value: number(report.work.connectedScreens),
              },
              {
                label: t("performance.pendingCommands"),
                value: number(report.work.pendingCommands),
              },
            ]}
          />
        ) : (
          <FactListSkeleton rows={5} />
        )}
      </SystemSection>
      {report?.containers && report.containers.length > 0 ? (
        <SystemSection
          title={t("performance.containersTitle")}
          description={t("performance.containersHint")}
        >
          <FactList facts={report.containers.map(container)} />
        </SystemSection>
      ) : null}
      {report?.host ? (
        <SystemSection
          title={t("performance.hostTitle")}
          description={t("performance.hostHint")}
        >
          <FactList
            facts={[
              ...(report.host.cpus
                ? [
                    {
                      label: t("performance.hostCpus"),
                      value: number(report.host.cpus),
                    },
                  ]
                : []),
              ...(report.host.memoryBytes
                ? [
                    {
                      label: t("performance.hostMemory"),
                      value: formatBytes(report.host.memoryBytes, locale),
                    },
                  ]
                : []),
            ]}
          />
        </SystemSection>
      ) : null}
      <SystemSection
        title={t("performance.settingsTitle")}
        description={t("performance.settingsHint")}
      >
        <TuningControls section="performance" />
      </SystemSection>
      <SystemSection
        title={t("tuning.schedulingTitle")}
        description={t("tuning.schedulingHint")}
      >
        <TuningControls section="scheduling" />
      </SystemSection>
    </div>
  );
}
