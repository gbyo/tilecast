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

export function SetupScreenStep({
  journey,
  onBack,
  onContinue,
}: {
  journey: SetupJourney;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation(["setup", "system", "common", "screens"]);
  const auth = useAuth();
  const navigate = useNavigate();
  const { screens, target, record } = journey;
  const candidates = (screens.data?.items ?? []).filter(isSetupCandidate);
  // A first installation opens straight into adding a screen.
  const [adding, setAdding] = useState<boolean>();
  // After an approval the embedded result offers Done; the footer waits.
  const [justPaired, setJustPaired] = useState(false);
  if (adding === undefined && screens.isSuccess && !record.loading)
    setAdding(candidates.length === 0 && target.state === "none");
  const enrolled = target.state === "ready";
  let body: React.ReactNode;
  if (adding)
    body = (
      <AddScreenFlow
        embedded
        canManage={canPairScreens(auth.status)}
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
    );
  else if (screens.isPending || record.loading)
    body = (
      <p role="status" className="flex items-center gap-2">
        <Spinner aria-hidden="true" />
        {t("common:status.loading")}
      </p>
    );
  else if (screens.isError)
    body = (
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(screens.error)}</AlertDescription>
        <Button
          variant="outline"
          className="mt-2 w-fit"
          disabled={screens.isFetching}
          onClick={() => void screens.refetch()}
        >
          {t("common:actions.retry")}
        </Button>
      </Alert>
    );
  else
    body = (
      <>
        <SetupTargetControl
          target={target}
          screens={screens.data?.items ?? []}
          suggested={journey.suggested}
          saving={record.saving}
          onChoose={(id) => void journey.chooseScreen(id)}
          onAdd={() => setAdding(true)}
        />
        {candidates.length === 0 && target.state !== "enrolling" ? (
          <Button className="w-fit" onClick={() => setAdding(true)}>
            {t("screens:setup.title")}
          </Button>
        ) : null}
        {target.state === "enrolling" ? (
          <EnrollmentStatus
            screenId={target.id}
            onPairAgain={() => setAdding(true)}
          />
        ) : null}
        <ReportingStatus journey={journey} />
      </>
    );
  return (
    <div className="grid grid-cols-1 gap-5">
      {body}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" onClick={onBack}>
          {t("system:onboarding.back")}
        </Button>
        {adding && justPaired ? null : (
          <Button
            variant={enrolled ? "default" : "secondary"}
            onClick={() => {
              // Continuing with the only screen records it as the target.
              if (journey.suggested && journey.screen)
                void journey.chooseScreen(journey.screen.id);
              onContinue();
            }}
          >
            {enrolled
              ? t("system:onboarding.continue")
              : t("system:onboarding.screen.skip")}
          </Button>
        )}
      </div>
    </div>
  );
}
