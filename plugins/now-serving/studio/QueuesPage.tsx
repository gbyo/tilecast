import { MonitorPlay, Pencil, Plus, Ticket } from "lucide-react";
import { Link } from "react-router";
import {
  PluginPage,
  apiErrorMessage,
  useFormatLocale,
  usePluginTranslation,
  useStudioSession,
} from "@tilecast/studio";
import { Alert, AlertDescription } from "@tilecast/studio/ui/alert";
import { Badge } from "@tilecast/studio/ui/badge";
import { buttonVariants } from "@tilecast/studio/ui/button";
import {
  Card,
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
import { useQueueDataSources, useQueues } from "./api";
import { NextNumberDialog } from "./NextNumberDialog";
import type { Queue } from "./types";
import en from "./locales/en.json";

const route = "/plugins/now-serving";

/** Every queue as it stands, with the way to its counter page. */
export function QueuesPage() {
  const { t } = usePluginTranslation("now_serving", en);
  const session = useStudioSession();
  const queues = useQueues(10_000);
  const sources = useQueueDataSources();
  const items = queues.data?.items ?? [];
  const create = (
    <Link
      className={buttonVariants({
        size: "lg",
        variant: items.length ? "outline" : "default",
      })}
      to={`${route}/new`}
    >
      <Plus data-icon="inline-start" aria-hidden="true" />
      {t("page.new")}
    </Link>
  );
  return (
    <PluginPage
      pluginId="now_serving"
      actions={session.canManage && items.length > 0 ? create : undefined}
    >
      {queues.isError && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{apiErrorMessage(queues.error)}</AlertDescription>
        </Alert>
      )}
      {queues.isPending && <Skeleton className="h-56 w-full rounded-xl" />}
      {queues.isSuccess && items.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Ticket aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("page.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("page.emptyBody")}</EmptyDescription>
          </EmptyHeader>
          {session.canManage && <EmptyContent>{create}</EmptyContent>}
        </Empty>
      )}
      {items.map((queue) => (
        <QueueCard
          key={queue.id}
          queue={queue}
          dataSource={sources.data?.get(queue.id)}
        />
      ))}
    </PluginPage>
  );
}

function QueueCard({
  queue,
  dataSource,
}: {
  queue: Queue;
  dataSource?: string;
}) {
  const { t } = usePluginTranslation("now_serving", en);
  const session = useStudioSession();
  const locale = useFormatLocale();
  const latest = queue.calls[0];
  const time = (at: string) =>
    new Date(at).toLocaleTimeString(locale, { timeStyle: "short" });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h2>{queue.name}</h2>
          {!queue.enabled && <Badge variant="secondary">{t("page.off")}</Badge>}
        </CardTitle>
        <CardDescription>
          {queue.counters.length > 0
            ? queue.counters.join(" · ")
            : t("page.oneCounter")}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <div className="grid gap-6 sm:grid-cols-[auto_1fr] sm:gap-12">
          <dl className="flex gap-10">
            <div className="grid content-start gap-1">
              <dt className="text-sm text-muted-foreground">{t("page.now")}</dt>
              <dd className="text-4xl font-semibold tracking-tight tabular-nums">
                {latest?.ticket ?? "–"}
              </dd>
              {latest?.counter && (
                <dd className="text-sm text-muted-foreground">
                  {latest.counter}
                </dd>
              )}
            </div>
            <div className="grid content-start gap-1">
              <dt className="text-sm text-muted-foreground">
                {t("page.next")}
              </dt>
              <dd className="text-4xl font-semibold tracking-tight text-muted-foreground tabular-nums">
                {queue.next}
              </dd>
            </div>
          </dl>
          {queue.calls.length > 1 ? (
            <ul
              aria-label={t("page.before")}
              className="grid content-start text-sm"
            >
              {queue.calls.slice(1, 5).map((call) => (
                <li
                  key={call.id}
                  className="grid grid-cols-[5rem_1fr_auto] gap-3 border-b py-1.5 last:border-b-0"
                >
                  <span className="truncate font-medium tabular-nums">
                    {call.ticket}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {call.counter}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {time(call.calledAt)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              {latest ? t("page.noneBefore") : t("page.noneToday")}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {queue.enabled && session.can("plugin.now_serving.call") && (
            <Link
              className={buttonVariants()}
              to={`/now-serving?${new URLSearchParams({ queue: queue.id })}`}
            >
              <Ticket data-icon="inline-start" aria-hidden="true" />
              {t("page.openCounter")}
            </Link>
          )}
          {dataSource && session.can("widget.edit") && (
            <Link
              className={buttonVariants({ variant: "outline" })}
              to={`/widgets/new/now_serving_now-serving?${new URLSearchParams({ dataSource, returnTo: route })}`}
            >
              <MonitorPlay data-icon="inline-start" aria-hidden="true" />
              {t("page.addWidget")}
            </Link>
          )}
          {queue.enabled && session.can("plugin.now_serving.reset") && (
            <NextNumberDialog queue={queue} />
          )}
          {session.canManage && (
            <Link
              className={buttonVariants({ variant: "outline" })}
              to={`${route}/${queue.id}`}
              aria-label={t("page.editNamed", { name: queue.name })}
            >
              <Pencil data-icon="inline-start" aria-hidden="true" />
              {t("page.edit")}
            </Link>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
