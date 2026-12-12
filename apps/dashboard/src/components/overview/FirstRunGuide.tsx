import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Check,
  Circle,
  Image,
  Monitor,
  Play,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { api } from "../../api/client";
import type { Screen } from "../../api/types";
import { activityQueries } from "../../data/activity";
import { useCapabilities } from "../../auth/capabilities";
import {
  firstSetupScreen,
  screenQueries,
  SCREEN_STATUS_REFRESH_MS,
} from "../../data/screens";
import { contentKeys } from "../../data/content";
import { useNativePairScreen } from "../../pairing/useNativePairScreen";
import { Button, buttonVariants } from "../ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../ui/card";
import { Progress } from "../ui/progress";

const readyFilter = new URLSearchParams({
  status: "ready",
  pageSize: "1",
  page: "1",
});

export function FirstRunGuide({
  screens,
  onDismiss,
}: {
  screens: readonly Screen[];
  onDismiss: () => void;
}) {
  const { t } = useTranslation(["activity", "screens", "navigation", "common"]);
  const { can } = useCapabilities();
  const openPairScreen = useNativePairScreen();
  const screen = firstSetupScreen(screens);
  const pending = useQuery({
    ...screenQueries.pendingPairings(),
    enabled: !screen && can("screen.pair"),
    refetchInterval: SCREEN_STATUS_REFRESH_MS,
  });
  const approved =
    !screen &&
    pending.data?.items.some((request) => request.status === "approved");
  const waiting = screen?.status === "awaiting_player" ? screen : undefined;
  const paired = waiting ? undefined : screen;
  const status = useQuery(
    activityQueries.screenStatus(
      can("activity.read") ? (paired?.id ?? "") : "",
    ),
  );
  const playing = Boolean(
    paired &&
    can("activity.read") &&
    !status.isError &&
    status.data?.health === "healthy",
  );
  const media = useQuery({
    queryKey: [...contentKeys.assets, "first-run-ready"],
    queryFn: () => api.assets(readyFilter),
    enabled: !playing,
    refetchInterval: 10_000,
  });
  const hasContent =
    playing || (!media.isError && (media.data?.total ?? 0) > 0);
  const steps = [
    { key: "organization", done: true, Icon: Check },
    { key: "screen", done: Boolean(paired), Icon: Monitor },
    { key: "content", done: hasContent, Icon: Image },
    { key: "playback", done: playing, Icon: Play },
  ] as const;
  const count = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done)?.key;
  return (
    <Card
      role="region"
      aria-labelledby="first-run-title"
      className="mx-auto w-full max-w-3xl"
    >
      <CardHeader className="grid-cols-[1fr_auto] items-start gap-2">
        <div className="space-y-1">
          <CardTitle id="first-run-title" className="text-lg tracking-tight">
            {t("firstRun.title")}
          </CardTitle>
          <CardDescription>{t("firstRun.description")}</CardDescription>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("firstRun.dismiss")}
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </Button>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <div className="flex justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {t("firstRun.progress", { count, total: steps.length })}
            </span>
            <span className="tabular-nums">
              {Math.round((count / steps.length) * 100)}%
            </span>
          </div>
          <Progress
            value={(count / steps.length) * 100}
            aria-label={t("firstRun.progress", { count, total: steps.length })}
          />
        </div>
        <ol className="divide-y">
          {steps.map(({ key, done, Icon }) => (
            <li
              key={key}
              className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
              aria-current={next === key ? "step" : undefined}
            >
              <span
                className={`flex size-9 shrink-0 items-center justify-center rounded-lg border ${done ? "bg-muted text-foreground" : "text-muted-foreground"}`}
              >
                {done ? (
                  <Check className="size-4" aria-hidden="true" />
                ) : (
                  <Icon className="size-4" aria-hidden="true" />
                )}
              </span>
              <div className="min-w-44 flex-1">
                <p className="text-sm font-medium">
                  {t(`firstRun.steps.${key}.title`)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {key === "screen" && screen
                    ? `${screen.name} · ${t(`screens:status.${screen.status}`)}`
                    : key === "screen" && approved
                      ? t("screens:status.awaiting_player")
                      : t(`firstRun.steps.${key}.description`)}
                </p>
                {key === "content" && !playing && (
                  <div className="mt-2 flex flex-wrap gap-3 text-sm underline underline-offset-4">
                    {can("playlist.edit") && (
                      <Link to="/playlists">
                        {t("navigation:items.playlists")}
                      </Link>
                    )}
                    {can("layout.edit") && (
                      <Link to="/layouts">{t("navigation:items.layouts")}</Link>
                    )}
                  </div>
                )}
                {key === "playback" && paired && !playing && (
                  <p role="status" className="mt-1 text-sm">
                    {status.isError || !can("activity.read")
                      ? t("firstRun.checkDisplay")
                      : status.data?.healthReason === "playback_not_expected" &&
                          !paired.nowPlayingName
                        ? t("screens:shared.nothingAssigned")
                        : status.data?.health === "impaired"
                          ? t("overview.fleetStates.impaired.hint")
                          : status.data?.health === "offline"
                            ? t("overview.fleetStates.offline.hint")
                            : t("firstRun.waiting")}
                  </p>
                )}
              </div>
              {done ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Check className="size-3" aria-hidden="true" />{" "}
                  {t("firstRun.complete")}
                </span>
              ) : key === "screen" && approved ? (
                <Link
                  to="/screens"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  {t("navigation:items.fleet")}{" "}
                  <ArrowRight aria-hidden="true" />
                </Link>
              ) : key === "screen" && waiting ? (
                <Link
                  to={`/screens/${waiting.id}`}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  {t("screens:status.awaiting_player")}{" "}
                  <ArrowRight aria-hidden="true" />
                </Link>
              ) : key === "screen" ? (
                <Link
                  to="/screens/add"
                  className={buttonVariants({
                    variant: next === key ? "default" : "outline",
                    size: "sm",
                  })}
                  onClick={(event) =>
                    void openPairScreen(event, ["add-screen"], "/screens/add")
                  }
                >
                  {t("screens:setup.title")} <ArrowRight aria-hidden="true" />
                </Link>
              ) : key === "content" ? (
                <Link
                  to="/assets"
                  className={buttonVariants({
                    variant: next === key ? "default" : "outline",
                    size: "sm",
                  })}
                >
                  {t("firstRun.upload")} <ArrowRight aria-hidden="true" />
                </Link>
              ) : paired ? (
                <Link
                  to={`/screens/${paired.id}`}
                  className={buttonVariants({
                    variant: next === key ? "default" : "outline",
                    size: "sm",
                  })}
                >
                  {t("firstRun.assign")} <ArrowRight aria-hidden="true" />
                </Link>
              ) : (
                <Circle
                  className="size-4 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
            </li>
          ))}
        </ol>
        {media.isError && !playing && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            {t("firstRun.contentUnavailable")}
            <Button
              size="sm"
              variant="outline"
              onClick={() => void media.refetch()}
            >
              {t("firstRun.retry")}
            </Button>
          </div>
        )}
        {status.isError && (
          <Button variant="outline" onClick={() => void status.refetch()}>
            {t("common:actions.retry")}
          </Button>
        )}
        {!next && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <a
              className="text-sm underline underline-offset-4"
              href="https://tilecast.org/setup/production-readiness/"
              target="_blank"
              rel="noreferrer"
            >
              {t("firstRun.readiness")}
            </a>
            <Button onClick={onDismiss}>{t("firstRun.done")}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
