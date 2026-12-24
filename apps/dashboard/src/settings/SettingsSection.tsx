import { cn } from "cn";
import { useTranslation } from "react-i18next";
import type { SettingDefinition } from "../api/types";
import { dependencyState } from "./settingDependencies";
import { descriptionFor, groupsFor, titleFor } from "./settingDisplay";
import type { SettingsSectionId } from "./settingsNavigation";
import { SettingControl } from "./SettingControl";

export function SettingsSection({
  section,
  definitions,
  values,
  editable,
  onChange,
  before,
}: {
  section: SettingsSectionId;
  definitions: SettingDefinition[];
  values: Record<string, unknown>;
  editable: boolean;
  onChange: (key: string, value: unknown) => void;
  before?: React.ReactNode;
}) {
  const { t } = useTranslation(["settings", "common"]);
  return (
    <div className="grid gap-4">
      {before}
      {groupsFor(section, definitions).map((group) => (
        <section
          className="grid gap-4 rounded-xl border border-border p-4"
          key={group.titleKey}
        >
          <header className="grid gap-1">
            <h3 className="text-base font-semibold">{t(group.titleKey)}</h3>
            {group.descriptionKey && (
              <p className="text-sm text-muted-foreground">
                {t(group.descriptionKey)}
              </p>
            )}
          </header>
          {group.definitions.map((definition) => {
            const dependency = dependencyState(definition.key, values);
            const disabled = !editable || dependency.disabled;
            const description = descriptionFor(definition);
            return (
              <div
                className={cn(
                  "grid gap-3 has-[:disabled]:opacity-60 sm:grid-cols-2",
                  // A switch sits beside its label on a phone, not under it.
                  definition.type === "bool" &&
                    "max-sm:grid-cols-[minmax(0,1fr)_auto]",
                )}
                key={definition.key}
              >
                <div className="grid content-start gap-1">
                  <span className="text-sm font-medium">
                    {titleFor(definition)}
                  </span>
                  {description && (
                    <p className="text-sm text-muted-foreground">
                      {description}
                    </p>
                  )}
                  {definition.futureOnly && (
                    <span className="text-xs text-muted-foreground">
                      {t("section.futureOnly")}
                    </span>
                  )}
                  {dependency.disabled && (
                    <span className="text-xs text-muted-foreground">
                      {t(dependency.messageKey)}
                    </span>
                  )}
                </div>
                <div className="grid content-start gap-2">
                  <SettingControl
                    definition={definition}
                    value={values[definition.key] ?? definition.default}
                    disabled={disabled}
                    onChange={(value) => onChange(definition.key, value)}
                  />
                </div>
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
