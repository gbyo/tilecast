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
import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { api } from "../../api/client";
import type { Screen } from "../../api/types";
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

type GuidePreference = "started" | "dismissed" | "";
const localFallback = new Map<string, GuidePreference>();
const preferenceEvent = "tilecast-first-run-changed";
function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(preferenceEvent, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(preferenceEvent, listener);
  };
}
function read(key: string): GuidePreference {
  try {
    const value = localStorage.getItem(key);
    return value === "started" || value === "dismissed" ? value : "";
  } catch {
    return localFallback.get(key) ?? "";
  }
}
function write(key: string, value: GuidePreference) {
  try {
    localStorage.setItem(key, value);
  } catch {
    localFallback.set(key, value);
  }
  window.dispatchEvent(new Event(preferenceEvent));
}

/** This is a convenience preference, not a record of system completion.
 * Every milestone is re-derived from the live server when the guide is open.
 */
export function useFirstRunGuide(
  ownerId: string | undefined,
  empty: boolean,
  inventoryReady: boolean,
) {
  const key = `tilecast.first-run.v1.${ownerId ?? ""}`;
  const preference = useSyncExternalStore(
    subscribe,
    () => (ownerId ? read(key) : ""),
    () => "",
  );
  const visible = Boolean(
    ownerId &&
    inventoryReady &&
    preference !== "dismissed" &&
    (empty || preference === "started"),
  );
  useEffect(() => {
    if (ownerId && inventoryReady && empty && preference === "")
      write(key, "started");
  }, [ownerId, inventoryReady, empty, preference, key]);
  return { visible, dismiss: () => write(key, "dismissed") };
}

const readyFilter = new URLSearchParams({
  status: "ready",
  pageSize: "1",
  page: "1",
});

export function FirstRunGuide({
  screens,
  playbackConfirmed,
  onDismiss,
}: {
  screens: readonly Screen[];
  playbackConfirmed: boolean;
  onDismiss: () => void;
}) {
  const { t } = useTranslation(["activity", "screens"]);
  const openPairScreen = useNativePairScreen();
  const paired = screens.find(
    (screen) =>
      screen.hasActiveCredential && screen.status !== "awaiting_player",
  );
  const playing = Boolean(paired && playbackConfirmed);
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
                  {t(`firstRun.steps.${key}.description`)}
                </p>
              </div>
              {done ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Check className="size-3" aria-hidden="true" />{" "}
                  {t("firstRun.complete")}
                </span>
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
        {!next && <Button onClick={onDismiss}>{t("firstRun.done")}</Button>}
      </CardContent>
    </Card>
  );
}
