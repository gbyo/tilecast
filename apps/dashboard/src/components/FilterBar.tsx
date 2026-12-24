import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal, X } from "lucide-react";
import { DashboardSearch } from "./DashboardListToolbar";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./ui/sheet";

export type FilterOption = { value: string; label: string };

type FilterBase = { key: string; label: string };

/**
 * Puts the control behind "More filters" while still chipping the value, so an
 * active filter is never invisible just because its control is put away. Not
 * offered for search, which is never chipped and so would vanish entirely.
 */
type Advanced = { advanced?: boolean };

export type FilterDefinition =
  | (FilterBase & { kind: "search"; placeholder: string })
  | (FilterBase &
      Advanced & {
        kind: "select";
        options: readonly FilterOption[];
        /** Text for the empty value, such as "All screens". */
        allLabel: string;
      })
  | (FilterBase & Advanced & { kind: "text"; placeholder: string });

export type FilterValues = Record<string, string>;

/**
 * Filter state held in the URL so a filtered view can be reloaded, bookmarked,
 * and shared. Parameters the caller does not own, such as the active tab, are
 * left untouched.
 */
export function useUrlFilters(definitions: readonly FilterDefinition[]) {
  const [searchParams, setSearchParams] = useSearchParams();
  const keys = definitions.map((definition) => definition.key).join(",");
  const values = useMemo(() => {
    const result: FilterValues = {};
    for (const key of keys ? keys.split(",") : []) {
      result[key] = searchParams.get(key) ?? "";
    }
    return result;
  }, [keys, searchParams]);

  const set = useCallback(
    (key: string, value: string) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const clear = useCallback(() => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const key of keys ? keys.split(",") : []) next.delete(key);
        return next;
      },
      { replace: true },
    );
  }, [keys, setSearchParams]);

  return { values, set, clear };
}

/**
 * Renders a filter row from declarative definitions, and reflects every active
 * filter as a removable chip so a narrowed result set never looks like an empty
 * one.
 */
export function FilterBar({
  definitions,
  values,
  onChange,
  onClear,
  children,
  label,
  className = "",
}: {
  definitions: readonly FilterDefinition[];
  values: FilterValues;
  onChange: (key: string, value: string) => void;
  onClear: () => void;
  /** Extra controls, such as sort or view actions. */
  children?: ReactNode;
  label?: string;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const searches = definitions.filter(
    (definition) => definition.kind === "search",
  );
  const secondary = definitions.filter(
    (definition) => definition.kind !== "search",
  );
  const inline = secondary.filter((definition) => !definition.advanced);
  const advanced = secondary.filter((definition) => definition.advanced);
  const activeAdvancedCount = advanced.filter((definition) =>
    Boolean(values[definition.key]),
  ).length;
  const activeSecondaryCount = definitions.filter(
    (definition) =>
      definition.kind !== "search" && Boolean(values[definition.key]),
  ).length;

  return (
    <div className={`grid gap-2 ${className}`.trim()}>
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={label ?? t("filters.title")}
      >
        {searches.map((definition) => (
          <FilterControl
            key={definition.key}
            definition={definition}
            value={values[definition.key] ?? ""}
            onChange={(value) => onChange(definition.key, value)}
          />
        ))}
        <div className="hidden sm:contents">
          {inline.map((definition) => (
            <FilterControl
              key={definition.key}
              definition={definition}
              value={values[definition.key] ?? ""}
              onChange={(value) => onChange(definition.key, value)}
            />
          ))}
          {advanced.length > 0 && (
            <Popover>
              <PopoverTrigger
                render={<Button type="button" variant="outline" />}
                aria-label={
                  activeAdvancedCount > 0
                    ? t("filters.moreActive", { active: activeAdvancedCount })
                    : t("filters.more")
                }
              >
                <SlidersHorizontal aria-hidden="true" />
                {t("filters.more")}
                {activeAdvancedCount > 0 && (
                  <Badge variant="secondary">{activeAdvancedCount}</Badge>
                )}
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="w-[min(20rem,calc(100vw-2rem))] gap-3 p-3"
                aria-label={t("filters.more")}
              >
                <LabelledControls
                  definitions={advanced}
                  values={values}
                  onChange={onChange}
                />
              </PopoverContent>
            </Popover>
          )}
        </div>
        {secondary.length > 0 && (
          <Sheet>
            <SheetTrigger
              render={
                <Button type="button" variant="outline" className="sm:hidden" />
              }
            >
              <SlidersHorizontal aria-hidden="true" />
              {t("filters.title")}
              {activeSecondaryCount > 0 && (
                <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">
                  {activeSecondaryCount}
                </span>
              )}
            </SheetTrigger>
            <SheetContent
              side="right"
              className="w-[min(22rem,90vw)] overflow-y-auto"
            >
              <SheetHeader>
                <SheetTitle>{t("filters.title")}</SheetTitle>
                <SheetDescription className="sr-only">
                  {label ?? t("filters.title")}
                </SheetDescription>
              </SheetHeader>
              <div className="grid gap-3 px-4 pb-4">
                <LabelledControls
                  definitions={secondary}
                  values={values}
                  onChange={onChange}
                />
                {activeSecondaryCount > 0 && (
                  <Button type="button" variant="outline" onClick={onClear}>
                    {t("actions.clearAll")}
                  </Button>
                )}
              </div>
            </SheetContent>
          </Sheet>
        )}
        {children}
      </div>
      <FilterChips
        definitions={definitions}
        values={values}
        onChange={onChange}
        onClear={onClear}
      />
    </div>
  );
}

/** Controls stacked under their labels, for the overlays a bar opens. */
function LabelledControls({
  definitions,
  values,
  onChange,
}: {
  definitions: readonly FilterDefinition[];
  values: FilterValues;
  onChange: (key: string, value: string) => void;
}) {
  return definitions.map((definition) => (
    <div key={definition.key} className="grid gap-1.5">
      <span className="text-sm font-medium" aria-hidden="true">
        {definition.label}
      </span>
      <FilterControl
        definition={definition}
        value={values[definition.key] ?? ""}
        onChange={(value) => onChange(definition.key, value)}
        className="w-full"
      />
    </div>
  ));
}

/** Milliseconds of stillness before a typed filter reaches the URL. */
export const filterTypingDelay = 300;

/**
 * Keeps a typed field responsive while the committed value — which drives the
 * URL and every query keyed on it — waits for a pause in typing. Leaving the
 * field commits immediately, so a value is never stranded locally.
 */
export function useTypedFilter(
  value: string,
  onChange: (value: string) => void,
) {
  const [local, setLocal] = useState(value);
  const committed = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Adopt values that changed elsewhere, such as a cleared chip, without
  // discarding what is currently being typed.
  useEffect(() => {
    if (value === committed.current) return;
    committed.current = value;
    setLocal(value);
  }, [value]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const commit = useCallback(
    (next: string) => {
      clearTimeout(timer.current);
      if (next === committed.current) return;
      committed.current = next;
      onChange(next);
    },
    [onChange],
  );

  return {
    value: local,
    onChange: (next: string) => {
      setLocal(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => commit(next), filterTypingDelay);
    },
    onBlur: () => commit(local),
  };
}

function FilterControl({
  definition,
  value,
  onChange,
  className,
}: {
  definition: FilterDefinition;
  value: string;
  onChange: (value: string) => void;
  /** Replaces the width a control takes in the bar. */
  className?: string;
}) {
  const typed = useTypedFilter(value, onChange);
  if (definition.kind === "search") {
    return (
      <div className="contents" onBlur={typed.onBlur}>
        <DashboardSearch
          value={typed.value}
          onValueChange={typed.onChange}
          label={definition.label}
          placeholder={definition.placeholder}
          // A smaller basis lets the search shrink before a filter wraps.
          className="sm:basis-48"
        />
      </div>
    );
  }
  if (definition.kind === "text") {
    return (
      <Input
        value={typed.value}
        aria-label={definition.label}
        placeholder={definition.placeholder}
        onChange={(event) => typed.onChange(event.target.value)}
        onBlur={typed.onBlur}
        className={className ?? "w-full sm:w-44"}
      />
    );
  }
  // Base UI selects need a non-empty value, so the empty "all" choice is
  // addressed by a sentinel that maps back to "" on the way out.
  const selectedValue = value || "__all__";
  const items = [
    { value: "__all__", label: definition.allLabel },
    ...definition.options,
  ];
  return (
    <Select
      items={items}
      value={selectedValue}
      onValueChange={(next) =>
        onChange(!next || next === "__all__" ? "" : next)
      }
    >
      <SelectTrigger
        className={className ?? "w-full sm:w-48"}
        aria-label={definition.label}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The active filters, as chips. Search is excluded: its value is already
 * visible in its own field, and it carries its own clear control.
 */
export function FilterChips({
  definitions,
  values,
  onChange,
  onClear,
  clearLabel,
}: {
  definitions: readonly FilterDefinition[];
  values: FilterValues;
  onChange: (key: string, value: string) => void;
  onClear: () => void;
  /** Overrides "Clear all" where the clear action covers only some filters. */
  clearLabel?: string;
}) {
  const { t } = useTranslation("common");
  const active = definitions
    .filter(
      (definition) => definition.kind !== "search" && values[definition.key],
    )
    .map((definition) => ({
      definition,
      value: values[definition.key] ?? "",
    }));
  if (active.length === 0) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label={t("filters.active")}
    >
      {active.map(({ definition, value }) => {
        const shown = describeValue(definition, value);
        return (
          <Button
            key={definition.key}
            type="button"
            variant="ghost"
            size="xs"
            className="h-auto min-h-6 max-w-full min-w-0 gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-normal text-foreground hover:bg-muted/60"
            // The visible text is repeated verbatim so the accessible name
            // still contains the label a sighted person is reading.
            aria-label={t("filters.remove", {
              label: definition.label,
              value: shown,
            })}
            title={t("filters.remove", {
              label: definition.label,
              value: shown,
            })}
            onClick={() => onChange(definition.key, "")}
          >
            <strong className="shrink-0 font-medium">
              {definition.label}:
            </strong>
            <span className="min-w-0 truncate">{shown}</span>
            <X size={13} aria-hidden="true" />
          </Button>
        );
      })}
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-6 rounded-full px-2 text-xs font-medium"
        onClick={onClear}
      >
        {clearLabel ?? t("actions.clearAll")}
      </Button>
    </div>
  );
}

/** Chips show the option label a person chose, not the identifier behind it. */
function describeValue(definition: FilterDefinition, value: string) {
  if (definition.kind !== "select") return value;
  return (
    definition.options.find((option) => option.value === value)?.label ?? value
  );
}
