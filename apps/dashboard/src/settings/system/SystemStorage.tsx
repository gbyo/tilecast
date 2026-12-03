import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import type { StorageReport } from "../../api/domains/installation";
import { installationKeys, installationQueries } from "../../data/installation";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { formatDateTime } from "../../lib/dateTime";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Progress } from "../../components/ui/progress";
import { ConfigurationList } from "./ConfigurationList";
import {
  FactList,
  FactListSkeleton,
  PageLink,
  SystemSection,
  type Fact,
} from "./shared";
import { formatPercent } from "./format";

type Filesystem = StorageReport["filesystems"][number];

function Usage({
  filesystem,
  label,
}: {
  filesystem: Filesystem;
  label: string;
}) {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const used = Math.max(0, filesystem.totalBytes - filesystem.freeBytes);
  const share = filesystem.totalBytes > 0 ? used / filesystem.totalBytes : 0;
  return (
    <div className="grid gap-2 rounded-xl bg-muted/40 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">
          {t("storage.usedOfTotal", {
            used: formatBytes(used, locale),
            total: formatBytes(filesystem.totalBytes, locale),
            percent: formatPercent(share, locale),
          })}
        </span>
      </div>
      <Progress value={Math.round(share * 100)} aria-label={label} />
      <p className="text-xs text-muted-foreground">
        {t("storage.freeAmount", {
          free: formatBytes(filesystem.freeBytes, locale),
        })}
      </p>
    </div>
  );
}

export function SystemStorage() {
  const { t } = useTranslation("system");
  const locale = useFormatLocale();
  const client = useQueryClient();
  const query = useQuery(installationQueries.storage());
  const report = query.data;
  const data = report?.filesystems.find((fs) => fs.id === "data");
  const host = report?.filesystems.find((fs) => fs.id === "host");
  const categoryFacts: Fact[] =
    report?.categories.map((category) => ({
      label: t(`storage.categories.${category.id}`),
      value:
        category.status === "unavailable"
          ? t("storage.notMeasured")
          : formatBytes(category.bytes, locale),
      hint:
        category.status === "incomplete"
          ? t("storage.incomplete")
          : category.status === "unavailable"
            ? undefined
            : category.id === "database"
              ? t("storage.databaseHint")
              : t("storage.filesCount", { count: category.files }),
    })) ?? [];

  return (
    <div className="grid gap-8 pt-2">
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : null}
      {report?.low ? (
        <Alert>
          <AlertTitle>{t("storage.lowTitle")}</AlertTitle>
          <AlertDescription>{t("storage.lowDescription")}</AlertDescription>
        </Alert>
      ) : null}
      <SystemSection
        title={t("storage.spaceTitle")}
        description={t("storage.spaceHint")}
      >
        {!report ? (
          <FactListSkeleton rows={2} />
        ) : (
          <div className="grid gap-3">
            {data ? (
              <Usage filesystem={data} label={t("storage.dataFilesystem")} />
            ) : null}
            {host ? (
              <Usage filesystem={host} label={t("storage.hostFilesystem")} />
            ) : null}
            {host ? (
              <p className="text-xs text-muted-foreground">
                {t("storage.hostHint")}
              </p>
            ) : null}
          </div>
        )}
      </SystemSection>
      <SystemSection
        title={t("storage.categoriesTitle")}
        description={
          report
            ? t("storage.measuredAt", {
                date: formatDateTime(report.measuredAt, locale),
              })
            : undefined
        }
        action={
          <Button
            variant="ghost"
            size="sm"
            disabled={query.isFetching}
            onClick={() => {
              // The Server caches directory walks for five minutes.
              void client.invalidateQueries({
                queryKey: installationKeys.storage,
              });
            }}
          >
            <RefreshCw aria-hidden="true" />
            {t("common.refresh")}
          </Button>
        }
      >
        {report ? (
          <FactList facts={categoryFacts} />
        ) : (
          <FactListSkeleton rows={5} />
        )}
      </SystemSection>
      <SystemSection
        title={t("storage.recoveryTitle")}
        description={t("storage.recoveryHint")}
      >
        <div className="flex flex-wrap gap-2">
          <PageLink to="/settings/operations/backups">
            {t("storage.recovery.backups")}
          </PageLink>
          <PageLink to="/assets">{t("storage.recovery.media")}</PageLink>
          <PageLink to="/settings/player/updates">
            {t("storage.recovery.updates")}
          </PageLink>
        </div>
      </SystemSection>
      <SystemSection title={t("storage.settingsTitle")}>
        <ConfigurationList section="storage" />
      </SystemSection>
    </div>
  );
}
