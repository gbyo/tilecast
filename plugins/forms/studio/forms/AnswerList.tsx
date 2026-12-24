import { useFormatLocale, usePluginTranslation } from "@tilecast/studio";
import en from "../locales/en.json";
import type { FormField, FormSchema } from "../types";
import { answerText } from "./answers";

/** A response as text to read, in the order the form asks. */
export function AnswerList({
  schema,
  values,
  imageUrl,
}: {
  schema: FormSchema;
  values: Record<string, unknown>;
  imageUrl: (fieldKey: string) => string | undefined;
}) {
  return (
    <div className="grid gap-6">
      {groupBySection(schema.fields).map(({ heading, fields }, index) => (
        <section key={heading?.key ?? index} className="grid gap-5">
          {heading && (
            <h3 className="border-t border-border pt-5 text-base font-semibold">
              {heading.label}
            </h3>
          )}
          {fields.length > 0 && (
            <dl className="grid gap-5">
              {fields.map((field) => (
                <div key={field.key} className="grid gap-1">
                  <dt className="text-sm text-muted-foreground">
                    {field.label}
                  </dt>
                  <dd className="text-base whitespace-pre-wrap wrap-anywhere">
                    <Answer
                      field={field}
                      value={values[field.key]}
                      imageUrl={imageUrl(field.key)}
                    />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      ))}
    </div>
  );
}

type Section = { heading?: FormField; fields: FormField[] };

function groupBySection(fields: FormField[]): Section[] {
  const sections: Section[] = [{ fields: [] }];
  for (const field of fields) {
    if (field.control === "section") {
      sections.push({ heading: field, fields: [] });
    } else if (field.control !== "help_text") {
      sections.at(-1)!.fields.push(field);
    }
  }
  return sections.filter(({ heading, fields }) => heading || fields.length);
}

function Answer({
  field,
  value,
  imageUrl,
}: {
  field: FormField;
  value: unknown;
  imageUrl?: string;
}) {
  const { t } = usePluginTranslation("forms", en);
  const locale = useFormatLocale();
  if (field.control === "image" && imageUrl) {
    return (
      <a href={imageUrl} target="_blank" rel="noreferrer" className="block">
        <img
          src={imageUrl}
          alt={t("renderer.imageAlt", { label: field.label })}
          className="max-h-96 max-w-full rounded-lg border border-border object-contain"
        />
      </a>
    );
  }
  const text =
    field.control === "image" ? "" : answerText(field, value, t, locale);
  if (text.trim() === "") {
    return (
      <span className="text-sm text-muted-foreground">
        {t("review.noAnswer")}
      </span>
    );
  }
  if (field.control === "url" && /^https?:\/\//i.test(text)) {
    return (
      <a
        href={text}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-4"
      >
        {text}
      </a>
    );
  }
  return text;
}
