import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  FormField,
  apiErrorMessage,
  toast,
  useFormatLocale,
  usePluginTranslation,
  useStudioSession,
} from "@tilecast/studio";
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
import { api } from "./api";
import { formatDay } from "./format";
import type { SchoolDay, SchoolOverview } from "./types";
import en from "./locales/en.json";

const CLOSED = "closed";
const typeValue = (index: number) => `type-${index}`;

/** Picks another day type for one date, or closes school for it. */
export function ChangeDayDialog({
  school,
  day,
  onClose,
  onChanged,
}: {
  school: SchoolOverview;
  day: SchoolDay;
  onClose: () => void;
  onChanged: (next: SchoolOverview) => void;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const locale = useFormatLocale();
  const session = useStudioSession();
  const current = school.dayTypes.indexOf(day.dayType);
  const [choice, setChoice] = useState(
    day.closed || current < 0 ? CLOSED : typeValue(current),
  );
  const [label, setLabel] = useState(day.source === "change" ? day.label : "");
  const closed = choice === CLOSED;
  const save = useMutation({
    mutationFn: () =>
      api.changeDay(
        school.id,
        day.date,
        {
          closed,
          dayType: closed
            ? ""
            : (school.dayTypes.find(
                (_, index) => typeValue(index) === choice,
              ) ?? ""),
          label: label.trim(),
        },
        session.csrfToken,
      ),
    onSuccess: (next) => {
      toast.add({ title: t("change.saved"), type: "success" });
      onChanged(next);
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {t("change.title", {
                day: formatDay(day.date, locale, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                }),
              })}
            </DialogTitle>
            <DialogDescription>
              {t("change.body", { name: school.name })}
            </DialogDescription>
          </DialogHeader>
          <RadioGroup
            aria-label={t("change.dayType")}
            value={choice}
            onValueChange={(value) => setChoice(value as string)}
          >
            {school.dayTypes.map((name, index) => (
              <Field key={name} orientation="horizontal">
                <RadioGroupItem
                  value={typeValue(index)}
                  id={`day-type-${index}`}
                />
                <FieldLabel htmlFor={`day-type-${index}`}>{name}</FieldLabel>
              </Field>
            ))}
            <Field orientation="horizontal">
              <RadioGroupItem value={CLOSED} id="day-type-closed" />
              <FieldLabel htmlFor="day-type-closed">
                {t("day.closed")}
              </FieldLabel>
            </Field>
          </RadioGroup>
          <FormField
            id="day-label"
            label={t("change.label")}
            hint={t(closed ? "change.labelClosedHint" : "change.labelHint")}
            maxLength={60}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
          {save.isError && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{apiErrorMessage(save.error)}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("actions.cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {t("change.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
