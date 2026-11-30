import { useId } from "react";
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

type CategoryId = keyof MosaicCategories;

const categoryOrder: CategoryId[] = ["installation", "reliability", "features"];

/**
 * Installation statistics is the parent category. Turning it off turns the
 * dependents off; turning it back on leaves them off until they are chosen
 * again, so a declined category is never re-enabled silently. The Server
 * enforces the same rule.
 */
export function applyCategoryChange(
  current: MosaicCategories,
  category: CategoryId,
  checked: boolean,
): MosaicCategories {
  if (category === "installation") {
    return checked
      ? { ...current, installation: true }
      : { installation: false, reliability: false, features: false };
  }
  if (!current.installation) return current;
  return { ...current, [category]: checked };
}

export function MosaicCategoryFields({
  value,
  onChange,
  disabled = false,
}: {
  value: MosaicCategories;
  onChange: (next: MosaicCategories) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation("settings");
  const idPrefix = useId();
  return (
    <FieldSet>
      <FieldLegend variant="label" className="sr-only">
        {t("mosaic.categories.legend")}
      </FieldLegend>
      <FieldGroup className="gap-3">
        {categoryOrder.map((category) => {
          const id = `${idPrefix}-${category}`;
          const dependent = category !== "installation";
          const blocked = dependent && !value.installation;
          return (
            <Field
              key={category}
              orientation="horizontal"
              className="items-start gap-3"
              data-disabled={disabled || blocked ? "true" : undefined}
            >
              <Checkbox
                id={id}
                checked={value[category]}
                disabled={disabled || blocked}
                onCheckedChange={(checked) =>
                  onChange(applyCategoryChange(value, category, checked))
                }
                aria-describedby={`${id}-description`}
              />
              <FieldContent>
                <FieldLabel htmlFor={id} className="font-medium">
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
