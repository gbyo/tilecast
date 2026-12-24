import { useId, useState, type FormEvent } from "react";
import { BellRing, Megaphone, Undo2 } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import {
  Brand,
  apiErrorMessage,
  useFormatLocale,
  usePluginTranslation,
  useStudioSession,
} from "@tilecast/studio";
import { Alert, AlertDescription } from "@tilecast/studio/ui/alert";
import { Button } from "@tilecast/studio/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tilecast/studio/ui/empty";
import { Field, FieldLabel } from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tilecast/studio/ui/select";
import { Skeleton } from "@tilecast/studio/ui/skeleton";
import { useQueueAction, useQueues } from "./api";
import type { Queue } from "./types";
import en from "./locales/en.json";

/**
 * The page a clerk keeps open all day. The queue and the counter are in the
 * address, so each window can bookmark its own.
 */
export function CounterPage() {
  const { t } = usePluginTranslation("now_serving", en);
  const session = useStudioSession();
  const [params, setParams] = useSearchParams();
  const queues = useQueues(3_000);
  const items = (queues.data?.items ?? []).filter(({ enabled }) => enabled);
  const queue = items.find(({ id }) => id === params.get("queue")) ?? items[0];
  const counter =
    queue?.counters.find((name) => name === params.get("counter")) ??
    (queue?.counters.length === 1 ? queue.counters[0]! : "");
  const choose = (next: { queue: string; counter?: string }) =>
    setParams(
      { queue: next.queue, ...(next.counter ? { counter: next.counter } : {}) },
      { replace: true },
    );
  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="flex flex-wrap items-center gap-3 border-b px-4 py-3 sm:px-6">
        <div className="me-auto flex items-center gap-3">
          <Brand compact />
          <h1 className="font-semibold">{t("counter.title")}</h1>
        </div>
        {queue && items.length > 1 && (
          <Picker
            label={t("counter.queue")}
            value={queue.id}
            options={items.map(({ id, name }) => ({ value: id, label: name }))}
            onChange={(id) => choose({ queue: id })}
          />
        )}
        {queue && queue.counters.length > 1 && (
          <Picker
            label={t("counter.counter")}
            placeholder={t("counter.choose")}
            value={counter}
            options={queue.counters.map((name) => ({
              value: name,
              label: name,
            }))}
            onChange={(name) => choose({ queue: queue.id, counter: name })}
          />
        )}
        {session.can("plugins.manage") && (
          <Link to="/plugins/now-serving" className="text-link text-sm">
            {t("counter.studio")}
          </Link>
        )}
      </header>
      <main className="mx-auto grid w-full max-w-5xl flex-1 content-start gap-6 p-4 sm:p-6">
        {queues.isError && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{apiErrorMessage(queues.error)}</AlertDescription>
          </Alert>
        )}
        {queues.isPending && <Skeleton className="h-96 w-full rounded-xl" />}
        {queues.isSuccess && !queue && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Megaphone aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t("counter.noneTitle")}</EmptyTitle>
              <EmptyDescription>{t("counter.noneBody")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {queue && <Counter key={queue.id} queue={queue} counter={counter} />}
      </main>
    </div>
  );
}

function Picker({
  label,
  value,
  options,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      value={value || null}
      items={options}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger aria-label={label} className="h-11! min-w-40">
        <SelectValue placeholder={placeholder ?? label} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Counter({ queue, counter }: { queue: Queue; counter: string }) {
  const { t } = usePluginTranslation("now_serving", en);
  const locale = useFormatLocale();
  const typedId = useId();
  const [typed, setTyped] = useState("");
  const action = useQueueAction(queue.id);
  const ready = queue.counters.length === 0 || counter !== "";
  // What this window is serving, not what another one called a moment ago.
  const mine = queue.calls.find((call) => call.counter === counter);
  const busy = action.isPending;
  const callTyped = (event: FormEvent) => {
    event.preventDefault();
    const ticket = typed.trim();
    if (ticket === "" || !ready || busy) return;
    action.mutate(
      { kind: "call", counter, ticket },
      { onSuccess: () => setTyped("") },
    );
  };
  return (
    <>
      {action.isError && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{apiErrorMessage(action.error)}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <section className="grid content-start gap-4">
          <div
            className="grid justify-items-center gap-1 rounded-xl border py-8"
            role="status"
          >
            <p className="text-muted-foreground">
              {counter
                ? t("counter.servingAt", { counter })
                : t("counter.serving")}
            </p>
            <p className="max-w-full truncate px-4 text-7xl font-semibold tracking-tight tabular-nums sm:text-8xl">
              {ready ? (mine?.ticket ?? "–") : "–"}
            </p>
          </div>
          <Button
            className="h-24 text-2xl sm:text-3xl"
            disabled={!ready || busy}
            onClick={() => action.mutate({ kind: "call", counter })}
          >
            <Megaphone className="size-7!" aria-hidden="true" />
            {t("counter.callNext", { number: queue.next })}
          </Button>
          {!ready && (
            <p className="text-center text-sm text-muted-foreground">
              {t("counter.chooseFirst")}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Button
              variant="outline"
              className="h-14"
              disabled={!ready || !mine || busy}
              onClick={() =>
                mine && action.mutate({ kind: "repeat", call: mine.id })
              }
            >
              <BellRing data-icon="inline-start" aria-hidden="true" />
              {t("counter.again")}
            </Button>
            <Button
              variant="outline"
              className="h-14"
              disabled={!ready || !mine || busy}
              onClick={() =>
                mine && action.mutate({ kind: "undo", call: mine.id })
              }
            >
              <Undo2 data-icon="inline-start" aria-hidden="true" />
              {t("counter.undo")}
            </Button>
          </div>
          <form onSubmit={callTyped}>
            <Field>
              <FieldLabel htmlFor={typedId}>{t("counter.other")}</FieldLabel>
              <div className="flex gap-2">
                <Input
                  id={typedId}
                  className="h-11"
                  autoComplete="off"
                  maxLength={12}
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                />
                <Button
                  type="submit"
                  variant="outline"
                  className="h-11"
                  disabled={typed.trim() === "" || !ready || busy}
                >
                  {t("counter.call")}
                </Button>
              </div>
            </Field>
          </form>
        </section>
        <section className="grid content-start gap-2">
          <h2 className="text-sm font-medium">{t("counter.recent")}</h2>
          {queue.calls.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("page.noneToday")}
            </p>
          ) : (
            <ul>
              {queue.calls.slice(0, 8).map((call) => (
                <li
                  key={call.id}
                  className="flex items-center gap-3 border-b py-1.5"
                >
                  <span className="min-w-16 text-lg font-semibold tabular-nums">
                    {call.ticket}
                  </span>
                  <span className="grid min-w-0 flex-1 text-sm text-muted-foreground">
                    <span className="truncate">{call.counter}</span>
                    <time dateTime={call.calledAt} className="tabular-nums">
                      {new Date(call.calledAt).toLocaleTimeString(locale, {
                        timeStyle: "short",
                      })}
                    </time>
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    className="size-11"
                    aria-label={t("counter.againNamed", {
                      number: call.ticket,
                    })}
                    disabled={busy}
                    onClick={() =>
                      action.mutate({ kind: "repeat", call: call.id })
                    }
                  >
                    <BellRing aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
