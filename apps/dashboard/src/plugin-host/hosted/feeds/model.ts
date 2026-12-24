/**
 * Pure rules of the Studio feed pages: which fields take an override, how
 * an override draft becomes a request value, and what a cell shows. No
 * React here.
 */
import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import type { PluginFeedField, PluginFeedRecord } from "./api";

/** The Studio route of a plugin's feed pages. */
export function feedsRoute(manifest: PluginManifestV3) {
  return `${manifest.studio!.route}/feeds`;
}

export type OverridePolicy = PluginFeedField["override"];

/** Whether an operator may override a field. */
export function overridable(field: PluginFeedField): boolean {
  return field.override !== "upstream" && !field.image;
}

/** Whether the record has an override of the field now. */
export function hasOverride(record: PluginFeedRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record.overrides, key);
}

/** A stored value as the text an input edits. */
export function draftText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return JSON.stringify(value);
}

/** An override draft as a request value, or the reason it is not one. */
export type OverrideDraft =
  | { ok: true; value: unknown }
  | { ok: false; problem: "integer" | "number" | "boolean" };

const integerText = /^[+-]?\d+$/;
const numberText = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * The request value of an override draft: typed for number, integer, and
 * boolean fields. An empty draft is null, which removes the override. A
 * draft that is not a whole integer, a finite number, or an explicit
 * boolean choice is refused, never coerced.
 */
export function overrideValue(
  field: PluginFeedField,
  text: string,
): OverrideDraft {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  switch (field.control) {
    case "integer": {
      const value = Number(trimmed);
      return integerText.test(trimmed) && Number.isSafeInteger(value)
        ? { ok: true, value }
        : { ok: false, problem: "integer" };
    }
    case "number": {
      const value = Number(trimmed);
      return numberText.test(trimmed) && Number.isFinite(value)
        ? { ok: true, value }
        : { ok: false, problem: "number" };
    }
    case "boolean":
      if (trimmed === "true") return { ok: true, value: true };
      if (trimmed === "false") return { ok: true, value: false };
      return { ok: false, problem: "boolean" };
    default:
      return { ok: true, value: text };
  }
}

/** How many records one page of the records page shows. */
export const feedRecordsPageSize = 100;

/** The effective value as a short table cell. */
export function cellText(
  record: PluginFeedRecord,
  field: PluginFeedField,
): string {
  const value = record.effective[field.key] ?? "";
  if (field.image) return value === "" ? "" : "✓";
  return value.length > 60 ? `${value.slice(0, 59)}…` : value;
}

/** The fields that add something to the records table. */
export function tableColumns(
  records: PluginFeedRecord[],
  fields: PluginFeedField[],
): PluginFeedField[] {
  return fields.filter((field) =>
    records.some((record) => {
      const value = cellText(record, field);
      return (
        hasOverride(record, field.key) || (value !== "" && value !== record.id)
      );
    }),
  );
}

const feedStates = [
  "pending",
  "healthy",
  "empty",
  "stale",
  "expired",
  "failed",
] as const;

/** The state Studio names. A state from a newer Server reads as healthy. */
export function feedState(state: string): (typeof feedStates)[number] {
  return feedStates.find((known) => known === state) ?? "healthy";
}
