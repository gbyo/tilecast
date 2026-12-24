import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { DateInput, usePluginTranslation } from "@tilecast/studio";
import { Button } from "@tilecast/studio/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tilecast/studio/ui/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@tilecast/studio/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@tilecast/studio/ui/native-select";
import { Switch } from "@tilecast/studio/ui/switch";
import type { ScheduleDraft } from "./model";
import { WeekdayField } from "./WeekdayField";
import en from "./locales/en.json";

/** Day types that take turns, such as A and B days. */
export function RotationSection({
  draft,
  problemAt,
  onChange,
}: {
  draft: ScheduleDraft;
  problemAt: (at: string) => string | undefined;
  onChange: (change: Partial<ScheduleDraft>) => void;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const { rotation, dayTypes } = draft;
  const set = (next: string[]) => onChange({ rotation: next });
  const move = (index: number, by: number) => {
    const next = [...rotation];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item!);
    set(next);
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("rotation.title")}</h2>
        </CardTitle>
        <CardDescription>{t("rotation.description")}</CardDescription>
        <CardAction>
          <Switch
            aria-label={t("rotation.title")}
            checked={draft.rotates}
            onCheckedChange={(rotates) =>
              onChange({
                rotates,
                rotation:
                  rotates && rotation.length === 0
                    ? dayTypes.slice(0, 2).map((dayType) => dayType.key)
                    : rotation,
              })
            }
          />
        </CardAction>
      </CardHeader>
      {draft.rotates && (
        <CardContent className="grid gap-5">
          <Field>
            <FieldTitle>{t("rotation.order")}</FieldTitle>
            <ol className="grid gap-2">
              {rotation.map((key, index) => {
                const position = t("rotation.position", { number: index + 1 });
                return (
                  // A day type may take two turns, so its place names the row.
                  <li
                    key={`${index}-${key}`}
                    className="flex items-center gap-2"
                  >
                    <span className="w-6 text-sm text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <NativeSelect
                      className="min-w-0 flex-1 sm:max-w-xs"
                      aria-label={position}
                      value={key}
                      onChange={(event) =>
                        set(
                          rotation.map((item, at) =>
                            at === index ? event.target.value : item,
                          ),
                        )
                      }
                    >
                      {dayTypes.map((dayType) => (
                        <NativeSelectOption
                          key={dayType.key}
                          value={dayType.key}
                        >
                          {dayType.name || t("dayTypes.unnamed")}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={index === 0}
                      aria-label={t("rotation.up", { number: index + 1 })}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={index === rotation.length - 1}
                      aria-label={t("rotation.down", { number: index + 1 })}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t("rotation.remove", { number: index + 1 })}
                      onClick={() =>
                        set(rotation.filter((_, at) => at !== index))
                      }
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
            </ol>
            {problemAt("rotation") && (
              <FieldError>{problemAt("rotation")}</FieldError>
            )}
            <div>
              <Button
                type="button"
                variant="outline"
                disabled={rotation.length >= 10 || dayTypes.length === 0}
                onClick={() => set([...rotation, dayTypes[0]!.key])}
              >
                <Plus data-icon="inline-start" aria-hidden="true" />
                {t("rotation.add")}
              </Button>
            </div>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="rotation-start">
                {t("rotation.start")}
              </FieldLabel>
              <DateInput
                id="rotation-start"
                value={draft.rotationStart}
                aria-invalid={Boolean(problemAt("rotationStart"))}
                onChange={(rotationStart) => onChange({ rotationStart })}
              />
              {problemAt("rotationStart") ? (
                <FieldError>{problemAt("rotationStart")}</FieldError>
              ) : (
                <FieldDescription>{t("rotation.startHint")}</FieldDescription>
              )}
            </Field>
            <WeekdayField
              label={t("rotation.weekdays")}
              value={draft.rotationDays}
              error={problemAt("rotationDays")}
              onChange={(rotationDays) => onChange({ rotationDays })}
            />
          </div>
        </CardContent>
      )}
    </Card>
  );
}
