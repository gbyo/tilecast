/** Changes to a Manual Table, and the Server's rules for what it may hold. */
import type { ManualColumn, ManualSourceConfig } from "../../api/types";
import { newUuid } from "../../lib/uuid";

export type ManualRow = ManualSourceConfig["rows"][number];

export const MAX_ROWS = 200;
export const MAX_COLUMNS = 12;
const MAX_KEY_LENGTH = 80;

export function newRow(): ManualRow {
  return { id: newUuid(), values: {} };
}

export function newColumn(columns: ManualColumn[]): ManualColumn {
  let number = columns.length + 1;
  while (columns.some((column) => column.key === `field_${number}`))
    number += 1;
  // i18n-ignore: generated default label the author renames
  return { key: `field_${number}`, label: `Field ${number}`, type: "text" };
}

export function setCell(
  table: ManualSourceConfig,
  rowId: string,
  key: string,
  value: string,
): ManualSourceConfig {
  return {
    ...table,
    rows: table.rows.map((row) =>
      row.id === rowId
        ? { ...row, values: { ...row.values, [key]: value } }
        : row,
    ),
  };
}

/** Whether a column may take this key: the Server drops other characters. */
export function isUsableKey(
  columns: ManualColumn[],
  index: number,
  key: string,
) {
  return (
    key.length <= MAX_KEY_LENGTH &&
    /^[a-z][A-Za-z0-9_]*$/.test(key) &&
    !columns.some((column, other) => other !== index && column.key === key)
  );
}

/**
 * A key is the name a row's value is stored under, so every row's value moves
 * with it, and so does the choice of date column.
 */
export function renameKey(
  table: ManualSourceConfig,
  index: number,
  key: string,
): ManualSourceConfig {
  const previous = table.columns[index]?.key;
  if (previous === undefined || previous === key) return table;
  return {
    ...table,
    dateField: table.dateField === previous ? key : table.dateField,
    columns: table.columns.map((column, position) =>
      position === index ? { ...column, key } : column,
    ),
    rows: table.rows.map((row) => {
      if (!(previous in row.values)) return row;
      const { [previous]: value = "", ...values } = row.values;
      return { ...row, values: { ...values, [key]: value } };
    }),
  };
}

export function removeColumn(
  table: ManualSourceConfig,
  index: number,
): ManualSourceConfig {
  const removed = table.columns[index]?.key;
  if (removed === undefined) return table;
  return {
    ...table,
    dateField: table.dateField === removed ? undefined : table.dateField,
    columns: table.columns.filter((_, position) => position !== index),
    rows: table.rows.map((row) => {
      const values = { ...row.values };
      delete values[removed];
      return { ...row, values };
    }),
  };
}

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const numberPattern = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** 15 digits hide the rounding of a decimal fraction: 0.07 * 100 is 7. */
const exact = (value: number) => String(Number(value.toPrecision(15)));

/** A percent cell is stored as a ratio: `75` or `75%` as `0.75`. */
export function percentRatio(text: string) {
  const value = text.trim().replace(/\s*%$/, "");
  return numberPattern.test(value) ? exact(Number(value) / 100) : text;
}

/** A stored ratio in whole percent, as it is read and typed. */
export function wholePercent(ratio: string) {
  const value = ratio.trim();
  return numberPattern.test(value) ? exact(Number(value) * 100) : ratio;
}

/** Gives a column another type. A number keeps the value it shows. */
export function setColumnType(
  table: ManualSourceConfig,
  index: number,
  type: ManualColumn["type"],
): ManualSourceConfig {
  const column = table.columns[index];
  if (!column || column.type === type) return table;
  const convert =
    type === "percent"
      ? percentRatio
      : column.type === "percent"
        ? wholePercent
        : undefined;
  return {
    ...table,
    columns: table.columns.map((item, position) =>
      position === index ? { ...item, type } : item,
    ),
    rows: convert
      ? table.rows.map((row) => {
          const value = row.values[column.key];
          return value === undefined
            ? row
            : {
                ...row,
                values: { ...row.values, [column.key]: convert(value) },
              };
        })
      : table.rows,
  };
}

/** Whether the Server would refuse this value in a column of this type. */
export function isInvalidCell(value: string, type: ManualColumn["type"]) {
  const text = value.trim();
  if (!text) return false;
  switch (type) {
    case "number":
    case "percent":
    case "currency":
      return !numberPattern.test(text);
    case "integer":
      return !/^[+-]?\d{1,18}$/.test(text);
    case "boolean":
      return text !== "true" && text !== "false";
    case "date":
      return !isDate(text);
    case "datetime":
      return (
        !isDate(text.slice(0, 10)) ||
        !/^T\d{2}:\d{2}(:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2}))?$/.test(
          text.slice(10),
        ) ||
        Number.isNaN(Date.parse(text))
      );
    case "url":
      try {
        const url = new URL(text);
        return url.protocol !== "https:" || Boolean(url.username);
      } catch {
        return true;
      }
    default:
      return false;
  }
}

export function countInvalidCells(table: ManualSourceConfig) {
  return table.rows.reduce(
    (total, row) =>
      total +
      table.columns.filter((column) =>
        isInvalidCell(row.values[column.key] ?? "", column.type),
      ).length,
    0,
  );
}

/**
 * The cells of a copied spreadsheet range. Spreadsheets also copy it as an
 * HTML table, which keeps line breaks inside a cell apart from rows. Nothing
 * for a single value, which pastes as ordinary text.
 */
export function readCopiedCells(html: string, text: string): string[][] {
  const table = html
    ? new DOMParser().parseFromString(html, "text/html").querySelector("table")
    : null;
  const rows = table
    ? [...table.rows].map((row) =>
        [...row.cells].map((cell) => {
          for (const lineBreak of cell.querySelectorAll("br"))
            lineBreak.replaceWith(" ");
          return cell.textContent ?? "";
        }),
      )
    : text
        .replace(/(\r\n|\r|\n)$/, "")
        .split(/\r\n|\r|\n/)
        .map((line) => line.split("\t"));
  return rows.length > 1 || (rows[0]?.length ?? 0) > 1 ? rows : [];
}

/** `8/14/2026` as `2026-08-14`, in the order this locale writes dates. */
function localDate(value: string, locale: string) {
  const parts = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})$/.exec(value);
  if (!parts) return value;
  const order = new Intl.DateTimeFormat(locale)
    .formatToParts(new Date())
    .map((part) => part.type)
    .filter((type) => type === "year" || type === "month" || type === "day");
  const read = (type: "year" | "month" | "day") =>
    parts[order.indexOf(type) + 1] ?? "";
  const year = read("year");
  const date = `${year.length === 2 ? `20${year}` : year}-${read("month").padStart(2, "0")}-${read("day").padStart(2, "0")}`;
  return isDate(date) ? date : value;
}

function copiedValue(text: string, column: ManualColumn, locale: string) {
  const value = text.replace(/\s+/g, " ").trim();
  switch (column.type) {
    case "number":
    case "integer":
    case "currency":
      return value.replace(/[\p{Sc}%\s]/gu, "");
    case "percent":
      return percentRatio(value);
    case "boolean":
      return value.toLowerCase();
    case "date":
      return isDate(value) ? value : localDate(value, locale);
    default:
      return value;
  }
}

/**
 * Fills the table from one cell on, adding the rows and text columns the
 * copied range needs. `cut` is whether some of it was past the limits.
 */
export function pasteCells(
  table: ManualSourceConfig,
  rowIndex: number,
  columnIndex: number,
  cells: string[][],
  locale: string,
): { table: ManualSourceConfig; cut: boolean } {
  const width = columnIndex + Math.max(...cells.map((row) => row.length));
  const height = rowIndex + cells.length;
  const columns = [...table.columns];
  while (columns.length < Math.min(width, MAX_COLUMNS))
    columns.push(newColumn(columns));
  const rows = [...table.rows];
  while (rows.length < Math.min(height, MAX_ROWS)) rows.push(newRow());
  return {
    cut: width > MAX_COLUMNS || height > MAX_ROWS,
    table: {
      ...table,
      columns,
      rows: rows.map((row, index) => {
        const copied = cells[index - rowIndex];
        if (!copied) return row;
        const values = { ...row.values };
        copied.forEach((text, offset) => {
          const column = columns[columnIndex + offset];
          if (column) values[column.key] = copiedValue(text, column, locale);
        });
        return { ...row, values };
      }),
    },
  };
}
