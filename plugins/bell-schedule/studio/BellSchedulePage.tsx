import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CalendarClock, MonitorPlay, Pencil, Plus } from "lucide-react";
import { Link } from "react-router";
import {
  PluginPage,
  apiErrorMessage,
  toast,
  useFormatLocale,
  usePluginTranslation,
  useStudioSession,
} from "@tilecast/studio";
import { Alert, AlertDescription } from "@tilecast/studio/ui/alert";
import { Badge } from "@tilecast/studio/ui/badge";
import { Button, buttonVariants } from "@tilecast/studio/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tilecast/studio/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tilecast/studio/ui/empty";
import { Skeleton } from "@tilecast/studio/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@tilecast/studio/ui/toggle-group";
import { api, queryKeys } from "./api";
import { ChangeDayDialog } from "./ChangeDayDialog";
import { DayTimeline } from "./DayTimeline";
import { formatClock, formatDay } from "./format";
import { dayStatus } from "./model";
import type { SchoolDay, SchoolOverview } from "./types";
import en from "./locales/en.json";

const route = "/plugins/bell-schedule";

/** The clock of the page, close enough for a period that lasts minutes. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * Bell Schedule's front page: each school's day as it runs now, and the one
 * thing an office does in a hurry, changing the schedule of a day.
 */
export function BellSchedulePage() {
  const { t } = usePluginTranslation("bell_schedule", en);
  const session = useStudioSession();
  const overview = useQuery({
    queryKey: queryKeys.overview,
    queryFn: api.overview,
    refetchInterval: 60_000,
  });
  const feeds = useQuery({ queryKey: queryKeys.feeds, queryFn: api.feeds });
  const items = overview.data?.items ?? [];
  const create = (
    <Link
      className={buttonVariants({
        size: "lg",
        variant: items.length ? "outline" : "default",
      })}
      to={`${route}/editor`}
    >
      <Plus data-icon="inline-start" aria-hidden="true" />
      {t("page.new")}
    </Link>
  );
  return (
    <PluginPage
      pluginId="bell_schedule"
      actions={session.canManage && items.length > 0 ? create : undefined}
    >
      {overview.isError && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{apiErrorMessage(overview.error)}</AlertDescription>
        </Alert>
      )}
      {overview.isPending && <Skeleton className="h-72 w-full rounded-xl" />}
      {overview.isSuccess && items.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Bell aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("page.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("page.emptyBody")}</EmptyDescription>
          </EmptyHeader>
          {session.canManage && <EmptyContent>{create}</EmptyContent>}
        </Empty>
      )}
      {items.map((school) => (
        <SchoolCard
          key={school.id}
          school={school}
          dataSource={
            feeds.data?.items.find((item) => item.instanceId === school.id)?.id
          }
        />
      ))}
    </PluginPage>
  );
}

function SchoolCard({
  school,
  dataSource,
}: {
  school: SchoolOverview;
  dataSource?: string;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const locale = useFormatLocale();
  const session = useStudioSession();
  const queryClient = useQueryClient();
  const now = useNow();
  const [date, setDate] = useState<string>();
  const [changing, setChanging] = useState(false);
  const today = school.days[0];
  const day = school.days.find((item) => item.date === date) ?? today;
  const canChange = session.can("plugin.bell_schedule.change_day");

  const apply = (next: SchoolOverview) => {
    queryClient.setQueryData<{ items: SchoolOverview[]; total: number }>(
      queryKeys.overview,
      (current) =>
        current && {
          ...current,
          items: current.items.map((item) =>
            item.id === next.id ? next : item,
          ),
        },
    );
  };
  const restore = useMutation({
    mutationFn: (value: string) =>
      api.restoreDay(school.id, value, session.csrfToken),
    onSuccess: (next) => {
      apply(next);
      toast.add({ title: t("day.restored"), type: "success" });
    },
  });
  if (!day || !today) return null;

  const isToday = day.date === today.date;
  const status = isToday && !day.closed ? dayStatus(day.periods, now) : null;
  const clock = (instant: string) =>
    formatClock(instant, locale, school.timezone);
  const first = day.periods[0];
  const last = day.periods.reduce<SchoolDay["periods"][number] | undefined>(
    (latest, period) =>
      !latest || Date.parse(period.end) > Date.parse(latest.end)
        ? period
        : latest,
    undefined,
  );
  const detail = () => {
    if (day.closed) return t("day.noClasses");
    if (status?.phase === "period")
      return t("day.until", { name: status.name, time: clock(status.until) });
    if (status?.phase === "next")
      return t("day.nextAt", { name: status.name, time: clock(status.at) });
    if (status?.phase === "ended") return t("day.ended");
    return t("day.hours", {
      start: clock(first!.start),
      end: clock(last!.end),
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h2>{school.name}</h2>
          {!school.enabled && (
            <Badge variant="secondary">{t("page.off")}</Badge>
          )}
        </CardTitle>
        <CardDescription>
          {t("page.localTime", {
            time: formatClock(now, locale, school.timezone),
          })}
        </CardDescription>
        <CardAction className="col-span-full col-start-1 row-span-1 row-start-3 flex flex-wrap gap-2 justify-self-start pt-2 sm:col-span-1 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:justify-self-end sm:pt-0">
          {dataSource && session.can("widget.edit") && (
            <Link
              className={buttonVariants({ variant: "outline" })}
              to={`/widgets/new/bell_schedule_bell-schedule?${new URLSearchParams({ dataSource, returnTo: route })}`}
            >
              <MonitorPlay data-icon="inline-start" aria-hidden="true" />
              {t("page.addWidget")}
            </Link>
          )}
          {session.canManage && (
            <Link
              className={buttonVariants({ variant: "outline" })}
              to={`${route}/editor/${school.id}`}
              aria-label={t("page.editNamed", { name: school.name })}
            >
              <Pencil data-icon="inline-start" aria-hidden="true" />
              {t("page.edit")}
            </Link>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-5">
        <ToggleGroup
          aria-label={t("day.week")}
          variant="outline"
          spacing={0}
          className="w-full overflow-x-auto"
          value={[day.date]}
          onValueChange={(value: string[]) => {
            if (value[0]) setDate(value[0]);
          }}
        >
          {school.days.map((item) => (
            <ToggleGroupItem
              key={item.date}
              value={item.date}
              className="h-auto min-w-28! flex-1 shrink-0 flex-col items-start gap-0.5 px-3! py-2 text-start"
            >
              <span className="text-xs text-muted-foreground">
                {item.date === today.date
                  ? t("day.today")
                  : formatDay(item.date, locale, {
                      weekday: "short",
                      day: "numeric",
                    })}
              </span>
              <span
                className={`max-w-full truncate ${item.closed ? "text-muted-foreground" : ""}`}
              >
                {item.closed
                  ? item.label || t("day.closed")
                  : item.label || item.dayType}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <section
          className="grid gap-4"
          aria-label={formatDay(day.date, locale, { dateStyle: "full" })}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="grid min-w-0 gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xl font-semibold tracking-tight">
                  {day.closed
                    ? day.label || t("day.closed")
                    : day.label || day.dayType}
                </h3>
                {day.source === "change" && (
                  <Badge variant="outline">{t("day.changed")}</Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground">
                {formatDay(day.date, locale, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
                {" · "}
                {detail()}
              </p>
            </div>
            {canChange && (
              <div className="flex flex-wrap gap-2">
                {day.source === "change" && (
                  <Button
                    variant="outline"
                    disabled={restore.isPending}
                    onClick={() => restore.mutate(day.date)}
                  >
                    {t("day.restore")}
                  </Button>
                )}
                <Button onClick={() => setChanging(true)}>
                  <CalendarClock data-icon="inline-start" aria-hidden="true" />
                  {isToday ? t("day.changeToday") : t("day.change")}
                </Button>
              </div>
            )}
          </div>
          {restore.isError && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>
                {apiErrorMessage(restore.error)}
              </AlertDescription>
            </Alert>
          )}
          {!day.closed && (
            <>
              <DayTimeline
                periods={day.periods.map((period, index) => ({
                  id: String(index),
                  name: period.name,
                  kind: period.kind,
                  start: Date.parse(period.start),
                  end: Date.parse(period.end),
                }))}
                {...(isToday ? { now } : {})}
              />
              <ul className="grid gap-x-8 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {day.periods.map((period) => (
                  <li
                    key={`${period.name}-${period.start}`}
                    className="flex justify-between gap-3 border-b py-1.5"
                  >
                    <span className="truncate">{period.name}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {clock(period.start)}–{clock(period.end)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </CardContent>
      {changing && (
        <ChangeDayDialog
          school={school}
          day={day}
          onClose={() => setChanging(false)}
          onChanged={(next) => {
            apply(next);
            setChanging(false);
          }}
        />
      )}
    </Card>
  );
}
