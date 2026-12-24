import { useId, type ReactNode } from "react";
import { cn } from "cn";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { optionLabel } from "./shared";

/**
 * A titled group of settings. A `fieldset` is not used because the browser
 * lays its `legend` out apart from the rows, so no gap applies below it.
 */
export function SettingsSection({
  title,
  description,
  divided = true,
  className,
  children,
}: {
  title: string;
  description?: ReactNode;
  /** Whether a rule separates this section from the one above. */
  divided?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={id}
      className={cn(
        "grid gap-4",
        divided && "border-t border-border pt-5",
        className,
      )}
    >
      <div className="grid gap-1">
        <h3 id={id} className="text-base font-medium">
          {title}
        </h3>
        {description && (
          <div className="text-sm text-muted-foreground">{description}</div>
        )}
      </div>
      {children}
    </div>
  );
}

/** A labelled group of checkboxes, or other small controls, within a section. */
export function SettingsGroup({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="grid gap-2">
      <span id={id} className="text-sm font-medium">
        {title}
      </span>
      {description && (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
      {children}
    </div>
  );
}

export function SelectField<Value extends string | number>({
  id,
  label,
  value,
  options,
  disabled,
  description,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  disabled?: boolean;
  description?: string;
  /** Shown while the value is none of the options. */
  placeholder?: string;
  onChange: (value: Value) => void;
}) {
  const known = options.some((option) => option.value === value);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select
        value={value}
        disabled={disabled}
        items={options}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger id={id} aria-label={label}>
          <SelectValue>
            {known || placeholder === undefined
              ? optionLabel(options, value)
              : placeholder}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {description && <FieldDescription>{description}</FieldDescription>}
    </Field>
  );
}
