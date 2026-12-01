import { useId } from "react";
import { cn } from "cn";
import { useTranslation } from "react-i18next";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import type { MosaicCategories } from "@/api/domains/mosaic";
import { applyCategoryChange } from "./categoryPreferences";

type CategoryId = keyof MosaicCategories;

const categoryOrder: CategoryId[] = ["installation", "reliability", "features"];

export function MosaicCategoryFields({
  value,
  onChange,
  disabled = false,
  appearance = "plain",
}: {
  value: MosaicCategories;
  onChange: (next: MosaicCategories) => void;
  disabled?: boolean;
  appearance?: "plain" | "cards";
}) {
  const { t } = useTranslation("settings");
  const idPrefix = useId();
  return (
    <FieldSet>
      <FieldLegend variant="label" className="sr-only">
        {t("mosaic.categories.legend")}
      </FieldLegend>
      <FieldGroup className={appearance === "cards" ? "gap-2" : "gap-3"}>
        {categoryOrder.map((category) => {
          const id = `${idPrefix}-${category}`;
          const dependent = category !== "installation";
          const blocked = dependent && !value.installation;
          return (
            <Field
              key={category}
              orientation="horizontal"
              className={cn(
                "items-start gap-3",
                appearance === "cards" &&
                  "rounded-lg border border-border p-3 transition-colors motion-reduce:transition-none",
                appearance === "cards" &&
                  value[category] &&
                  "border-violet-200/80 bg-violet-50/50 dark:border-violet-900/70 dark:bg-violet-950/20",
              )}
              data-disabled={disabled || blocked ? "true" : undefined}
            >
              <Checkbox
                id={id}
                className={
                  appearance === "cards"
                    ? "size-5 data-checked:border-violet-700 data-checked:bg-violet-700 data-checked:text-white dark:data-checked:border-violet-500 dark:data-checked:bg-violet-600"
                    : undefined
                }
                checked={value[category]}
                disabled={disabled || blocked}
                onCheckedChange={(checked) =>
                  onChange(applyCategoryChange(value, category, checked))
                }
                aria-describedby={`${id}-description`}
              />
              <FieldContent>
                <FieldLabel
                  htmlFor={id}
                  className={cn(
                    "font-medium",
                    appearance === "cards" &&
                      !disabled &&
                      !blocked &&
                      "cursor-pointer",
                  )}
                >
                  {t(`mosaic.categories.${category}.title`)}
                </FieldLabel>
                <FieldDescription id={`${id}-description`}>
                  {t(`mosaic.categories.${category}.description`)}
                  {blocked ? (
                    <span className="mt-0.5 block">
                      {t("mosaic.categories.requiresInstallation")}
                    </span>
                  ) : null}
                </FieldDescription>
              </FieldContent>
            </Field>
          );
        })}
      </FieldGroup>
    </FieldSet>
  );
}
