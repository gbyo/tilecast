import { useId, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ColorInput } from "../ColorInput";
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "../studio/StudioAccordion";
import { Field, FieldDescription, FieldLabel } from "../ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "../ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";

export function translatedOptions<const T extends string>(
  options: readonly { value: string; labelKey: T }[],
  t: (key: T) => string,
): { value: string; label: string }[] {
  return options.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
}

export function NumberField({
  label,
  value,
  onChange,
  min = 0,
  max = 7680,
  step = 1,
  unit,
  short,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** Shown inside the control in place of the label above it. */
  short?: string;
}) {
  const id = `layout-number-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${useId()}`;
  return (
    <Field>
      {short === undefined && <FieldLabel htmlFor={id}>{label}</FieldLabel>}
      <InputGroup title={short === undefined ? undefined : label}>
        {short !== undefined && (
          <InputGroupAddon align="inline-start">
            <span aria-hidden="true">{short}</span>
          </InputGroupAddon>
        )}
        <InputGroupInput
          id={id}
          aria-label={short === undefined ? undefined : label}
          type="number"
          min={min}
          max={max}
          step={step}
          value={Number(value.toFixed(2))}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        {unit ? (
          <InputGroupAddon align="inline-end">
            <span aria-hidden="true">{unit}</span>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
    </Field>
  );
}

/**
 * Inspector controls under a heading that folds. A folded section shows
 * `summary`, so its current setting is visible without opening it.
 */
export function InspectorSection({
  value,
  icon: Icon,
  title,
  summary,
  children,
}: {
  value: string;
  icon: LucideIcon;
  title: string;
  summary?: string;
  children: ReactNode;
}) {
  return (
    <AccordionItem value={value}>
      <AccordionTrigger className="cursor-pointer items-center gap-2 rounded-lg border-0 py-3 hover:no-underline focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-ring [&>svg]:ms-0">
        <Icon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="shrink-0">{title}</span>{" "}
        <span className="min-w-0 flex-1 truncate text-end font-normal text-muted-foreground group-aria-expanded/accordion-trigger:invisible">
          {summary}
        </span>
      </AccordionTrigger>
      <AccordionContent className="grid gap-3 pt-0 pb-4">
        {children}
      </AccordionContent>
    </AccordionItem>
  );
}

export function InspectorSelect({
  id,
  label,
  value,
  options,
  onChange,
  description,
  labelHidden = false,
}: {
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string; disabled?: boolean }[];
  onChange: (next: string) => void;
  description?: string;
  /** For a section with one setting, whose title already names it. */
  labelHidden?: boolean;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id} className={labelHidden ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
      <Select
        value={value}
        onValueChange={(next) => onChange(next ?? value)}
        items={options}
      >
        <SelectTrigger id={id} aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </Field>
  );
}

export function ColorField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <ColorInput
        id={id}
        allowAlpha
        validOnly
        value={value}
        onChange={onChange}
      />
    </Field>
  );
}
