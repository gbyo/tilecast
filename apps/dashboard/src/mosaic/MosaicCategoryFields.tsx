import { useId } from "react";
import { cn } from "cn";
import { useTranslation } from "react-i18next";
import { InfoIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
  showReliabilityNotice = true,
}: {
  value: MosaicCategories;
  onChange: (next: MosaicCategories) => void;
  disabled?: boolean;
  appearance?: "plain" | "grouped";
  showReliabilityNotice?: boolean;
}) {
  const { t } = useTranslation("settings");
  const idPrefix = useId();
  return (
    <FieldSet
      className={appearance === "grouped" ? "min-w-0 gap-2" : undefined}
    >
      <FieldLegend
        variant="label"
        className={appearance === "plain" ? "sr-only" : undefined}
      >
        {t("mosaic.categories.legend")}
      </FieldLegend>
      <FieldGroup
        className={
          appearance === "grouped"
            ? "gap-0 divide-y divide-border rounded-lg border border-border"
            : "gap-3"
        }
      >
        {categoryOrder.map((category) => {
          const id = `${idPrefix}-${category}`;
          const dependent = category !== "installation";
          const blocked = dependent && !value.installation;
          const showNotice =
            showReliabilityNotice &&
            category === "reliability" &&
            !value.reliability;
          return (
            <div key={category}>
              {showNotice ? (
                <Alert
                  id={`${id}-notice`}
                  role="status"
                  className={cn(
                    "bg-muted/30",
                    appearance === "grouped" ? "mx-3 mt-3 w-auto" : "mb-2",
                  )}
                >
                  <InfoIcon aria-hidden="true" />
                  <AlertTitle>
                    {t("mosaic.categories.reliabilityDisabledTitle")}
                  </AlertTitle>
                  <AlertDescription>
                    {t("mosaic.categories.reliabilityDisabledBody")}
                  </AlertDescription>
                </Alert>
              ) : null}
              <Field
                orientation="horizontal"
                className={cn(
                  "items-start gap-3",
                  appearance === "grouped" && "px-3 py-3",
                )}
                data-disabled={disabled || blocked ? "true" : undefined}
              >
                <Checkbox
                  id={id}
                  checked={value[category]}
                  disabled={disabled || blocked}
                  onCheckedChange={(checked) =>
                    onChange(applyCategoryChange(value, category, checked))
                  }
                  aria-describedby={
                    showNotice
                      ? `${id}-description ${id}-notice`
                      : `${id}-description`
                  }
                />
                <FieldContent className="min-w-0">
                  <FieldLabel
                    htmlFor={id}
                    className={cn(
                      "font-medium",
                      appearance === "grouped" &&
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
            </div>
          );
        })}
      </FieldGroup>
    </FieldSet>
  );
}
