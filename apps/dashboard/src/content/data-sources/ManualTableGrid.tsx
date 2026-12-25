/**
 * The rows of a Manual Table as a spreadsheet. Enter and the arrow keys move
 * between rows, and a range copied from a spreadsheet fills the cells from the
 * focused one on. A column's settings open from its heading.
 */
import {
  Calendar,
  CalendarClock,
  ChevronDown,
  Coins,
  Hash,
  Link,
  Percent,
  Plus,
  ToggleLeft,
  Trash2,
  Type,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type { ManualColumn, ManualSourceConfig } from "../../api/types";
import { Button } from "../../components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { toast } from "../../components/ui/toast";
import { useFormatLocale } from "../../i18n";
import { SelectField } from "./SettingsSection";
import { optionLabel } from "./shared";
import {
  MAX_COLUMNS,
  MAX_ROWS,
  countInvalidCells,
  isInvalidCell,
  isUsableKey,
  newColumn,
  newRow,
  pasteCells,
  percentRatio,
  readCopiedCells,
  removeColumn,
  renameKey,
  setCell,
  setColumnType,
  wholePercent,
  type ManualRow,
} from "./manualTable";

const columnTypes = [
  { value: "text", icon: Type },
  { value: "number", icon: Hash },
  { value: "integer", icon: Hash },
  { value: "percent", icon: Percent },
  { value: "currency", icon: Coins },
  { value: "boolean", icon: ToggleLeft },
  { value: "date", icon: Calendar },
  { value: "datetime", icon: CalendarClock },
  { value: "url", icon: Link },
] as const;

const booleanOptions = [
  { value: "", labelKey: "dataSources.options.empty" },
  { value: "true", labelKey: "dataSources.options.trueValue" },
  { value: "false", labelKey: "dataSources.options.falseValue" },
] as const;

const numericTypes = new Set<ManualColumn["type"]>([
  "number",
  "integer",
  "percent",
  "currency",
]);

// A cell is the field, so its control has no box of its own. It fills the
// column and never widens it.
const cellControl =
  "h-9 w-0 min-w-full rounded-none border-0 bg-transparent px-2 shadow-none focus-visible:ring-2 focus-visible:ring-inset aria-invalid:text-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/60 aria-invalid:ring-inset disabled:bg-transparent dark:bg-transparent dark:disabled:bg-transparent";

type Change = (
  update: (current: ManualSourceConfig) => ManualSourceConfig,
) => void;

export function ManualTableGrid({
  table,
  onChange,
  readOnly,
  currencyOptional,
}: {
  table: ManualSourceConfig;
  onChange: Change;
  readOnly: boolean;
  /** Whether a column was saved without a currency, before one was needed. */
  currencyOptional: (column: ManualColumn) => boolean;
}) {
  const { t } = useTranslation("content");
  const locale = useFormatLocale();
  const root = useRef<HTMLDivElement>(null);
  const [openColumn, setOpenColumn] = useState<number>();
  // The cell to focus once a row added for it is on screen.
  const pendingFocus = useRef<{ row: number; column: number }>(undefined);
  const latest = useRef(table);
  useEffect(() => {
    latest.current = table;
  }, [table]);

  const focusCell = useCallback((row: number, column: number) => {
    const cell = root.current?.querySelector<HTMLElement>(
      `[data-row="${row}"][data-column="${column}"]`,
    );
    cell?.focus();
    return Boolean(cell);
  }, []);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target && focusCell(target.row, target.column))
      pendingFocus.current = undefined;
  }, [focusCell, table.rows.length]);

  const addRow = useCallback(
    (column: number) => {
      const { rows } = latest.current;
      if (rows.length >= MAX_ROWS) return;
      pendingFocus.current = { row: rows.length, column };
      onChange((current) => ({
        ...current,
        rows: [...current.rows, newRow()],
      }));
    },
    [onChange],
  );
  const onCellChange = useCallback(
    (rowId: string, key: string, value: string) =>
      onChange((current) => setCell(current, rowId, key, value)),
    [onChange],
  );
  const onRemoveRow = useCallback(
    (rowId: string) =>
      onChange((current) => ({
        ...current,
        rows: current.rows.filter((row) => row.id !== rowId),
      })),
    [onChange],
  );
  const onCellKeyDown = useCallback(
    (event: KeyboardEvent, row: number, column: number) => {
      if (event.nativeEvent.isComposing || event.altKey || event.metaKey)
        return;
      const step =
        event.key === "Enter"
          ? event.shiftKey
            ? -1
            : 1
          : event.key === "ArrowDown"
            ? 1
            : event.key === "ArrowUp"
              ? -1
              : 0;
      // The arrows change the day in a date picker.
      const picker = (event.target as HTMLInputElement).type === "date";
      if (!step || (picker && event.key !== "Enter")) return;
      event.preventDefault();
      if (!focusCell(row + step, column) && event.key === "Enter" && step > 0)
        addRow(column);
    },
    [addRow, focusCell],
  );
  const onCellPaste = useCallback(
    (event: ClipboardEvent, row: number, column: number) => {
      const cells = readCopiedCells(
        event.clipboardData.getData("text/html"),
        event.clipboardData.getData("text/plain"),
      );
      if (cells.length === 0) return;
      event.preventDefault();
      const pasted = pasteCells(latest.current, row, column, cells, locale);
      onChange(() => pasted.table);
      if (pasted.cut)
        toast.add({
          title: t("dataSources.manual.pasteCut"),
          type: "warning",
        });
    },
    [locale, onChange, t],
  );

  const invalid = countInvalidCells(table);
  return (
    <div className="grid min-w-0 gap-3" ref={root}>
      <div className="min-w-0 overflow-hidden rounded-lg border">
        <Table
          aria-label={t("dataSources.manual.tableMode")}
          className="w-max min-w-full"
        >
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="w-10 px-2 text-center">
                <span className="sr-only">
                  {t("dataSources.manual.rowNumber")}
                </span>
              </TableHead>
              {table.columns.map((column, index) => (
                <TableHead
                  // The key is editable, so it cannot name the heading.
                  key={index}
                  className="min-w-35 border-s p-0"
                >
                  <ColumnHeading
                    column={column}
                    index={index}
                    columns={table.columns}
                    readOnly={readOnly}
                    currencyOptional={currencyOptional(column)}
                    open={openColumn === index}
                    onOpenChange={(open) =>
                      setOpenColumn(open ? index : undefined)
                    }
                    onChange={onChange}
                  />
                </TableHead>
              ))}
              {!readOnly && (
                <TableHead className="w-10 border-s p-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="w-full rounded-none"
                    aria-label={t("dataSources.manual.addColumn")}
                    disabled={table.columns.length >= MAX_COLUMNS}
                    onClick={() => {
                      setOpenColumn(table.columns.length);
                      onChange((current) => ({
                        ...current,
                        columns: [
                          ...current.columns,
                          newColumn(current.columns),
                        ],
                      }));
                    }}
                  >
                    <Plus size={15} aria-hidden="true" />
                  </Button>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {table.rows.map((row, index) => (
              <GridRow
                key={row.id}
                row={row}
                index={index}
                columns={table.columns}
                readOnly={readOnly}
                onCellChange={onCellChange}
                onCellKeyDown={onCellKeyDown}
                onCellPaste={onCellPaste}
                onRemove={onRemoveRow}
              />
            ))}
          </TableBody>
        </Table>
        {!readOnly && table.rows.length < MAX_ROWS && (
          <Button
            type="button"
            variant="ghost"
            className="w-full justify-start rounded-none border-0 border-t border-border font-normal text-muted-foreground"
            onClick={() => addRow(0)}
          >
            <Plus size={15} aria-hidden="true" />
            {t("dataSources.manual.addRow")}
          </Button>
        )}
      </div>
      {invalid > 0 && (
        <p role="status" className="text-sm text-destructive">
          {t("dataSources.manual.invalidCells", { count: invalid })}
        </p>
      )}
      {!readOnly && (
        <p className="text-sm text-muted-foreground">
          {t("dataSources.manual.pasteHint")}
        </p>
      )}
    </div>
  );
}

const GridRow = memo(function GridRow({
  row,
  index,
  columns,
  readOnly,
  onCellChange,
  onCellKeyDown,
  onCellPaste,
  onRemove,
}: {
  row: ManualRow;
  index: number;
  columns: ManualColumn[];
  readOnly: boolean;
  onCellChange: (rowId: string, key: string, value: string) => void;
  onCellKeyDown: (event: KeyboardEvent, row: number, column: number) => void;
  onCellPaste: (event: ClipboardEvent, row: number, column: number) => void;
  onRemove: (rowId: string) => void;
}) {
  const { t } = useTranslation("content");
  return (
    <TableRow className="hover:bg-transparent">
      <TableHead
        scope="row"
        className="h-9 px-2 text-center text-xs font-normal text-muted-foreground tabular-nums"
      >
        {index + 1}
      </TableHead>
      {columns.map((column, position) => {
        const value = row.values[column.key] ?? "";
        const invalid = isInvalidCell(value, column.type);
        const label = t("dataSources.manual.cellLabel", {
          label: column.label,
          row: index + 1,
        });
        const id = `manual-cell-${index}-${column.key}`;
        return (
          <TableCell key={position} className="border-s p-0">
            {column.type === "boolean" ? (
              <BooleanCell
                id={id}
                label={label}
                value={value}
                invalid={invalid}
                disabled={readOnly}
                onChange={(next) => onCellChange(row.id, column.key, next)}
              />
            ) : (
              <TextCell
                id={id}
                data-row={index}
                data-column={position}
                aria-label={label}
                aria-invalid={invalid || undefined}
                className={cellControl}
                // A date picker shows nothing for a value it cannot read.
                type={column.type === "date" && !invalid ? "date" : "text"}
                inputMode={
                  numericTypes.has(column.type) ? "decimal" : undefined
                }
                value={value}
                percent={column.type === "percent"}
                readOnly={readOnly}
                onValueChange={(next) => onCellChange(row.id, column.key, next)}
                onKeyDown={(event) => onCellKeyDown(event, index, position)}
                onPaste={
                  readOnly
                    ? undefined
                    : (event) => onCellPaste(event, index, position)
                }
              />
            )}
          </TableCell>
        );
      })}
      {!readOnly && (
        <TableCell className="w-10 border-s p-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="w-full rounded-none text-muted-foreground"
            aria-label={t("dataSources.manual.removeRow", { index: index + 1 })}
            onClick={() => onRemove(row.id)}
          >
            <Trash2 size={15} aria-hidden="true" />
          </Button>
        </TableCell>
      )}
    </TableRow>
  );
});

/**
 * One text cell. A percent cell reads and takes whole percent (`75%`) for the
 * ratio it stores, and keeps the text as typed until it loses focus.
 */
function TextCell({
  value,
  percent,
  onValueChange,
  onPaste,
  ...input
}: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "onPaste"> & {
  value: string;
  percent: boolean;
  onValueChange: (value: string) => void;
  onPaste?: (event: ClipboardEvent) => void;
}) {
  const [typed, setTyped] = useState<string>();
  if (!percent)
    return (
      <Input
        {...input}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onPaste={onPaste}
      />
    );
  const whole = wholePercent(value);
  return (
    <Input
      {...input}
      value={typed ?? (whole === value ? value : `${whole}%`)}
      onFocus={() => setTyped(whole)}
      onBlur={() => setTyped(undefined)}
      onChange={(event) => {
        setTyped(event.target.value);
        onValueChange(percentRatio(event.target.value));
      }}
      onPaste={(event) => {
        onPaste?.(event);
        // A pasted range replaces the cell instead of its text.
        if (event.defaultPrevented) setTyped(undefined);
      }}
    />
  );
}

function BooleanCell({
  id,
  label,
  value,
  invalid,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("content");
  const options = booleanOptions.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  return (
    <Select
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        aria-invalid={invalid || undefined}
        className={cellControl}
      >
        <SelectValue>{optionLabel(options, value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ColumnHeading({
  column,
  index,
  columns,
  readOnly,
  currencyOptional,
  open,
  onOpenChange,
  onChange,
}: {
  column: ManualColumn;
  index: number;
  columns: ManualColumn[];
  readOnly: boolean;
  currencyOptional: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: Change;
}) {
  const { t } = useTranslation("content");
  const TypeIcon =
    columnTypes.find((type) => type.value === column.type)?.icon ?? Type;
  const label =
    column.label ||
    t("dataSources.manual.columnFallback", { index: index + 1 });
  const heading = (
    <>
      <TypeIcon
        size={14}
        aria-hidden="true"
        className="shrink-0 text-muted-foreground"
      />
      <span className="max-w-60 truncate">{label}</span>
    </>
  );
  if (readOnly)
    return <span className="flex items-center gap-2 px-2">{heading}</span>;
  const update = (patch: Partial<ManualColumn>) =>
    onChange((current) => ({
      ...current,
      columns: current.columns.map((item, position) =>
        position === index ? { ...item, ...patch } : item,
      ),
    }));
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            className="h-10 w-full justify-start rounded-none px-2"
            aria-label={t("dataSources.manual.columnSettings", { label })}
          />
        }
      >
        {heading}
        <ChevronDown
          size={14}
          aria-hidden="true"
          className="ms-auto shrink-0 text-muted-foreground"
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="gap-4 p-4">
        <Field>
          <FieldLabel htmlFor={`manual-column-label-${index}`}>
            {t("dataSources.manual.columnLabel")}
          </FieldLabel>
          <Input
            id={`manual-column-label-${index}`}
            value={column.label}
            maxLength={80}
            onFocus={(event) => event.target.select()}
            onChange={(event) => update({ label: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing)
                onOpenChange(false);
            }}
          />
        </Field>
        <SelectField
          id={`manual-column-type-${index}`}
          label={t("dataSources.manual.columnType")}
          value={column.type}
          options={columnTypes.map(({ value }) => ({
            value,
            label: t(`dataSources.columnTypes.${value}`),
          }))}
          onChange={(type) =>
            onChange((current) => setColumnType(current, index, type))
          }
        />
        {column.type === "currency" && (
          <Field>
            <FieldLabel htmlFor={`manual-column-currency-${index}`}>
              {t("dataSources.manual.currency")}
            </FieldLabel>
            <Input
              id={`manual-column-currency-${index}`}
              value={column.currency ?? ""}
              required={!currencyOptional}
              maxLength={3}
              onChange={(event) =>
                update({ currency: event.target.value.toUpperCase() })
              }
            />
            <FieldDescription>
              {t("dataSources.manual.currencyHint")}
            </FieldDescription>
          </Field>
        )}
        <KeyField
          id={`manual-column-key-${index}`}
          value={column.key}
          isUsable={(key) => isUsableKey(columns, index, key)}
          onChange={(key) =>
            onChange((current) => renameKey(current, index, key))
          }
        />
        {columns.length > 1 && (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="justify-self-start"
            onClick={() => {
              onOpenChange(false);
              onChange((current) => removeColumn(current, index));
            }}
          >
            <Trash2 size={15} aria-hidden="true" />
            {t("dataSources.manual.removeColumn")}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A key that is empty or already taken is held here and never stored: two
 * columns with one key would merge their values.
 */
function KeyField({
  id,
  value,
  isUsable,
  onChange,
}: {
  id: string;
  value: string;
  isUsable: (key: string) => boolean;
  onChange: (key: string) => void;
}) {
  const { t } = useTranslation("content");
  const [rejected, setRejected] = useState<string>();
  const invalid = rejected !== undefined;
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{t("dataSources.manual.columnKey")}</FieldLabel>
      <Input
        id={id}
        value={rejected ?? value}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          const next = event.target.value;
          if (isUsable(next)) {
            setRejected(undefined);
            onChange(next);
          } else setRejected(next);
        }}
      />
      {invalid ? (
        <FieldError id={`${id}-hint`}>
          {t("dataSources.manual.keyInvalid")}
        </FieldError>
      ) : (
        <FieldDescription id={`${id}-hint`}>
          {t("dataSources.manual.keyHint")}
        </FieldDescription>
      )}
    </Field>
  );
}
