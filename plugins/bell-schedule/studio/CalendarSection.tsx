import { Plus, Trash2 } from "lucide-react";
import { DateInput, FormField, usePluginTranslation } from "@tilecast/studio";
import { Button } from "@tilecast/studio/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tilecast/studio/ui/card";
import { Field, FieldError, FieldLabel } from "@tilecast/studio/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@tilecast/studio/ui/native-select";
import { newKey, type CalendarDraft, type ScheduleDraft } from "./model";
import en from "./locales/en.json";

/** Holidays and days planned to run another day type. */
export function CalendarSection({
  draft,
  problemAt,
  onChange,
}: {
  draft: ScheduleDraft;
  problemAt: (at: string) => string | undefined;
  onChange: (change: Partial<ScheduleDraft>) => void;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const patch = (key: string, change: Partial<CalendarDraft>) =>
    onChange({
      calendar: draft.calendar.map((entry) =>
        entry.key === key ? { ...entry, ...change } : entry,
      ),
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("calendar.title")}</h2>
        </CardTitle>
        <CardDescription>{t("calendar.description")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {draft.calendar.map((entry, index) => {
          const error = problemAt(entry.key);
          return (
            <div
              key={entry.key}
              role="group"
              aria-label={t("calendar.row", { number: index + 1 })}
              className="grid items-end gap-3 border-b pb-4 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.1fr)_2.25rem]"
            >
              <FormField
                id={`label-${entry.key}`}
                label={t("calendar.name")}
                placeholder={t("calendar.namePlaceholder")}
                maxLength={60}
                value={entry.label}
                onChange={(event) =>
                  patch(entry.key, { label: event.target.value })
                }
              />
              <Field>
                <FieldLabel htmlFor={`start-${entry.key}`}>
                  {t("calendar.first")}
                </FieldLabel>
                <DateInput
                  id={`start-${entry.key}`}
                  value={entry.start}
                  aria-invalid={Boolean(error)}
                  onChange={(start) => patch(entry.key, { start })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`end-${entry.key}`}>
                  {t("calendar.last")}
                </FieldLabel>
                <DateInput
                  id={`end-${entry.key}`}
                  value={entry.end}
                  min={entry.start || undefined}
                  aria-invalid={Boolean(error)}
                  onChange={(end) => patch(entry.key, { end })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`type-${entry.key}`}>
                  {t("calendar.dayType")}
                </FieldLabel>
                <NativeSelect
                  id={`type-${entry.key}`}
                  className="w-full"
                  value={entry.dayType}
                  onChange={(event) =>
                    patch(entry.key, { dayType: event.target.value })
                  }
                >
                  <NativeSelectOption value="">
                    {t("day.closed")}
                  </NativeSelectOption>
                  {draft.dayTypes.map((dayType) => (
                    <NativeSelectOption key={dayType.key} value={dayType.key}>
                      {dayType.name || t("dayTypes.unnamed")}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("calendar.remove", { number: index + 1 })}
                onClick={() =>
                  onChange({
                    calendar: draft.calendar.filter(
                      (other) => other.key !== entry.key,
                    ),
                  })
                }
              >
                <Trash2 aria-hidden="true" />
              </Button>
              {error && (
                <FieldError className="col-span-full">{error}</FieldError>
              )}
            </div>
          );
        })}
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={draft.calendar.length >= 100}
            onClick={() =>
              onChange({
                calendar: [
                  ...draft.calendar,
                  {
                    key: newKey(),
                    start: "",
                    end: "",
                    dayType: "",
                    label: "",
                  },
                ],
              })
            }
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            {t("calendar.add")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
