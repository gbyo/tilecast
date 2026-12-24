import { useEffect, useRef } from "react";
import { Circle, Plus, Square, X } from "lucide-react";
import { usePluginTranslation } from "@tilecast/studio";
import { Button } from "@tilecast/studio/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@tilecast/studio/ui/input-group";
import en from "../locales/en.json";
import { newOption, withOptionLabel, type Question } from "./questionModel";

/** The choices of a question, edited in the place submitters see them. */
export function OptionsEditor({
  question,
  viewValues,
  onChange,
}: {
  question: Question;
  viewValues?: Set<string>;
  onChange: (next: Question) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const options = question.options ?? [];
  const list = useRef<HTMLDivElement>(null);
  // The option to focus once the change that added or removed one renders.
  const focusNext = useRef<string | null>(null);
  const focusOption = (uid: string) =>
    list.current
      ?.querySelector<HTMLInputElement>(`[data-option="${uid}"]`)
      ?.focus();
  useEffect(() => {
    if (focusNext.current) focusOption(focusNext.current);
    focusNext.current = null;
  }, [question.options]);

  const addAfter = (index: number) => {
    const option = newOption();
    focusNext.current = option.uid;
    const next = [...options];
    next.splice(index + 1, 0, option);
    onChange({ ...question, options: next });
  };
  const remove = (index: number) => {
    const removed = options[index];
    focusNext.current = options[index === 0 ? 1 : index - 1]?.uid ?? null;
    onChange({
      ...question,
      options: options.filter((option) => option !== removed),
      default:
        question.default === removed?.value ? undefined : question.default,
    });
  };
  const Mark = question.control === "select" ? Circle : Square;

  return (
    <div
      ref={list}
      role="group"
      aria-label={t("fieldEditor.options")}
      className="grid gap-2"
    >
      {options.map((option, index) => (
        <InputGroup key={option.uid}>
          <InputGroupAddon>
            <Mark aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            data-option={option.uid}
            aria-label={t("fieldEditor.optionLabel", { n: index + 1 })}
            placeholder={t("defaults.optionLabel", { n: index + 1 })}
            value={option.label}
            onChange={(event) =>
              onChange(
                withOptionLabel(
                  question,
                  option.uid,
                  event.target.value,
                  viewValues,
                ),
              )
            }
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                const next = options[index + 1];
                if (next && next.label === "") focusOption(next.uid);
                else addAfter(index);
              } else if (
                event.key === "Backspace" &&
                option.label === "" &&
                options.length > 1
              ) {
                event.preventDefault();
                remove(index);
              }
            }}
          />
          {options.length > 1 && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                aria-label={t("fieldEditor.removeOption", {
                  name:
                    option.label || t("defaults.optionLabel", { n: index + 1 }),
                })}
                onClick={() => remove(index)}
              >
                <X aria-hidden="true" />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="justify-self-start text-muted-foreground"
        onClick={() => addAfter(options.length - 1)}
      >
        <Plus data-icon="inline-start" aria-hidden="true" />
        {t("fieldEditor.addOption")}
      </Button>
    </div>
  );
}
