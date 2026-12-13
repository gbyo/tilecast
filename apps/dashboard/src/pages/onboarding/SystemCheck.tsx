import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import type { InstallationStatus } from "../../api/domains/installation";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { installationQueries } from "../../data/installation";
import {
  ConnectionNotice,
  StatusText,
  type Tone,
} from "../../settings/system/shared";

type CheckState = "pass" | "warn" | "fail" | "pending" | "skip";
const tones: Record<CheckState, Tone> = {
  pass: "success",
  warn: "warning",
  fail: "danger",
  pending: "neutral",
  skip: "neutral",
};

type CheckRowData = {
  id: string;
  label: string;
  state: CheckState;
  detail?: string;
};

// A check without a status is pending, or skipped once the status failed.
function unknownState(failed: boolean): CheckState {
  return failed ? "skip" : "pending";
}

function localCheckState(
  status: InstallationStatus | undefined,
  failed: boolean,
  id: "database" | "media",
): CheckState {
  const check = status?.checks.find((item) => item.id === id);
  if (!check) return status ? "skip" : unknownState(failed);
  if (check.status === "pass" || check.status === "skip") return check.status;
  return "fail";
}

function supervisorCheckState(
  status: InstallationStatus | undefined,
  failed: boolean,
): CheckState {
  if (!status) return unknownState(failed);
  return status.connection?.state === "connected" ? "pass" : "fail";
}

function releaseCheckState(
  status: InstallationStatus | undefined,
  failed: boolean,
): CheckState {
  if (!status) return unknownState(failed);
  if (status.release.verification === "verified") return "pass";
  if (status.release.verification === "unknown") return "skip";
  return "warn";
}

function serverCheckState(
  status: InstallationStatus | undefined,
  failed: boolean,
): CheckState {
  if (failed) return "fail";
  return status ? "pass" : "pending";
}

function CheckRow({ row }: { row: CheckRowData }) {
  const { t } = useTranslation("system");
  return (
    <li className="grid grid-cols-[1fr_auto] items-start gap-4 py-3 text-sm">
      <span className="grid gap-0.5">
        <span className="font-medium">{row.label}</span>
        {row.detail ? (
          <span className="text-xs text-muted-foreground">{row.detail}</span>
        ) : null}
      </span>
      {row.state === "pending" ? (
        <span className="flex items-center gap-2 text-muted-foreground">
          <Spinner aria-hidden="true" />
          {t("onboarding.check.pending")}
        </span>
      ) : (
        <StatusText tone={tones[row.state]} className="whitespace-normal">
          {row.state === "warn"
            ? t("release.unverified")
            : t(`onboarding.check.${row.state}`)}
        </StatusText>
      )}
    </li>
  );
}

export function SystemCheck({ onContinue }: { onContinue: () => void }) {
  const { t } = useTranslation("system");
  const query = useQuery(installationQueries.status());
  const status = query.data;
  const failed = Boolean(query.error);
  const rows: CheckRowData[] = [
    {
      id: "server",
      label: t("onboarding.check.server"),
      state: serverCheckState(status, failed),
    },
    {
      id: "database",
      label: t("onboarding.check.database"),
      state: localCheckState(status, failed, "database"),
    },
    {
      id: "media",
      label: t("onboarding.check.media"),
      state: localCheckState(status, failed, "media"),
    },
  ];
  if (status?.method === "managed")
    rows.push(
      {
        id: "supervisor",
        label: t("onboarding.check.supervisor"),
        state: supervisorCheckState(status, failed),
      },
      {
        id: "release",
        label: t("onboarding.check.release"),
        state: releaseCheckState(status, failed),
        detail:
          status?.release.verification === "unverified"
            ? t("release.unverifiedHint")
            : undefined,
      },
    );
  const problems =
    failed ||
    rows.some((row) => row.state === "fail") ||
    (status?.issues.length ?? 0) > 0;
  return (
    <div className="grid gap-5">
      <ConnectionNotice status={status} error={query.error} />
      <ul
        className="divide-y divide-border rounded-xl bg-muted/40 px-4"
        aria-busy={query.isFetching}
      >
        {rows.map((row) => (
          <CheckRow key={row.id} row={row} />
        ))}
      </ul>
      {problems ? (
        <p className="text-sm">
          <Trans
            i18nKey="onboarding.check.problems"
            ns="system"
            components={{
              link: (
                <Link
                  className="font-medium underline underline-offset-4"
                  to="/settings/system/diagnostics"
                />
              ),
            }}
          />
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          variant="ghost"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw aria-hidden="true" />
          {t("onboarding.check.rerun")}
        </Button>
        <Button onClick={onContinue} disabled={!status}>
          {t("onboarding.continue")}
        </Button>
      </div>
    </div>
  );
}
