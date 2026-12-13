import {
  ArrowRight,
  Check,
  Image,
  Monitor,
  Network,
  Play,
  Server,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { SetupScreenStatus } from "../../setup/SetupTarget";
import {
  currentStage,
  type SetupStage,
  type SetupTarget,
} from "../../setup/setupJourney";
import {
  useSetupJourney,
  type SetupJourney,
} from "../../setup/useSetupJourney";
import { Button, buttonVariants } from "../ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../ui/card";
import { Progress } from "../ui/progress";

type GuideRow = {
  stage: SetupStage;
  Icon: typeof Check;
  /** Optional stages are offered, never counted. */
  optional?: boolean;
  done: boolean;
};

function rows(journey: SetupJourney): GuideRow[] {
  const content = journey.stages.find((stage) => stage.id === "content");
  return [
    { stage: "check", Icon: Server, done: true },
    { stage: "network", Icon: Network, optional: true, done: false },
    { stage: "screen", Icon: Monitor, done: journey.target.state === "ready" },
    { stage: "content", Icon: Image, done: content?.state === "done" },
    {
      stage: "playback",
      Icon: Play,
      done: journey.recorded || journey.verified,
    },
  ];
}

function targetText(target: SetupTarget) {
  if (target.state === "missing") return "target.missing";
  if (target.state === "revoked") return "target.revoked";
  if (target.state === "disabled") return "target.disabled";
  if (target.state === "enrolling") return "screen.enrollmentChecking";
  return undefined;
}

function RowDetail({ row, journey }: { row: GuideRow; journey: SetupJourney }) {
  const { t } = useTranslation("setup");
  const problem = targetText(journey.target);
  if (row.stage === "screen" && problem)
    return <p className="text-xs">{t(problem)}</p>;
  if (row.stage === "screen" && journey.screen)
    return <SetupScreenStatus screen={journey.screen} />;
  if (row.stage === "content" && row.done && journey.intent)
    return (
      <p className="text-xs text-muted-foreground">
        {t("guide.showing", { name: journey.intent.name })}
      </p>
    );
  if (row.stage === "playback" && journey.record.firstPlayback === "confirmed")
    return (
      <p className="text-xs text-muted-foreground">
        {t("guide.confirmedByPerson")}
      </p>
    );
  if (row.stage === "playback" && !row.done && journey.intent) {
    const current = currentStage(journey.stages);
    return (
      <p role="status" className="text-xs">
        {current?.reason
          ? t(`verify.reasons.${current.reason}`, {
              defaultValue: t("verify.reasons.unknown"),
            })
          : t(`verify.stages.${current?.id ?? "playing"}`)}
      </p>
    );
  }
  return (
    <p className="text-xs text-muted-foreground">
      {t(`guide.rows.${row.stage}`)}
    </p>
  );
}

function rowAction(row: GuideRow, next: SetupStage | undefined) {
  if (row.optional) return "guide.review";
  return next === row.stage ? "guide.continue" : "guide.open";
}

/**
 * The Overview view of guided setup. It shows the same stages and the same
 * setup screen as the wizard, and each open stage continues there.
 */
export function FirstRunGuide({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useTranslation(["setup", "activity"]);
  const journey = useSetupJourney();
  const list = rows(journey);
  const required = list.filter((row) => !row.optional);
  const count = required.filter((row) => row.done).length;
  const next = required.find((row) => !row.done)?.stage;
  const progress = t("activity:firstRun.progress", {
    count,
    total: required.length,
  });
  return (
    <Card
      role="region"
      aria-labelledby="first-run-title"
      className="mx-auto w-full max-w-3xl"
    >
      <CardHeader className="grid-cols-[1fr_auto] items-start gap-2">
        <div className="space-y-1">
          <CardTitle id="first-run-title" className="text-lg tracking-tight">
            {t("activity:firstRun.title")}
          </CardTitle>
          <CardDescription>{t("guide.description")}</CardDescription>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("activity:firstRun.dismiss")}
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </Button>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-2">
          <span className="text-xs text-muted-foreground">{progress}</span>
          <Progress value={count} max={required.length} aria-label={progress} />
        </div>
        <ol className="divide-y">
          {list.map((row) => (
            <li
              key={row.stage}
              className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
              aria-current={next === row.stage ? "step" : undefined}
            >
              <span
                className={`flex size-9 shrink-0 items-center justify-center rounded-lg border ${row.done ? "bg-muted text-foreground" : "text-muted-foreground"}`}
              >
                {row.done ? (
                  <Check className="size-4" aria-hidden="true" />
                ) : (
                  <row.Icon className="size-4" aria-hidden="true" />
                )}
              </span>
              <div className="grid min-w-44 flex-1 gap-0.5">
                <p className="text-sm font-medium">
                  {t(`wizard.steps.${row.stage}`)}
                  {row.optional ? (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {t("guide.optional")}
                    </span>
                  ) : null}
                </p>
                <RowDetail row={row} journey={journey} />
              </div>
              {row.done ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Check className="size-3" aria-hidden="true" />{" "}
                  {t("activity:firstRun.complete")}
                </span>
              ) : (
                <Link
                  to={`/welcome?step=${row.stage}`}
                  className={buttonVariants({
                    variant: next === row.stage ? "default" : "outline",
                    size: "sm",
                  })}
                >
                  {t(rowAction(row, next))}
                  <ArrowRight aria-hidden="true" />
                </Link>
              )}
            </li>
          ))}
        </ol>
        {next ? null : (
          <section
            aria-labelledby="first-run-unattended"
            className="grid gap-2 rounded-xl bg-muted/40 p-4"
          >
            <h3 id="first-run-unattended" className="text-sm font-medium">
              {t("guide.unattendedTitle")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("guide.unattendedBody")}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-3 text-sm underline underline-offset-4">
                <Link to="/settings/system">{t("guide.systemSettings")}</Link>
                <a
                  href="https://tilecast.org/setup/production-readiness/"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("activity:firstRun.readiness")}
                </a>
              </div>
              <Button onClick={onDismiss}>{t("activity:firstRun.done")}</Button>
            </div>
          </section>
        )}
      </CardContent>
    </Card>
  );
}
