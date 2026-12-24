import type { FormField, FormSchema } from "../types";
import { isPresentationControl, type FormsT } from "./formSchema";
import { coerceScalar } from "./formValues";

/** An answer as a person reads it. Empty when there is none. */
export function answerText(
  field: FormField,
  value: unknown,
  t: FormsT,
  locale: string,
): string {
  switch (field.control) {
    case "boolean":
      return value === true || value === "true"
        ? t("review.yes")
        : t("review.no");
    case "multi_select":
      return Array.isArray(value)
        ? value.map((item) => optionLabel(field, String(item))).join(", ")
        : "";
    case "select":
      return optionLabel(field, coerceScalar(value));
    case "date": {
      // A calendar date has no time zone, so it must not shift with the reader's.
      const text = coerceScalar(value);
      const date = new Date(`${text}T00:00:00Z`);
      return Number.isNaN(date.getTime())
        ? text
        : date.toLocaleDateString(locale, {
            dateStyle: "medium",
            timeZone: "UTC",
          });
    }
    case "datetime": {
      const text = coerceScalar(value);
      const date = new Date(text);
      return Number.isNaN(date.getTime())
        ? text
        : date.toLocaleString(locale, {
            dateStyle: "medium",
            timeStyle: "short",
          });
    }
    case "number":
    case "integer": {
      const text = coerceScalar(value);
      return text === "" || Number.isNaN(Number(text))
        ? text
        : Number(text).toLocaleString(locale);
    }
    default:
      return coerceScalar(value);
  }
}

function optionLabel(field: FormField, value: string): string {
  return (
    field.options?.find((option) => option.value === value)?.label || value
  );
}

/** The questions a person answers, without headings and instructions. */
export function answerFields(schema: FormSchema): FormField[] {
  return schema.fields.filter((field) => !isPresentationControl(field.control));
}

/** The written answers that the title does not already show. */
export function answerPreview(
  schema: FormSchema,
  values: Record<string, unknown>,
  title: string,
): string {
  return schema.fields
    .filter(
      ({ control }) => control === "short_text" || control === "long_text",
    )
    .map((field) => coerceScalar(values[field.key]).trim())
    .filter((text) => text !== "" && text !== title.trim())
    .slice(0, 2)
    .join(" · ");
}
