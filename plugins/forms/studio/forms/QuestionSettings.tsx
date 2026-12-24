import { useId } from "react";
import { usePluginTranslation } from "@tilecast/studio";
import { Checkbox } from "@tilecast/studio/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tilecast/studio/ui/select";
import { Textarea } from "@tilecast/studio/ui/textarea";
import en from "../locales/en.json";
import { controlMeta } from "./formSchema";
import { toField, type Question } from "./questionModel";

type SettingsProps = {
  question: Question;
  /** Screens and saved views already use this key. */
  keyLocked: boolean;
  onChange: (next: Question) => void;
};

/** The settings most questions never need. */
export function QuestionSettings({
  question,
  keyLocked,
  onChange,
}: SettingsProps) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const meta = controlMeta(question.control);
  const update = (patch: Partial<Question>) =>
    onChange({ ...question, ...patch });

  return (
    <FieldGroup className="gap-4">
      <Field>
        <FieldLabel htmlFor={`${id}-help`}>{t("fieldEditor.help")}</FieldLabel>
        <Textarea
          id={`${id}-help`}
          rows={2}
          value={question.description ?? ""}
          onChange={(event) => update({ description: event.target.value })}
        />
      </Field>
      {question.control !== "image" && (
        <DefaultAnswer id={id} question={question} onChange={onChange} />
      )}
      {meta.numericBounds && (
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberSetting
            id={`${id}-minimum`}
            label={t("fieldEditor.minimum")}
            value={question.minimum}
            onChange={(minimum) => update({ minimum })}
          />
          <NumberSetting
            id={`${id}-maximum`}
            label={t("fieldEditor.maximum")}
            value={question.maximum}
            onChange={(maximum) => update({ maximum })}
          />
        </div>
      )}
      {meta.lengthBounds && (
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberSetting
            id={`${id}-min-length`}
            label={t("fieldEditor.minLength")}
            min={0}
            value={question.minLength}
            onChange={(minLength) => update({ minLength })}
          />
          <NumberSetting
            id={`${id}-max-length`}
            label={t("fieldEditor.maxLength")}
            min={0}
            value={question.maxLength}
            onChange={(maxLength) => update({ maxLength })}
          />
        </div>
      )}
      <Field>
        <FieldLabel htmlFor={`${id}-key`}>{t("fieldEditor.key")}</FieldLabel>
        <Input
          id={`${id}-key`}
          className="font-mono"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={question.key}
          disabled={keyLocked}
          onChange={(event) => update({ key: event.target.value })}
        />
        <FieldDescription>
          {t(keyLocked ? "fieldEditor.keyLocked" : "fieldEditor.keyHint")}
        </FieldDescription>
      </Field>
      {meta.hasOptions && (
        <FieldSet className="gap-3">
          <FieldLegend variant="label">
            {t("fieldEditor.storedValues")}
          </FieldLegend>
          <FieldDescription>
            {t("fieldEditor.storedValuesHint")}
          </FieldDescription>
          {question.options?.map((option, index) => (
            <Input
              key={option.uid}
              aria-label={t("fieldEditor.optionValue", { n: index + 1 })}
              placeholder={
                option.label || t("defaults.optionLabel", { n: index + 1 })
              }
              value={option.value}
              onChange={(event) =>
                update({
                  options: question.options?.map((other) =>
                    other.uid === option.uid
                      ? { ...other, value: event.target.value }
                      : other,
                  ),
                })
              }
            />
          ))}
        </FieldSet>
      )}
    </FieldGroup>
  );
}

function DefaultAnswer({
  id,
  question,
  onChange,
}: {
  id: string;
  question: Question;
  onChange: (next: Question) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const setDefault = (value: string) =>
    onChange({ ...question, default: value || undefined });

  if (question.control === "boolean") {
    return (
      <Field orientation="horizontal">
        <Checkbox
          id={`${id}-default`}
          checked={question.default === "true"}
          onCheckedChange={(checked) => setDefault(checked ? "true" : "")}
        />
        <FieldLabel htmlFor={`${id}-default`} className="font-normal">
          {t("fieldEditor.startsChecked")}
        </FieldLabel>
      </Field>
    );
  }
  if (question.control === "select") {
    const items = [
      { value: "", label: t("fieldEditor.noDefault") },
      ...(toField(question, t).options ?? []),
    ];
    return (
      <Field>
        <FieldLabel htmlFor={`${id}-default`}>
          {t("fieldEditor.defaultValue")}
        </FieldLabel>
        <Select
          items={items}
          value={question.default ?? ""}
          onValueChange={(value) => setDefault(value ?? "")}
        >
          <SelectTrigger id={`${id}-default`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    );
  }
  return (
    <Field>
      <FieldLabel htmlFor={`${id}-default`}>
        {t("fieldEditor.defaultValue")}
      </FieldLabel>
      <Input
        id={`${id}-default`}
        type={question.control === "date" ? "date" : "text"}
        value={question.default ?? ""}
        onChange={(event) => setDefault(event.target.value)}
      />
    </Field>
  );
}

function NumberSetting({
  id,
  label,
  value,
  min,
  onChange,
}: {
  id: string;
  label: string;
  value: number | undefined;
  min?: number;
  onChange: (value: number | undefined) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="number"
        min={min}
        value={value ?? ""}
        onChange={(event) =>
          onChange(
            event.target.value === "" ? undefined : Number(event.target.value),
          )
        }
      />
    </Field>
  );
}
