import { Search, X } from "lucide-react";
import { cn } from "cn";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "./input-group";

export function SearchField({
  value,
  onValueChange,
  label,
  placeholder,
  clearLabel,
  autoFocus = false,
  inputRef,
  className,
}: {
  value: string;
  onValueChange: (value: string) => void;
  label: string;
  placeholder: string;
  /** Localized clear-button name; falls back to Clear <label> when omitted. */
  clearLabel?: string;
  autoFocus?: boolean;
  /**
   * The input element. A dialog that opens on this field names it in the
   * dialog's `initialFocus` instead of using `autoFocus`, which stops Base UI
   * from returning focus to what opened the dialog.
   */
  inputRef?: React.Ref<HTMLInputElement>;
  className?: string;
}) {
  // The basis sizes the field along a toolbar row. In a column parent it would
  // become height, so max-h keeps the field one line tall in either direction.
  return (
    <InputGroup
      className={cn("w-full max-w-105 max-h-8 flex-1 basis-70", className)}
    >
      <InputGroupAddon>
        <Search aria-hidden="true" />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        className="[&::-webkit-search-cancel-button]:hidden"
        autoFocus={autoFocus}
        ref={inputRef}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
      />
      {value && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label={clearLabel ?? `Clear ${label.toLowerCase()}`}
            onClick={() => onValueChange("")}
          >
            <X aria-hidden="true" />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
