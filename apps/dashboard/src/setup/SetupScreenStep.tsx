import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Clock } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import {
  canPairScreens,
  screenQueries,
  SCREEN_STATUS_REFRESH_MS,
} from "../data/screens";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import { AddScreenFlow } from "../pairing/AddScreenFlow";
import { SetupTargetControl } from "./SetupTarget";
import { isSetupCandidate } from "./setupJourney";
import type { SetupJourney } from "./useSetupJourney";

/**
 * Approval creates the screen record; the Player finishes enrollment on its
 * own. This explains the wait and what to do when the approval expired.
 */
function EnrollmentStatus({
  screenId,
  onPairAgain,
}: {
  screenId: string;
  onPairAgain: () => void;
}) {
  const { t } = useTranslation("setup");
  const auth = useAuth();
  const locale = useFormatLocale();
  const pending = useQuery({
    ...screenQueries.pendingPairings(),
    enabled: canPairScreens(auth.status),
    refetchInterval: SCREEN_STATUS_REFRESH_MS,
  });
  const request = pending.data?.items.find(
    (item) => item.existingScreenId === screenId && item.status === "approved",
  );
  const expired =
    pending.isSuccess &&
    (!request || Date.parse(request.expiresAt) <= Date.now());
  return (
    <div role="status" className="flex items-start gap-3 text-sm">
      <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="grid gap-2">
        <p>
          {expired
            ? t("screen.enrollmentExpired")
            : request
              ? t("screen.enrollmentWaiting", {
                  time: new Date(request.expiresAt).toLocaleTimeString(locale, {
                    hour: "numeric",
                    minute: "2-digit",
                  }),
                })
              : t("screen.enrollmentChecking")}
        </p>
        {expired ? (
          <Button variant="outline" className="w-fit" onClick={onPairAgain}>
            {t("screen.pairAgain")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ReportingStatus({ journey }: { journey: SetupJourney }) {
  const { t } = useTranslation("setup");
  const locale = useFormatLocale();
  const navigate = useNavigate();
  const screen = journey.screen;
  if (!screen || journey.target.state !== "ready") return null;
  if (screen.status === "online" || screen.status === "recent")
    return <p className="text-sm">{t("screen.connected")}</p>;
  return (
    <Alert>
      <AlertDescription className="grid gap-2">
        <p>
          {screen.lastContactAt
            ? t("screen.stoppedReporting", {
                time: new Date(screen.lastContactAt).toLocaleString(locale),
              })
            : t("screen.neverReported")}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() =>
            void navigate(`/screens/${screen.id}?panel=diagnostics`)
          }
        >
          {t("diagnostics.openScreen")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function ScreenListState({ screens }: { screens: SetupJourney["screens"] }) {
  const { t } = useTranslation("common");
  if (screens.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(screens.error)}</AlertDescription>
        <Button
          variant="outline"
          className="mt-2 w-fit"
          disabled={screens.isFetching}
          onClick={() => void screens.refetch()}
        >
          {t("actions.retry")}
        </Button>
      </Alert>
    );
  return (
    <p role="status" className="flex items-center gap-2">
      <Spinner aria-hidden="true" />
      {t("status.loading")}
    </p>
  );
}

function ChooseScreen({
  journey,
  onAdd,
}: {
  journey: SetupJourney;
  onAdd: () => void;
}) {
  const { t } = useTranslation("screens");
  const { screens, target, record } = journey;
  const items = screens.data?.items ?? [];
  const enrolling = target.state === "enrolling";
  return (
    <>
      <SetupTargetControl
        target={target}
        screens={items}
        suggested={journey.suggested}
        saving={record.saving}
        onChoose={(id) => void journey.chooseScreen(id)}
        onAdd={onAdd}
      />
      {!enrolling && !items.some(isSetupCandidate) ? (
        <Button className="w-fit" onClick={onAdd}>
          {t("setup.title")}
        </Button>
      ) : null}
      {enrolling ? (
        <EnrollmentStatus screenId={target.id} onPairAgain={onAdd} />
      ) : null}
      <ReportingStatus journey={journey} />
    </>
  );
}

function ScreenStepFooter({
  journey,
  hidden,
  onBack,
  onContinue,
}: {
  journey: SetupJourney;
  hidden: boolean;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation("system");
  const enrolled = journey.target.state === "ready";
  return (
    <div className="flex flex-wrap justify-between gap-2">
      <Button variant="ghost" onClick={onBack}>
        {t("onboarding.back")}
      </Button>
      {hidden ? null : (
        <Button
          variant={enrolled ? "default" : "secondary"}
          onClick={onContinue}
        >
          {enrolled ? t("onboarding.continue") : t("onboarding.screen.skip")}
        </Button>
      )}
    </div>
  );
}

export function SetupScreenStep({
  journey,
  onBack,
  onContinue,
}: {
  journey: SetupJourney;
  onBack: () => void;
  onContinue: () => void;
}) {
  const auth = useAuth();
  const navigate = useNavigate();
  const { screens, target, record } = journey;
  // A first installation opens straight into adding a screen.
  const [adding, setAdding] = useState<boolean>();
  // After an approval the embedded result offers Done; the footer waits.
  const [justPaired, setJustPaired] = useState(false);
  if (adding === undefined && screens.isSuccess && !record.loading)
    setAdding(
      !(screens.data.items ?? []).some(isSetupCandidate) &&
        target.state === "none",
    );
  const loaded = !screens.isPending && !record.loading && !screens.isError;
  const canPair = canPairScreens(auth.status);
  const skip = () => {
    // Continuing with the only screen records it as the target.
    if (journey.suggested && journey.screen)
      void journey.chooseScreen(journey.screen.id);
    onContinue();
  };
  return (
    <div className="grid grid-cols-1 gap-5">
      {adding ? (
        <AddScreenFlow
          embedded
          canManage={canPair}
          // The flow carries Back and Skip, so setup adds no second row.
          onExit={onBack}
          onSkip={skip}
          onPaired={(id) => {
            setJustPaired(true);
            void journey.chooseScreen(id);
          }}
          onClose={() => {
            setJustPaired(false);
            setAdding(false);
            void screens.refetch();
          }}
          onOpenScreen={(id) => void navigate(`/screens/${id}`)}
        />
      ) : loaded ? (
        <ChooseScreen journey={journey} onAdd={() => setAdding(true)} />
      ) : (
        <ScreenListState screens={screens} />
      )}
      {adding && canPair ? null : (
        <ScreenStepFooter
          journey={journey}
          hidden={Boolean(adding && justPaired)}
          onBack={onBack}
          onContinue={skip}
        />
      )}
    </div>
  );
}
