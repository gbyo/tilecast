import { useFormatLocale, usePluginTranslation } from "@tilecast/studio";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldTitle,
} from "@tilecast/studio/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@tilecast/studio/ui/toggle-group";
import { weekdays } from "./format";
import en from "./locales/en.json";

/** Days of the week as toggle buttons. */
export function WeekdayField({
  label,
  value,
  taken = {},
  error,
  onChange,
}: {
  label: string;
  value: readonly number[];
  /** Days another day type already uses, with its name. */
  taken?: Readonly<Record<number, string>>;
  error?: string;
  onChange: (value: number[]) => void;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const locale = useFormatLocale();
  const days = weekdays(locale);
  const used = days.filter(
    (day) => day.value in taken && !value.includes(day.value),
  );
  return (
    <Field>
      <FieldTitle>{label}</FieldTitle>
      <ToggleGroup
        multiple
        variant="outline"
        spacing={1}
        className="flex-wrap"
        aria-label={label}
        value={value.map(String)}
        onValueChange={(next: string[]) =>
          onChange(next.map(Number).sort((a, b) => a - b))
        }
      >
        {days.map((day) => (
          <ToggleGroupItem
            key={day.value}
            value={String(day.value)}
            aria-label={day.long}
            disabled={used.includes(day)}
            className="aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          >
            {day.short}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {used.length > 0 && (
        <FieldDescription>
          {used
            .map((day) =>
              t("dayTypes.taken", { day: day.long, name: taken[day.value] }),
            )
            .join(" ")}
        </FieldDescription>
      )}
      {error && <FieldError>{error}</FieldError>}
    </Field>
  );
}
