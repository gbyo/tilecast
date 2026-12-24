/**
 * Which rows a screen shows when rows have a date: every row, or only the ones
 * for today, this week, or another date. The Player picks them, so a screen
 * moves to the next day without a refresh.
 */
import { useTranslation } from "react-i18next";
import type { DateSelection } from "../../api/types";
import { DateInput } from "../../components/date-picker";
import { Field, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { SelectField } from "./SettingsSection";

const showOptions = [
  { value: "all", labelKey: "dataSources.dateRows.all" },
  { value: "today", labelKey: "dataSources.dateRows.today" },
  { value: "tomorrow", labelKey: "dataSources.dateRows.tomorrow" },
  { value: "next_available", labelKey: "dataSources.dateRows.next" },
  { value: "current_week", labelKey: "dataSources.dateRows.week" },
  { value: "custom_range", labelKey: "dataSources.dateRows.range" },
] as const;

const noMatchOptions = [
  { value: "empty", labelKey: "dataSources.structured.noMatchEmpty" },
  {
    value: "fallback_text",
    labelKey: "dataSources.structured.noMatchFallback",
  },
  {
    value: "next_available",
    labelKey: "dataSources.structured.noMatchNext",
  },
  { value: "hide", labelKey: "dataSources.structured.noMatchHide" },
  {
    value: "last_known_good",
    labelKey: "dataSources.structured.noMatchLastGood",
  },
] as const;

// Date format samples (YYYY-MM-DD, RFC 3339, …) are code, not prose: every
// language repeats them verbatim under these keys.
const dateFormatOptions = [
  { value: "auto", labelKey: "dataSources.options.dateAutoSafe" },
  { value: "iso_date", labelKey: "dataSources.options.dateIso" },
  { value: "us_date", labelKey: "dataSources.options.dateUs" },
  { value: "us_short", labelKey: "dataSources.options.dateUsShort" },
  { value: "day_first_date", labelKey: "dataSources.options.dateDayFirst" },
  {
    value: "day_first_short",
    labelKey: "dataSources.options.dateDayFirstShort",
  },
  { value: "day_month_name", labelKey: "dataSources.options.dateDayMonth" },
  { value: "rfc3339", labelKey: "dataSources.options.dateRfc3339" },
] as const;

type Props = {
  selection: DateSelection;
  disabled: boolean;
  onChange: (patch: Partial<DateSelection>) => void;
};

/** The choice itself. */
export function ShowRowsField({ selection, disabled, onChange }: Props) {
  const { t } = useTranslation("content");
  return (
    <SelectField
      id="date-rows-show"
      label={t("dataSources.dateRows.show")}
      value={selection.enabled ? selection.mode : "all"}
      disabled={disabled}
      description={
        selection.enabled && selection.mode !== "custom_range"
          ? t("dataSources.dateRows.hint")
          : undefined
      }
      options={showOptions.map((option) => ({
        value: option.value,
        label: t(option.labelKey),
      }))}
      onChange={(next) =>
        onChange(
          next === "all" ? { enabled: false } : { enabled: true, mode: next },
        )
      }
    />
  );
}

/** What the choice needs answered. Nothing while every row shows. */
export function ShowRowsDetails({ selection, disabled, onChange }: Props) {
  const { t } = useTranslation("content");
  if (!selection.enabled) return null;
  // One day has no earlier dates to leave out.
  const severalDays =
    selection.mode === "current_week" || selection.mode === "custom_range";
  return (
    <>
      {selection.mode === "custom_range" && (
        <div className="grid gap-4 @md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="date-start">
              {t("dataSources.structured.startDate")}
            </FieldLabel>
            <DateInput
              id="date-start"
              value={selection.customStartDate ?? ""}
              disabled={disabled}
              onChange={(value) => onChange({ customStartDate: value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="date-end">
              {t("dataSources.structured.endDate")}
            </FieldLabel>
            <DateInput
              id="date-end"
              value={selection.customEndDate ?? ""}
              disabled={disabled}
              onChange={(value) => onChange({ customEndDate: value })}
            />
          </Field>
        </div>
      )}
      {severalDays && (
        // The wrapping label names the switch; no extra aria-label.
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={selection.excludePast}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChange({ excludePast: checked === true })
            }
          />
          <span>{t("dataSources.structured.excludePast")}</span>
        </label>
      )}
      <SelectField
        id="date-no-match"
        label={t("dataSources.dateRows.noMatch")}
        value={selection.noMatchBehavior}
        disabled={disabled}
        options={noMatchOptions.map((option) => ({
          value: option.value,
          label: t(option.labelKey),
        }))}
        onChange={(next) => onChange({ noMatchBehavior: next })}
      />
      {selection.noMatchBehavior === "fallback_text" && (
        <Field>
          <FieldLabel htmlFor="date-fallback">
            {t("dataSources.structured.fallbackText")}
          </FieldLabel>
          <Input
            id="date-fallback"
            value={selection.fallbackText ?? ""}
            disabled={disabled}
            onChange={(event) => onChange({ fallbackText: event.target.value })}
          />
        </Field>
      )}
    </>
  );
}

export function DateFormatField({ selection, disabled, onChange }: Props) {
  const { t } = useTranslation("content");
  return (
    <SelectField
      id="date-format"
      label={t("dataSources.structured.dateFormat")}
      value={selection.dateFormat}
      disabled={disabled}
      options={dateFormatOptions.map((option) => ({
        value: option.value,
        label: t(option.labelKey),
      }))}
      onChange={(next) => onChange({ dateFormat: next })}
    />
  );
}

export function DateTimezoneField({ selection, disabled, onChange }: Props) {
  const { t } = useTranslation("content");
  return (
    <Field>
      <FieldLabel htmlFor="date-timezone">
        {t("dataSources.editor.timezone")}
      </FieldLabel>
      <Input
        id="date-timezone"
        value={selection.timezone}
        disabled={disabled}
        onChange={(event) => onChange({ timezone: event.target.value })}
      />
    </Field>
  );
}
