import { useState, type ComponentProps } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "./ui/input-group";

/** Native color selection and exact hex editing share one accessible field.
 * An RGB picker does not edit opacity, so preserve any existing alpha byte. */
export function ColorInput({
  value,
  onChange,
  pickerLabel,
  clearLabel,
  allowAlpha = false,
  validOnly = false,
  fallback = "#000000",
  ...props
}: Omit<
  ComponentProps<typeof InputGroupInput>,
  "value" | "onChange" | "type"
> & {
  value: string;
  onChange: (value: string) => void;
  pickerLabel?: string;
  clearLabel?: string;
  allowAlpha?: boolean;
  validOnly?: boolean;
  fallback?: string;
}) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState({ base: value, text: value });
  const text = validOnly && draft.base === value ? draft.text : value;
  const valid = allowAlpha
    ? /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i
    : /^#[0-9a-f]{6}$/i;
  const rgb = valid.test(value) ? value.slice(0, 7) : fallback;
  const change = (next: string) => {
    if (validOnly) setDraft({ base: value, text: next });
    else onChange(next);
  };
  const commitText = () => {
    if (!validOnly) return;
    setDraft({ base: value, text: value });
    if (valid.test(text) && text !== value) onChange(text);
  };
  const changePicker = (next: string) => {
    setDraft({ base: value, text: value });
    if (next !== value) onChange(next);
  };
  return (
    <InputGroup>
      <InputGroupAddon className="py-0" onClick={() => undefined}>
        <input
          type="color"
          aria-label={pickerLabel ?? t("controls.color.picker")}
          disabled={props.disabled}
          value={rgb}
          className="size-7 cursor-pointer rounded-sm border-0 bg-transparent p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring any-pointer-coarse:size-11 disabled:cursor-not-allowed"
          onChange={(event) =>
            changePicker(
              event.target.value +
                (allowAlpha && valid.test(value) ? value.slice(7) : ""),
            )
          }
        />
      </InputGroupAddon>
      <InputGroupInput
        {...props}
        className="font-mono"
        value={text}
        maxLength={allowAlpha ? 9 : 7}
        spellCheck={false}
        aria-invalid={props["aria-invalid"] || (validOnly && !valid.test(text))}
        onChange={(event) => change(event.target.value)}
        onBlur={(event) => {
          commitText();
          props.onBlur?.(event);
        }}
        onKeyDown={(event) => {
          props.onKeyDown?.(event);
          if (validOnly && event.key === "Enter" && !event.defaultPrevented) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      {clearLabel && value && !props.disabled && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label={clearLabel}
            onClick={() => change("")}
          >
            <X aria-hidden="true" />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
