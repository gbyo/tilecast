import { useState } from "react";
import { Copy, Plus, Trash2, Wand2 } from "lucide-react";
import { FormField, usePluginTranslation } from "@tilecast/studio";
import { Button } from "@tilecast/studio/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tilecast/studio/ui/card";
import { FieldError } from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@tilecast/studio/ui/native-select";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@tilecast/studio/ui/tabs";
import { DayTimeline } from "./DayTimeline";
import {
  clockOf,
  minutesOf,
  newKey,
  type DayTypeDraft,
  type PeriodDraft,
} from "./model";
import { SetTimesDialog } from "./SetTimesDialog";
import type { PeriodKind } from "./types";
import { WeekdayField } from "./WeekdayField";
import en from "./locales/en.json";

const kinds: PeriodKind[] = ["class", "lunch", "break", "activity"];

/** The day types, one at a time, each with its weekdays and periods. */
export function DayTypesSection({
  dayTypes,
  problemAt,
  onChange,
}: {
  dayTypes: DayTypeDraft[];
  problemAt: (at: string) => string | undefined;
  onChange: (dayTypes: DayTypeDraft[]) => void;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const [selected, setSelected] = useState(dayTypes[0]?.key ?? "");
  const active =
    dayTypes.find((dayType) => dayType.key === selected) ?? dayTypes[0];
  const replace = (next: DayTypeDraft) =>
    onChange(
      dayTypes.map((dayType) => (dayType.key === next.key ? next : dayType)),
    );
  const add = (dayType: DayTypeDraft) => {
    onChange([...dayTypes, dayType]);
    setSelected(dayType.key);
  };
  const hasProblem = (dayType: DayTypeDraft) =>
    Boolean(
      problemAt(dayType.key) ??
      dayType.periods.find((period) => problemAt(period.key)),
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("dayTypes.title")}</h2>
        </CardTitle>
        <CardDescription>{t("dayTypes.description")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {problemAt("dayTypes") && (
          <FieldError>{problemAt("dayTypes")}</FieldError>
        )}
        <Tabs
          value={active?.key ?? ""}
          onValueChange={(value) => setSelected(String(value))}
          className="gap-5"
        >
          <div className="flex flex-wrap items-center gap-2">
            <TabsList className="h-auto! flex-wrap justify-start">
              {dayTypes.map((dayType) => (
                <TabsTrigger key={dayType.key} value={dayType.key}>
                  {dayType.name.trim() || t("dayTypes.unnamed")}
                  {hasProblem(dayType) && (
                    <span className="text-destructive">
                      {t("dayTypes.needsAttention")}
                    </span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={dayTypes.length >= 20}
              onClick={() =>
                add({ key: newKey(), name: "", weekdays: [], periods: [] })
              }
            >
              <Plus data-icon="inline-start" aria-hidden="true" />
              {t("dayTypes.add")}
            </Button>
          </div>
          {active && (
            <TabsContent value={active.key} key={active.key}>
              <DayTypeEditor
                dayType={active}
                taken={Object.fromEntries(
                  dayTypes
                    .filter((other) => other.key !== active.key)
                    .flatMap((other) =>
                      other.weekdays.map((day) => [
                        day,
                        other.name || t("dayTypes.unnamed"),
                      ]),
                    ),
                )}
                problemAt={problemAt}
                onChange={replace}
                onDuplicate={() =>
                  add({
                    key: newKey(),
                    name: t("dayTypes.copyName", { name: active.name }),
                    weekdays: [],
                    periods: active.periods.map((period) => ({
                      ...period,
                      key: newKey(),
                    })),
                  })
                }
                {...(dayTypes.length > 1
                  ? {
                      onRemove: () => {
                        onChange(
                          dayTypes.filter((other) => other.key !== active.key),
                        );
                      },
                    }
                  : {})}
              />
            </TabsContent>
          )}
        </Tabs>
      </CardContent>
    </Card>
  );
}

function DayTypeEditor({
  dayType,
  taken,
  problemAt,
  onChange,
  onDuplicate,
  onRemove,
}: {
  dayType: DayTypeDraft;
  taken: Readonly<Record<number, string>>;
  problemAt: (at: string) => string | undefined;
  onChange: (next: DayTypeDraft) => void;
  onDuplicate: () => void;
  onRemove?: () => void;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const [settingTimes, setSettingTimes] = useState(false);
  const setPeriods = (periods: PeriodDraft[]) =>
    onChange({ ...dayType, periods });
  const patch = (key: string, change: Partial<PeriodDraft>) =>
    setPeriods(
      dayType.periods.map((period) =>
        period.key === key ? { ...period, ...change } : period,
      ),
    );
  const append = () => {
    const last = dayType.periods.at(-1);
    const from = (last && minutesOf(last.end)) ?? 8 * 60 - 5;
    setPeriods([
      ...dayType.periods,
      {
        key: newKey(),
        name: t("editor.periodName", {
          number:
            dayType.periods.filter((period) => period.kind === "class").length +
            1,
        }),
        kind: "class",
        start: clockOf(from + 5),
        end: clockOf(from + 50),
      },
    ]);
  };
  return (
    <div className="grid gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          id={`name-${dayType.key}`}
          label={t("dayTypes.name")}
          placeholder={t("dayTypes.namePlaceholder")}
          maxLength={40}
          value={dayType.name}
          error={problemAt(dayType.key)}
          onChange={(event) =>
            onChange({ ...dayType, name: event.target.value })
          }
        />
        <WeekdayField
          label={t("dayTypes.weekdays")}
          value={dayType.weekdays}
          taken={taken}
          onChange={(weekdays) => onChange({ ...dayType, weekdays })}
        />
      </div>
      <DayTimeline
        periods={dayType.periods.map((period) => ({
          id: period.key,
          name: period.name,
          kind: period.kind,
          start: minutesOf(period.start) ?? 0,
          end: minutesOf(period.end) ?? 0,
        }))}
      />
      {dayType.periods.length > 0 ? (
        <div className="grid gap-2">
          <div
            aria-hidden="true"
            className="hidden grid-cols-[minmax(0,1fr)_8.5rem_8rem_8rem_2.25rem] gap-2 text-xs font-medium text-muted-foreground sm:grid"
          >
            <span>{t("periods.name")}</span>
            <span>{t("periods.kind")}</span>
            <span>{t("periods.start")}</span>
            <span>{t("periods.end")}</span>
          </div>
          {dayType.periods.map((period, index) => {
            const row = t("periods.row", { number: index + 1 });
            const error = problemAt(period.key);
            const errorId = `error-${period.key}`;
            return (
              <div
                key={period.key}
                role="group"
                aria-label={row}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.25rem] gap-2 border-b pb-3 sm:grid-cols-[minmax(0,1fr)_8.5rem_8rem_8rem_2.25rem] sm:border-0 sm:pb-0"
              >
                <Input
                  className="col-span-2 sm:col-span-1"
                  aria-label={t("periods.name")}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? errorId : undefined}
                  maxLength={60}
                  value={period.name}
                  onChange={(event) =>
                    patch(period.key, { name: event.target.value })
                  }
                />
                <NativeSelect
                  className="order-last col-span-2 w-full sm:order-none sm:col-span-1"
                  aria-label={t("periods.kind")}
                  value={period.kind}
                  onChange={(event) =>
                    patch(period.key, {
                      kind: event.target.value as PeriodKind,
                    })
                  }
                >
                  {kinds.map((kind) => (
                    <NativeSelectOption key={kind} value={kind}>
                      {t(`kinds.${kind}`)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <Input
                  type="time"
                  className="order-1 sm:order-none"
                  aria-label={t("periods.start")}
                  aria-invalid={Boolean(error)}
                  value={period.start}
                  onChange={(event) =>
                    patch(period.key, { start: event.target.value })
                  }
                />
                <Input
                  type="time"
                  className="order-1 sm:order-none"
                  aria-label={t("periods.end")}
                  aria-invalid={Boolean(error)}
                  value={period.end}
                  onChange={(event) =>
                    patch(period.key, { end: event.target.value })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("periods.remove", { name: period.name })}
                  onClick={() =>
                    setPeriods(
                      dayType.periods.filter(
                        (other) => other.key !== period.key,
                      ),
                    )
                  }
                >
                  <Trash2 aria-hidden="true" />
                </Button>
                {error && (
                  <FieldError id={errorId} className="order-last col-span-full">
                    {error}
                  </FieldError>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("periods.empty")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={append}>
          <Plus data-icon="inline-start" aria-hidden="true" />
          {t("periods.add")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => setSettingTimes(true)}
        >
          <Wand2 data-icon="inline-start" aria-hidden="true" />
          {t("times.open")}
        </Button>
        <Button type="button" variant="outline" onClick={onDuplicate}>
          <Copy data-icon="inline-start" aria-hidden="true" />
          {t("dayTypes.duplicate")}
        </Button>
        {onRemove && (
          <Button type="button" variant="ghost" onClick={onRemove}>
            <Trash2 data-icon="inline-start" aria-hidden="true" />
            {t("dayTypes.remove")}
          </Button>
        )}
      </div>
      {settingTimes && (
        <SetTimesDialog
          dayType={dayType}
          onClose={() => setSettingTimes(false)}
          onApply={(periods) => {
            setPeriods(periods);
            setSettingTimes(false);
          }}
        />
      )}
    </div>
  );
}
