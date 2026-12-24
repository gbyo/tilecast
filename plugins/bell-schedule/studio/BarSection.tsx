import { useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import {
  FormField,
  TargetFields,
  usePluginTranslation,
  useTargetSource,
} from "@tilecast/studio";
import {
  Card,
  CardAction,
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
import { Switch } from "@tilecast/studio/ui/switch";
import type { BarDraft, DayTypeDraft } from "./model";
import type { BarMode, BarWhen } from "./types";
import en from "./locales/en.json";

/** The schedule's screens, and the countdown bar they can show. */
export function BarSection({
  bar,
  dayTypes,
  problemAt,
  onChange,
}: {
  bar: BarDraft;
  dayTypes: readonly DayTypeDraft[];
  problemAt: (at: string) => string | undefined;
  onChange: (change: Partial<BarDraft>) => void;
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const number = (
    key: "minutes" | "warnMinutes" | "height",
    label: string,
    hint?: string,
  ) => (
    <FormField
      id={`bar-${key}`}
      label={label}
      hint={hint}
      type="number"
      inputMode="numeric"
      value={Number.isNaN(bar[key]) ? "" : bar[key]}
      onChange={(event) =>
        onChange({
          [key]: event.target.value === "" ? NaN : Number(event.target.value),
        })
      }
    />
  );
  const words = (
    key: "endsText" | "startsText" | "nextText",
    label: string,
  ) => (
    <FormField
      id={`bar-${key}`}
      label={label}
      maxLength={40}
      value={bar[key]}
      onChange={(event) => onChange({ [key]: event.target.value })}
    />
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("bar.title")}</h2>
        </CardTitle>
        <CardDescription>{t("bar.description")}</CardDescription>
        <CardAction>
          <Switch
            aria-label={t("bar.title")}
            checked={bar.enabled}
            onCheckedChange={(enabled) => onChange({ enabled })}
          />
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-5">
        <div className="grid gap-2">
          <BarTargets
            bar={bar}
            error={problemAt("barTargets")}
            onChange={onChange}
          />
          <p className="text-xs text-muted-foreground">
            {t("bar.screensHint")}
          </p>
        </div>
        {bar.enabled && (
          <>
            <BarExample bar={bar} dayTypes={dayTypes} />
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="bar-when">{t("bar.when")}</FieldLabel>
                <NativeSelect
                  id="bar-when"
                  className="w-full"
                  value={bar.when}
                  onChange={(event) =>
                    onChange({ when: event.target.value as BarWhen })
                  }
                >
                  <NativeSelectOption value="always">
                    {t("bar.whenAlways")}
                  </NativeSelectOption>
                  <NativeSelectOption value="ending">
                    {t("bar.whenEnding")}
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
              {bar.when === "ending" && number("minutes", t("bar.minutes"))}
              <Field>
                <FieldLabel htmlFor="bar-mode">{t("bar.mode")}</FieldLabel>
                <NativeSelect
                  id="bar-mode"
                  className="w-full"
                  value={bar.mode}
                  onChange={(event) =>
                    onChange({ mode: event.target.value as BarMode })
                  }
                >
                  <NativeSelectOption value="overlay">
                    {t("bar.modeOverlay")}
                  </NativeSelectOption>
                  <NativeSelectOption value="push">
                    {t("bar.modePush")}
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
              {number("height", t("bar.height"))}
              {number("warnMinutes", t("bar.warn"), t("bar.warnHint"))}
            </div>
            {problemAt("bar") && <FieldError>{problemAt("bar")}</FieldError>}
            <Field orientation="horizontal">
              <FieldLabel htmlFor="bar-next">{t("bar.next")}</FieldLabel>
              <Switch
                id="bar-next"
                checked={bar.next}
                onCheckedChange={(next) => onChange({ next })}
              />
            </Field>
            <fieldset className="grid gap-3">
              <legend className="mb-3 text-sm font-medium">
                {t("bar.wording")}
              </legend>
              <div className="grid gap-4 sm:grid-cols-3">
                {words("endsText", t("bar.ends"))}
                {words("startsText", t("bar.starts"))}
                {bar.next && words("nextText", t("bar.nextWord"))}
              </div>
            </fieldset>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** The bar as a Player draws it, with this schedule's own first periods. */
function BarExample({
  bar,
  dayTypes,
}: {
  bar: BarDraft;
  dayTypes: readonly DayTypeDraft[];
}) {
  const { t } = usePluginTranslation("bell_schedule", en);
  const [now, next] =
    dayTypes.find((dayType) => dayType.periods.length > 1)?.periods ?? [];
  if (!now) return null;
  return (
    <figure className="grid gap-2">
      <figcaption className="text-xs text-muted-foreground">
        {t("bar.preview")}
      </figcaption>
      {/* These are the Player's colors, the same in both Studio themes. */}
      <div className="relative flex h-12 items-center justify-between gap-4 overflow-hidden rounded-lg bg-[#0c1420] px-4 whitespace-nowrap text-white">
        <span className="absolute inset-y-0 left-0 w-2/5 border-t-2 border-[#8ab8ff] bg-[#8ab8ff]/15" />
        <span className="relative truncate">
          <span className="font-bold">{now.name}</span>{" "}
          <span className="text-white/75">{bar.endsText}</span>{" "}
          <span className="text-lg font-extrabold tabular-nums">18:40</span>
        </span>
        {bar.next && next && (
          <span className="relative hidden truncate text-sm sm:block">
            <span className="text-white/75">{bar.nextText}</span>{" "}
            <span className="font-bold">{next.name}</span>
          </span>
        )}
      </div>
    </figure>
  );
}

/** Tilecast's own target picker, which works on a form of its own. */
function BarTargets({
  bar,
  error,
  onChange,
}: {
  bar: BarDraft;
  error?: string;
  onChange: (change: Partial<BarDraft>) => void;
}) {
  const source = useTargetSource(bar.targetScope);
  const { control, watch, setValue } = useForm<{ targetIds: string[] }>({
    values: { targetIds: bar.targetIds },
  });
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    const subscription = watch((value, { name }) => {
      // Only the person's own choice, not a reset to the draft.
      if (name === "targetIds")
        latest.current({ targetIds: value.targetIds ?? [] });
    });
    return () => subscription.unsubscribe();
  }, [watch]);
  return (
    <div className="grid gap-4">
      <TargetFields
        idPrefix="bar"
        scope={bar.targetScope}
        source={source}
        error={error}
        control={control}
        onScopeChange={(targetScope) => {
          setValue("targetIds", []);
          onChange({ targetScope, targetIds: [] });
        }}
      />
    </div>
  );
}
