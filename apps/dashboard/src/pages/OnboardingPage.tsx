import { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Clock, RefreshCw } from "lucide-react";
import { api } from "../api/client";
import type { InstallationStatus } from "../api/domains/installation";
import { useAuth } from "../auth/AuthProvider";
import { useCapabilities } from "../auth/capabilities";
import { Brand } from "../components/Brand";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { Spinner } from "../components/ui/spinner";
import { apiErrorMessage } from "../i18n";
import { Alert, AlertDescription } from "../components/ui/alert";
import { settingsKeys } from "../data/settings";
import { CopyBlock } from "../settings/system/network/NetworkWizard";
import {
  canPairScreens,
  firstSetupScreen,
  isLoopbackAddress,
  screenQueries,
  SCREEN_STATUS_REFRESH_MS,
} from "../data/screens";
import { installationQueries } from "../data/installation";
import { AddScreenFlow } from "../pairing/AddScreenFlow";
import {
  ConnectionNotice,
  StatusText,
  type Tone,
} from "../settings/system/shared";
import { clearSetupDraft } from "./setupDraft";
import {
  createdHere,
  clearPendingOrganizationTimezone,
  pendingOrganizationTimezone,
} from "./onboardingHandoff";
import { useOnboardingState } from "./onboardingState";

const STEPS = ["check", "network", "screen", "finish"] as const;
type Step = (typeof STEPS)[number];
const STEP_KEY = "tilecast.onboarding.step";

function storedStep(): Step {
  try {
    const value = sessionStorage.getItem(STEP_KEY);
    return STEPS.find((step) => step === value) ?? "check";
  } catch {
    return "check";
  }
}

export function OnboardingPage() {
  const auth = useAuth();
  const { isOwner } = useCapabilities();
  const { t } = useTranslation(["system", "auth"]);
  const installation = useQuery({
    ...installationQueries.status(),
    enabled: auth.status?.authenticated === true && isOwner,
  });
  if (
    auth.isLoading ||
    (auth.status?.authenticated && isOwner && installation.isPending)
  )
    return (
      <div className="flex min-h-svh items-center justify-center gap-3 bg-muted">
        <Brand compact />
        <Spinner aria-label={t("auth:status.loading")} />
      </div>
    );
  if (!auth.status?.authenticated)
    return <Navigate to="/login?returnTo=%2Fwelcome" replace />;
  if (
    !isOwner ||
    (installation.data?.method === "container" &&
      !createdHere(auth.status.user?.id))
  )
    return <Navigate to="/" replace />;
  if (!installation.data)
    return (
      <main className="mx-auto grid max-w-xl gap-4 p-6">
        <ConnectionNotice status={undefined} error={installation.error} />
        <div className="flex flex-wrap justify-between gap-2">
          <Link className="underline" to="/">
            {t("onboarding.skip")}
          </Link>
          <Button
            disabled={installation.isFetching}
            onClick={() => void installation.refetch()}
          >
            {t("onboarding.check.rerun")}
          </Button>
        </div>
      </main>
    );
  return <Onboarding managed={installation.data.method === "managed"} />;
}

function Onboarding({ managed }: { managed: boolean }) {
  const { t } = useTranslation(["system", "activity", "screens"]);
  const navigate = useNavigate();
  const [step, setStepState] = useState<Step>(storedStep);
  const onboarding = useOnboardingState();
  const setStep = (next: Step) => {
    setStepState(next);
    try {
      sessionStorage.setItem(STEP_KEY, next);
    } catch {
      // The step falls back to the system check after a reload.
    }
  };
  const index = STEPS.indexOf(step);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), [step]);
  useEffect(() => clearSetupDraft(), []);
  const timezone = useApplyPendingTimezone(managed);

  return (
    <main className="flex min-h-svh flex-col items-center bg-muted px-4 py-8 sm:py-14">
      <div className="grid w-full max-w-2xl grid-cols-1 gap-6 [overflow-wrap:anywhere]">
        <div className="flex items-center justify-between gap-3">
          <Brand compact />
          {step !== "finish" ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void navigate("/")}
            >
              {t("onboarding.skip")}
            </Button>
          ) : null}
        </div>
        <nav aria-label={t("onboarding.eyebrow")}>
          <ol className="grid grid-cols-4 gap-2 text-xs">
            {STEPS.map((name, position) => (
              <li
                key={name}
                aria-current={name === step ? "step" : undefined}
                className="grid gap-1.5"
              >
                <span
                  className={`h-1 rounded-full ${position <= index ? "bg-primary" : "bg-border"}`}
                />
                <span
                  className={
                    position === index
                      ? "font-medium text-foreground"
                      : "text-muted-foreground"
                  }
                >
                  {name === "finish"
                    ? t("activity:firstRun.steps.content.title")
                    : t(`onboarding.steps.${name}`)}
                </span>
              </li>
            ))}
          </ol>
        </nav>
        <Card>
          <CardContent className="grid grid-cols-1 gap-6 py-6">
            <header className="grid gap-1">
              <p className="text-xs font-medium text-muted-foreground">
                {t("onboarding.progress", {
                  current: index + 1,
                  total: STEPS.length,
                })}
              </p>
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="text-xl font-semibold tracking-tight outline-none"
              >
                {step === "finish"
                  ? t("activity:firstRun.steps.playback.title")
                  : t(`onboarding.${step}.title`)}
              </h1>
              <p className="text-sm text-muted-foreground">
                {step === "screen"
                  ? t("screens:setup.codeHint")
                  : step === "network"
                    ? t("network.overviewHint")
                    : step === "check" && !managed
                      ? t("method.containerHint")
                      : t(`onboarding.${step}.description`)}
              </p>
            </header>
            {timezone.error ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 text-sm text-[var(--tc-status-danger)]"
              >
                <p>{t("onboarding.timezoneSaveFailed")}</p>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={timezone.pending}
                  onClick={timezone.retry}
                >
                  {t("common.refresh")}
                </Button>
              </div>
            ) : null}
            {step === "check" ? (
              <SystemCheck onContinue={() => setStep("network")} />
            ) : null}
            {step === "network" ? (
              <NetworkStep
                managed={managed}
                onBack={() => setStep("check")}
                onContinue={() => setStep("screen")}
              />
            ) : null}
            {step === "screen" ? (
              <FirstScreen
                onBack={() => setStep("network")}
                onContinue={() => setStep("finish")}
              />
            ) : null}
            {step === "finish" ? (
              <Finish
                onBack={() => setStep("screen")}
                complete={() => onboarding.complete("completed")}
                saving={onboarding.saving || timezone.pending}
                error={onboarding.error}
              />
            ) : null}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

/**
 * An optional look at how Tilecast is reached. Local network only needs
 * nothing more; remote access opens the guided network setup.
 */
function NetworkStep({
  managed,
  onBack,
  onContinue,
}: {
  managed: boolean;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation(["system", "common"]);
  const navigate = useNavigate();
  const network = useQuery({
    ...installationQueries.network(),
    enabled: managed,
  });
  const configuration = useQuery({
    ...installationQueries.configuration(),
    enabled: !managed,
  });
  const address = configuration.data?.settings.find(
    (setting) => setting.key === "TILECAST_PUBLIC_URL",
  )?.value;
  const query = managed ? network : configuration;
  const view = network.isError ? undefined : network.data;
  return (
    <div className="grid gap-5">
      {query.isError && (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(query.error)}</AlertDescription>
          <Button
            className="mt-2 w-fit"
            variant="outline"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("common:actions.retry")}
          </Button>
        </Alert>
      )}
      {!managed && configuration.data ? (
        <div className="grid min-w-0 gap-2">
          <p className="text-sm font-medium">{t("network.address")}</p>
          {address && isLoopbackAddress(address) ? (
            <Alert>
              <AlertDescription>
                {t("onboarding.network.hostOnly")}
              </AlertDescription>
            </Alert>
          ) : address ? (
            <CopyBlock value={address} label={t("network.address")} />
          ) : (
            <p>{t("connection.failed")}</p>
          )}
          <p className="text-sm text-muted-foreground">
            {t("network.containerReadOnly")}
          </p>
        </div>
      ) : managed && view ? (
        <dl className="divide-y divide-border rounded-xl bg-muted/40 px-4 text-sm">
          <div className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
            <dt className="text-muted-foreground">
              {t("network.studioAddress")}
            </dt>
            <dd className="font-medium break-words">{view.studioOrigin}</dd>
          </div>
          <div className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
            <dt className="text-muted-foreground">
              {t("network.remoteAccess")}
            </dt>
            <dd className="font-medium">
              {t(`network.modes.${view.network.remote.mode}`)}
            </dd>
          </div>
          {view.playerOrigins.map((origin) => (
            <div
              key={origin.kind}
              className="grid gap-1 py-3 sm:grid-cols-[10rem_minmax(0,1fr)]"
            >
              <dt className="text-muted-foreground">
                {t(`network.playerKinds.${origin.kind}`)}
              </dt>
              <dd className="min-w-0">
                <CopyBlock
                  value={origin.url}
                  label={t(`network.playerKinds.${origin.kind}`)}
                />
              </dd>
            </div>
          ))}
        </dl>
      ) : query.isPending ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" />
          {t("onboarding.network.loading")}
        </p>
      ) : null}
      {managed && (
        <p className="text-sm text-muted-foreground">
          {t("onboarding.network.choices")}
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="outline" onClick={onBack}>
          {t("common:actions.back")}
        </Button>
        <div className="flex flex-wrap gap-2">
          {managed && (
            <Button
              className="h-auto min-h-8 whitespace-normal"
              variant="outline"
              disabled={!view}
              onClick={() =>
                void navigate(
                  view?.transaction
                    ? "/settings/system/network"
                    : "/settings/system/network?setup=1",
                  { state: { fromOnboarding: true } },
                )
              }
            >
              {view?.transaction
                ? t("onboarding.steps.network")
                : view && view.network.remote.mode !== "none"
                  ? t("network.change")
                  : t("onboarding.network.remote")}
            </Button>
          )}
          <Button onClick={onContinue}>{t("onboarding.network.keep")}</Button>
        </div>
      </div>
    </div>
  );
}

/** Stores the timezone chosen during setup, once, after the Owner exists. */
function useApplyPendingTimezone(managed: boolean) {
  const auth = useAuth();
  const client = useQueryClient();
  const applied = useRef(false);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const apply = useMutation({
    mutationFn: async () => {
      const timezone = pendingOrganizationTimezone();
      if (!timezone) return;
      const settings = await api.settings();
      await api.updateSettings(
        settings.revision,
        { "organization.timezone": timezone },
        auth.status?.csrfToken ?? "",
      );
      clearPendingOrganizationTimezone(timezone);
      await client.invalidateQueries({ queryKey: settingsKeys.organization });
    },
    onMutate: () => {
      setPending(true);
      setError(false);
    },
    onError: () => setError(true),
    onSettled: () => setPending(false),
  });
  const retry = apply.mutate;
  useEffect(() => {
    if (!managed || applied.current) return;
    applied.current = true;
    if (pendingOrganizationTimezone()) retry();
  }, [retry, managed]);
  return { error, pending, retry: () => retry() };
}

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

function SystemCheck({ onContinue }: { onContinue: () => void }) {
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

function FirstScreen({
  onBack,
  onContinue,
}: {
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation(["system", "common", "screens"]);
  const auth = useAuth();
  const navigate = useNavigate();
  // Keep the one-time result mounted while the Server updates the lists.
  const [adding, setAdding] = useState<boolean>();
  const pending = useQuery({
    ...screenQueries.pendingPairings(),
    enabled: canPairScreens(auth.status),
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => item.status === "approved")
        ? SCREEN_STATUS_REFRESH_MS
        : false,
  });
  const approved = pending.data?.items.find(
    (item) => item.status === "approved",
  );
  const screens = useQuery({
    ...screenQueries.list(),
    refetchInterval: (query) => {
      const first = firstSetupScreen(query.state.data?.items ?? []);
      return !adding && (!first || first.status === "awaiting_player")
        ? SCREEN_STATUS_REFRESH_MS
        : false;
    },
  });
  const existing = firstSetupScreen(screens.data?.items ?? []);
  if (adding === undefined && screens.isSuccess && !pending.isLoading)
    setAdding(!existing && !approved);
  const waiting = existing?.status !== "online";
  const Icon = waiting ? Clock : CircleCheck;
  const hasScreen = !adding && (existing || approved);
  return (
    <div className="grid grid-cols-1 gap-5">
      {adding ? (
        <AddScreenFlow
          embedded
          canManage={canPairScreens(auth.status)}
          onClose={() => {
            setAdding(false);
            void screens.refetch();
            void pending.refetch();
          }}
          onOpenScreen={(screenId) => void navigate(`/screens/${screenId}`)}
        />
      ) : screens.isPending || pending.isLoading ? (
        <p role="status" className="flex items-center gap-2">
          <Spinner aria-hidden="true" />
          {t("common:status.loading")}
        </p>
      ) : screens.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(screens.error)}</AlertDescription>
          <Button
            variant="outline"
            className="mt-2 w-fit"
            disabled={screens.isFetching}
            onClick={() => void screens.refetch()}
          >
            {t("common.refresh")}
          </Button>
        </Alert>
      ) : !existing && approved ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/40 p-4"
        >
          <Clock aria-hidden="true" className="size-5" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{approved.existingScreenName}</p>
            <p className="text-sm text-muted-foreground">
              {t("screens:status.awaiting_player")}
            </p>
          </div>
          <Button variant="outline" onClick={() => void screens.refetch()}>
            {t("common.refresh")}
          </Button>
        </div>
      ) : existing ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/40 p-4"
        >
          <Icon
            aria-hidden="true"
            className={
              waiting ? "size-5" : "size-5 text-[var(--tc-status-success)]"
            }
          />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{existing.name}</p>
            <p className="text-sm text-muted-foreground">
              {t(`screens:status.${existing.status}`)}
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => void navigate(`/screens/${existing.id}`)}
          >
            {t("screens:success.openScreen")}
          </Button>
        </div>
      ) : (
        <Button onClick={() => setAdding(true)}>
          {t("screens:setup.title")}
        </Button>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" onClick={onBack}>
          {t("onboarding.back")}
        </Button>
        <Button
          variant={hasScreen ? "default" : "secondary"}
          onClick={onContinue}
        >
          {hasScreen ? t("onboarding.continue") : t("onboarding.screen.skip")}
        </Button>
      </div>
    </div>
  );
}

function Finish({
  onBack,
  complete,
  saving,
  error,
}: {
  onBack: () => void;
  complete: () => Promise<boolean>;
  saving: boolean;
  error: string | undefined;
}) {
  const { t } = useTranslation(["system", "activity", "navigation"]);
  const { can } = useCapabilities();
  const navigate = useNavigate();
  // complete() writes the organization settings cache itself.
  const finish = async (target: string) => {
    if (!(await complete())) return;
    try {
      sessionStorage.removeItem(STEP_KEY);
    } catch {
      // Nothing stored.
    }
    await navigate(target);
  };
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap gap-2 *:h-auto *:min-h-9 *:whitespace-normal">
        {can("media.upload") && (
          <Button disabled={saving} onClick={() => void finish("/assets")}>
            {t("activity:firstRun.upload")}
          </Button>
        )}
        {can("playlist.edit") && (
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => void finish("/playlists")}
          >
            {t("navigation:items.playlists")}
          </Button>
        )}
        {can("layout.edit") && (
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => void finish("/layouts")}
          >
            {t("navigation:items.layouts")}
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-[var(--tc-status-danger)]">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" onClick={onBack} disabled={saving}>
          {t("onboarding.back")}
        </Button>
        <div className="flex flex-wrap gap-2 *:h-auto *:min-h-8 *:whitespace-normal">
          <Button
            variant="secondary"
            disabled={saving}
            onClick={() => void finish("/settings/system")}
          >
            {t("onboarding.finish.settings")}
          </Button>
          <Button
            variant="secondary"
            disabled={saving}
            onClick={() => void finish("/")}
          >
            {t("onboarding.finish.open")}
          </Button>
        </div>
      </div>
    </div>
  );
}
