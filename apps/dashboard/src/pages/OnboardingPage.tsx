import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthProvider";
import { authReturnTo } from "../auth/returnTo";
import { useCapabilities } from "../auth/capabilities";
import { Brand } from "../components/Brand";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { Spinner } from "../components/ui/spinner";
import { installationQueries } from "../data/installation";
import { ConnectionNotice } from "../settings/system/shared";
import { PlaybackVerification } from "../setup/PlaybackVerification";
import { SetupContentStep } from "../setup/SetupContentStep";
import { SetupScreenStep } from "../setup/SetupScreenStep";
import {
  isSetupStage,
  SETUP_STAGES,
  type SetupStage,
} from "../setup/setupJourney";
import { resumeStage } from "../setup/resumeStage";
import { useSetupJourney, type SetupJourney } from "../setup/useSetupJourney";
import { NetworkStep } from "./onboarding/NetworkStep";
import { SystemCheck } from "./onboarding/SystemCheck";
import { useApplyPendingTimezone } from "./onboarding/useApplyPendingTimezone";
import { ONBOARDING_KEY } from "./onboardingState";
import { clearSetupDraft } from "./setupDraft";
import {
  BACKDROP_BRAND,
  BACKDROP_CONTROL,
  useSetupBackdrop,
} from "./SetupBackdrop";

const STEP_KEY = "tilecast.onboarding.step";

function storedStep(): SetupStage | undefined {
  try {
    const value = sessionStorage.getItem(STEP_KEY);
    return isSetupStage(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function OnboardingPage() {
  const auth = useAuth();
  const { isOwner } = useCapabilities();
  const { t } = useTranslation(["system", "auth"]);
  const location = useLocation();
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
  // Keep the step: confirming a network change signs in again at the new
  // address and must land on the network step, not where setup resumes.
  if (!auth.status?.authenticated)
    return (
      <Navigate
        to={`/login?returnTo=${encodeURIComponent(authReturnTo(location))}`}
        replace
      />
    );
  if (!isOwner) return <Navigate to="/" replace />;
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

function StageNav({ step }: { step: SetupStage }) {
  const { t } = useTranslation(["system", "setup"]);
  const index = SETUP_STAGES.indexOf(step);
  return (
    <nav aria-label={t("onboarding.eyebrow")}>
      <ol className="grid grid-cols-5 gap-2 text-xs">
        {SETUP_STAGES.map((name, position) => (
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
                  : "hidden text-muted-foreground sm:inline"
              }
            >
              {t(`setup:wizard.steps.${name}`)}
            </span>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function stepHint(step: SetupStage, managed: boolean) {
  if (step === "screen") return "onboarding.screen.description";
  if (step === "network") return "network.overviewHint";
  if (step === "check")
    return managed ? "onboarding.check.description" : "method.containerHint";
  return `setup:wizard.${step}.description` as const;
}

function stepTitle(step: SetupStage) {
  return step === "content" || step === "playback"
    ? (`setup:wizard.${step}.title` as const)
    : (`onboarding.${step}.title` as const);
}

/** Records that setup is in progress the first time an Owner opens it. */
function useMarkActive(journey: SetupJourney) {
  const { state, loading, save } = journey.record;
  const marked = useRef(false);
  useEffect(() => {
    if (loading || marked.current) return;
    marked.current = true;
    if (state === "pending" || state === "dismissed")
      void save({ [ONBOARDING_KEY]: "active" });
  }, [loading, state, save]);
}

function Onboarding({ managed }: { managed: boolean }) {
  const { t } = useTranslation(["system", "setup", "screens"]);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const journey = useSetupJourney();
  const requested = params.get("step");
  const [chosen, setChosen] = useState<SetupStage | undefined>(() =>
    isSetupStage(requested) ? requested : storedStep(),
  );
  const loading = journey.record.loading || journey.screens.isPending;
  const step = chosen ?? (loading ? undefined : resumeStage(journey));
  const setStep = (next: SetupStage) => {
    setChosen(next);
    if (requested) setParams({}, { replace: true });
    try {
      sessionStorage.setItem(STEP_KEY, next);
    } catch {
      // The step is derived from setup progress after a reload.
    }
  };
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), [step]);
  useEffect(() => clearSetupDraft(), []);
  useMarkActive(journey);
  const timezone = useApplyPendingTimezone(managed);
  const { backdrop, failed: backdropFailed } = useSetupBackdrop();
  const finish = async () => {
    if (!(await journey.record.complete("completed"))) return;
    try {
      sessionStorage.removeItem(STEP_KEY);
    } catch {
      // Nothing stored.
    }
    await navigate("/");
  };

  return (
    <main className="relative isolate flex min-h-svh flex-col items-center bg-muted px-4 py-8 sm:py-14">
      {backdrop}
      <div className="grid w-full max-w-2xl grid-cols-1 gap-6 [overflow-wrap:anywhere]">
        <div className="flex items-center justify-between gap-3">
          <div className={backdropFailed ? "" : BACKDROP_BRAND}>
            <Brand compact />
          </div>
          <Button
            variant="ghost"
            size="sm"
            className={backdropFailed ? undefined : BACKDROP_CONTROL}
            onClick={() => void navigate("/")}
          >
            {t("onboarding.skip")}
          </Button>
        </div>
        <Card>
          <CardContent className="grid grid-cols-1 gap-6 py-6">
            {step ? <StageNav step={step} /> : null}
            {step ? (
              <header className="grid gap-1">
                <p className="text-xs font-medium text-muted-foreground">
                  {t("onboarding.progress", {
                    current: SETUP_STAGES.indexOf(step) + 1,
                    total: SETUP_STAGES.length,
                  })}
                </p>
                <h1
                  ref={headingRef}
                  tabIndex={-1}
                  className="text-xl font-semibold tracking-tight outline-none"
                >
                  {t(stepTitle(step))}
                </h1>
                <p className="text-sm text-muted-foreground">
                  {t(stepHint(step, managed))}
                </p>
              </header>
            ) : (
              <p role="status" className="flex items-center gap-2">
                <Spinner aria-hidden="true" />
                {t("setup:wizard.loading")}
              </p>
            )}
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
            {journey.record.error ? (
              <p
                role="alert"
                className="text-sm text-[var(--tc-status-danger)]"
              >
                {journey.record.error}
              </p>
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
              <SetupScreenStep
                journey={journey}
                onBack={() => setStep("network")}
                onContinue={() => setStep("content")}
              />
            ) : null}
            {step === "content" ? (
              <SetupContentStep
                journey={journey}
                onBack={() => setStep("screen")}
                onContinue={() => setStep("playback")}
              />
            ) : null}
            {step === "playback" ? (
              <PlaybackVerification
                journey={journey}
                onChooseContent={() => setStep("content")}
                onBack={() => setStep("content")}
                onFinish={() => void finish()}
              />
            ) : null}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
