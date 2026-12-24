import { useState } from "react";
import { FormField, usePluginTranslation } from "@tilecast/studio";
import { Alert, AlertDescription } from "@tilecast/studio/ui/alert";
import { Button } from "@tilecast/studio/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tilecast/studio/ui/dialog";
import { Field, FieldLabel } from "@tilecast/studio/ui/field";
import { RadioGroup, RadioGroupItem } from "@tilecast/studio/ui/radio-group";
import {
  planDay,
  refitDay,
  type DayTypeDraft,
  type PeriodDraft,
} from "./model";
import en from "./locales/en.json";

type Mode = "refit" | "plan";

/**
 * Sets a whole day at once: move the periods it has to a new first and last
 * bell, or replace them with equal classes.
 */
export function SetTimesDialog({
  dayType,
  onClose,
  onApply,
}: {
  dayType: DayTypeDraft;
  onClose: () => void;
  onApply: (periods: PeriodDraft[]) => void;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const hasPeriods = dayType.periods.length > 0;
  const [mode, setMode] = useState<Mode>(hasPeriods ? "refit" : "plan");
  const starts = dayType.periods.map((period) => period.start).sort();
  const ends = dayType.periods.map((period) => period.end).sort();
  const [start, setStart] = useState(starts[0] ?? "08:00");
  const [end, setEnd] = useState(ends.at(-1) ?? "15:00");
  const [classes, setClasses] = useState("7");
  const [passing, setPassing] = useState("5");
  const [lunchAfter, setLunchAfter] = useState("4");
  const [lunchMinutes, setLunchMinutes] = useState("30");
  const [failed, setFailed] = useState(false);
  const whole = (value: string, maximum: number) =>
    Math.max(0, Math.min(maximum, Math.trunc(Number(value) || 0)));
  const apply = () => {
    const periods =
      mode === "refit"
        ? refitDay(dayType.periods, start, end)
        : planDay(
            {
              start,
              end,
              classes: whole(classes, 20),
              passing: whole(passing, 60),
              lunchAfter: whole(lunchAfter, 20),
              lunchMinutes: whole(lunchMinutes, 180),
            },
            {
              period: (number) => t("editor.periodName", { number }),
              lunch: t("kinds.lunch"),
            },
          );
    if (periods) onApply(periods);
    else setFailed(true);
  };
  const number = (
    id: string,
    label: string,
    value: string,
    set: (value: string) => void,
    hint?: string,
  ) => (
    <FormField
      id={id}
      label={label}
      hint={hint}
      type="number"
      inputMode="numeric"
      min={0}
      value={value}
      onChange={(event) => set(event.target.value)}
    />
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("times.title")}</DialogTitle>
          <DialogDescription>{t("times.description")}</DialogDescription>
        </DialogHeader>
        {hasPeriods && (
          <RadioGroup
            aria-label={t("times.title")}
            value={mode}
            onValueChange={(value) => {
              setMode(value as Mode);
              setFailed(false);
            }}
          >
            <Field orientation="horizontal">
              <RadioGroupItem value="refit" id="times-refit" />
              <FieldLabel htmlFor="times-refit">{t("times.refit")}</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <RadioGroupItem value="plan" id="times-plan" />
              <FieldLabel htmlFor="times-plan">{t("times.plan")}</FieldLabel>
            </Field>
          </RadioGroup>
        )}
        <div className="grid grid-cols-2 items-start gap-4">
          <FormField
            id="times-start"
            type="time"
            label={t("times.first")}
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
          <FormField
            id="times-end"
            type="time"
            label={t("times.last")}
            value={end}
            onChange={(event) => setEnd(event.target.value)}
          />
          {mode === "plan" && (
            <>
              {number("times-classes", t("times.classes"), classes, setClasses)}
              {number("times-passing", t("times.passing"), passing, setPassing)}
              {number(
                "times-lunch-after",
                t("times.lunchAfter"),
                lunchAfter,
                setLunchAfter,
                t("times.lunchAfterHint"),
              )}
              {number(
                "times-lunch-minutes",
                t("times.lunchMinutes"),
                lunchMinutes,
                setLunchMinutes,
              )}
            </>
          )}
        </div>
        {failed && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              {t(mode === "refit" ? "times.refitFailed" : "times.planFailed")}
            </AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("actions.cancel")}
          </Button>
          <Button type="button" onClick={apply}>
            {t("times.apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
