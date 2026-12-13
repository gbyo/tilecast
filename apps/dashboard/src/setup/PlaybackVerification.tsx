import { useTranslation } from "react-i18next";
import { useAuth } from "../auth/AuthProvider";
import { Link } from "react-router";
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  LoaderCircle,
} from "lucide-react";
import { cn } from "cn";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import { Progress, ProgressLabel } from "../components/ui/progress";
import { Textarea } from "../components/ui/textarea";
import { formatBytes } from "../lib/formatBytes";
import { copyText } from "../lib/clipboard";
import { useFormatLocale } from "../i18n";
import { setupDiagnosticsSummary } from "./setupDiagnostics";
import {
  currentStage,
  type StageState,
  type VerificationStage,
} from "./setupJourney";
import { displayTestRunning, RunningDisplayTest } from "./DisplayTest";
import { SetupScreenStatus } from "./SetupTarget";
import type { SetupJourney } from "./useSetupJourney";

const stateIcon: Record<StageState, typeof CircleCheck> = {
  done: CircleCheck,
  active: LoaderCircle,
  waiting: CircleDashed,
  problem: CircleAlert,
  unavailable: CircleHelp,
};

const stateTone: Record<StageState, string> = {
  done: "text-[var(--tc-status-success)]",
  active: "text-[var(--tc-status-info)]",
  waiting: "text-muted-foreground",
  problem: "text-[var(--tc-status-danger)]",
  unavailable: "text-[var(--tc-status-warning)]",
};

// Reasons where the next step is to go back and choose content again.
const contentReasons = new Set([
  "choose",
  "test_ended",
  "superseded_takeover",
  "superseded_schedule",
  "superseded_assignment",
  "superseded_quick_present",
  "not_selected",
]);

function StageRow({
  stage,
  current,
}: {
  stage: VerificationStage;
  current: boolean;
}) {
  const { t } = useTranslation("setup");
  const locale = useFormatLocale();
  const Icon = stateIcon[stage.state];
  return (
    <li
      aria-current={current ? "step" : undefined}
      className="flex items-start gap-3 py-2"
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-5 shrink-0",
          stateTone[stage.state],
          stage.state === "active" && "motion-safe:animate-spin",
        )}
      />
      <div className="grid min-w-0 flex-1 gap-1">
        <p className={cn("text-sm", current && "font-medium")}>
          {t(`verify.stages.${stage.id}`)}
          <span className="sr-only"> {t(`verify.state.${stage.state}`)}</span>
        </p>
        {stage.state !== "done" && stage.reason ? (
          <p className="text-sm text-muted-foreground">
            {t(`verify.reasons.${stage.reason}`, {
              defaultValue: t("verify.reasons.unknown"),
            })}
          </p>
        ) : null}
        {stage.progress ? (
          <Progress
            value={stage.progress.downloaded}
            max={stage.progress.required}
            className="max-w-sm"
          >
            <ProgressLabel className="text-xs text-muted-foreground">
              {t("verify.progress", {
                downloaded: formatBytes(stage.progress.downloaded, locale),
                required: formatBytes(stage.progress.required, locale),
              })}
            </ProgressLabel>
          </Progress>
        ) : null}
      </div>
    </li>
  );
}

function SetupDiagnostics({ journey }: { journey: SetupJourney }) {
  const { t } = useTranslation(["setup", "common"]);
  const summary = setupDiagnosticsSummary({
    screen: journey.screen,
    stages: journey.stages,
    intent: journey.intent,
    assignment: journey.assignment.data,
    status: journey.status.data,
  });
  return (
    <Collapsible>
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" className="w-fit" />}
      >
        {t("diagnostics.toggle")}
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-2 pt-2">
        <p className="text-sm text-muted-foreground">{t("diagnostics.body")}</p>
        <Textarea
          readOnly
          aria-label={t("diagnostics.summaryLabel")}
          value={summary}
          rows={8}
          className="font-mono text-xs"
        />
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void copyText(summary, {
                success: t("diagnostics.copied"),
                failure: t("diagnostics.copyFailed"),
              })
            }
          >
            {t("diagnostics.copy")}
          </Button>
          {journey.screen ? (
            <Button
              variant="outline"
              size="sm"
              render={
                <Link to={`/screens/${journey.screen.id}?panel=diagnostics`} />
              }
            >
              {t("diagnostics.openScreen")}
            </Button>
          ) : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The playback stage: what the Server and the Player have reported for the
 * setup screen, in order, and the next step when something is missing.
 */
export function PlaybackVerification({
  journey,
  onChooseContent,
  onBack,
  onFinish,
}: {
  journey: SetupJourney;
  onChooseContent: () => void;
  onBack: () => void;
  onFinish: () => void;
}) {
  const { t } = useTranslation(["setup", "system"]);
  const { screen, stages, intent, verified, record, override } = journey;
  const auth = useAuth();
  const current = currentStage(stages);
  const confirmed = record.firstPlayback === "confirmed";
  const reported = verified || record.firstPlayback === "reported";
  const needsConfirmation =
    !reported &&
    !confirmed &&
    current?.id === "playing" &&
    current.state === "unavailable";
  const preview =
    intent?.source === "assignment"
      ? `/${intent.presentationType === "layout" ? "layouts" : "playlists"}/${intent.contentId}/preview`
      : undefined;
  return (
    <div className="grid gap-5">
      {screen ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t("verify.target")}</span>
          <SetupScreenStatus screen={screen} />
        </div>
      ) : null}
      {screen && displayTestRunning(intent, override) ? (
        <RunningDisplayTest
          screenId={screen.id}
          csrfToken={auth.status?.csrfToken ?? ""}
          override={override}
        />
      ) : null}
      <ol aria-label={t("verify.label")} className="divide-y">
        {stages.map((stage) => (
          <StageRow
            key={stage.id}
            stage={stage}
            current={stage.id === current?.id}
          />
        ))}
      </ol>
      <p role="status" aria-live="polite" className="sr-only">
        {current
          ? t("verify.announce", {
              stage: t(`verify.stages.${current.id}`),
              state: t(`verify.state.${current.state}`),
            })
          : t("verify.verifiedTitle")}
      </p>
      {reported ? (
        <Alert>
          <AlertTitle>{t("verify.verifiedTitle")}</AlertTitle>
          <AlertDescription>
            {t("verify.verifiedBody", {
              name: intent?.name || t("verify.content"),
              screen: screen?.name ?? "",
            })}
          </AlertDescription>
        </Alert>
      ) : confirmed ? (
        <Alert>
          <AlertTitle>{t("verify.confirmedTitle")}</AlertTitle>
          <AlertDescription>{t("verify.confirmedBody")}</AlertDescription>
        </Alert>
      ) : null}
      {needsConfirmation ? (
        <div className="grid gap-2 rounded-xl border p-4">
          <p className="text-sm">{t("verify.physicalBody")}</p>
          <Button
            variant="outline"
            className="w-fit"
            disabled={record.saving || !journey.canSave}
            onClick={() => void journey.confirmPhysically()}
          >
            {t("verify.physicalConfirm")}
          </Button>
        </div>
      ) : null}
      {current && contentReasons.has(current.reason ?? "") ? (
        <Button variant="outline" className="w-fit" onClick={onChooseContent}>
          {t("verify.chooseContent")}
        </Button>
      ) : null}
      {preview ? (
        <p className="text-sm text-muted-foreground">
          <Link className="underline underline-offset-4" to={preview}>
            {t("verify.preview")}
          </Link>{" "}
          {t("verify.previewNote")}
        </p>
      ) : null}
      <SetupDiagnostics journey={journey} />
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" onClick={onBack}>
          {t("system:onboarding.back")}
        </Button>
        <Button
          variant={reported || confirmed ? "default" : "secondary"}
          onClick={onFinish}
        >
          {t("verify.finish")}
        </Button>
      </div>
    </div>
  );
}
