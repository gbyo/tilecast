/** Which people a day celebrates, and which come next. */
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetResolution,
  type WidgetResources,
} from "@tilecast/widget-sdk";
import {
  addDays,
  boundText,
  dayKeyToUtc,
  fieldRef,
  localDayKey,
  optionalBoolean,
  utcToDayKey,
  parseFontId,
} from "@tilecast/widget-kit";

export interface CelebrationsConfig {
  readonly dataSourceId: string;
  readonly nameField: string;
  readonly dateField: string;
  readonly typeField: string;
  readonly noteField: string;
  readonly photoField: string;
  readonly heading: string;
  /** Days ahead that count as coming up; 0 shows today only. */
  readonly daysAhead: number;
  readonly showYears: boolean;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
  readonly accent: string | null;
}

export type CelebrationKind = "birthday" | "anniversary" | "welcome" | "other";

export interface CelebrationRecord {
  readonly id: string;
  readonly name: string;
  readonly kind: CelebrationKind;
  /** The source's own type text; the label of an unknown kind. */
  readonly type: string;
  readonly note: string;
  /** The photo's address, or "" for the occasion's icon. */
  readonly photo: string;
  /** The recorded calendar day, or an instant for the screen to place. */
  readonly date: string | number;
}

export interface CelebrationsData {
  readonly records: readonly CelebrationRecord[];
}

export interface Celebration extends CelebrationRecord {
  /** The day it is celebrated in this window. */
  readonly day: string;
  readonly today: boolean;
  /** Completed years, or null when they are not known or not shown. */
  readonly years: number | null;
}

/** A new person stays on the screen for their first week. */
const WELCOME_DAYS = 7;

export function parseCelebrationsConfig(
  value: unknown,
): ConfigResult<CelebrationsConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const dataSourceId = fieldRef(raw["dataSourceId"], 200);
  const nameField = fieldRef(raw["nameField"]);
  const dateField = fieldRef(raw["dateField"]);
  const typeField = fieldRef(raw["typeField"]);
  const noteField = fieldRef(raw["noteField"]);
  const photoField = fieldRef(raw["photoField"] ?? "");
  if (
    dataSourceId === null ||
    nameField === null ||
    dateField === null ||
    typeField === null ||
    noteField === null ||
    photoField === null
  ) {
    return { ok: false, problem: "the source and its fields must be names" };
  }
  const daysAhead = raw["daysAhead"] ?? 14;
  if (
    typeof daysAhead !== "number" ||
    !Number.isInteger(daysAhead) ||
    daysAhead < 0 ||
    daysAhead > 60
  ) {
    return { ok: false, problem: "daysAhead must be an integer from 0 to 60" };
  }
  const showYears = optionalBoolean(raw["showYears"], true);
  if (showYears === null) {
    return { ok: false, problem: "showYears must be a boolean" };
  }
  return {
    ok: true,
    config: {
      dataSourceId,
      nameField,
      dateField,
      typeField,
      noteField,
      photoField,
      heading: boundText(raw["heading"] ?? "", 120),
      daysAhead,
      showYears,
      emptyText: boundText(raw["emptyText"] ?? "", 200),
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

/**
 * The kind a type names. The Celebrations Data Source writes fixed values; a
 * spreadsheet may say "Work anniversary" or "New hire", so words match too.
 * No type at all means a birthday, the common one-column list.
 */
export function celebrationKind(type: string): CelebrationKind {
  const text = type.trim().toLowerCase();
  if (text === "" || text.includes("birth")) return "birthday";
  if (text.includes("anniv")) return "anniversary";
  if (/\b(welcome|new|hire|hired|joined|joins)\b/u.test(text)) return "welcome";
  return "other";
}

export function resolveCelebrationsData(
  config: CelebrationsConfig,
  resources: WidgetResources,
): WidgetResolution<CelebrationsData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const records: CelebrationRecord[] = [];
  for (const { id, values } of dataset.records ?? []) {
    const name = boundText(values[config.nameField]?.text ?? "", 120).trim();
    const when = values[config.dateField];
    const date =
      typeof when?.date === "string"
        ? when.date
        : typeof when?.datetime === "string"
          ? Date.parse(when.datetime)
          : null;
    if (name === "" || date === null) continue;
    if (Number.isNaN(typeof date === "string" ? dayKeyToUtc(date) : date)) {
      continue;
    }
    const type = boundText(values[config.typeField]?.text ?? "", 60);
    const photo = values[config.photoField];
    records.push({
      id,
      name,
      kind: celebrationKind(type),
      type,
      note: boundText(values[config.noteField]?.text ?? "", 120),
      photo: photo?.assetId
        ? (resources.mediaForAsset(photo.assetId) ?? "")
        : "",
      date,
    });
  }
  return records.length > 0 ? ready({ records }) : empty("no_records");
}

/** A date's day in `year`. February 29 is kept on the 28th in other years. */
export function dayInYear(date: string, year: number): string {
  const key = `${String(year).padStart(4, "0")}${date.slice(4)}`;
  return utcToDayKey(dayKeyToUtc(key)) === key ? key : `${key.slice(0, 8)}28`;
}

/** Today's celebrations first, then the coming ones by date. */
export function celebrationsAt(
  records: readonly CelebrationRecord[],
  options: {
    nowMs: number;
    timeZone: string;
    daysAhead: number;
    showYears: boolean;
  },
): readonly Celebration[] {
  const today = localDayKey(options.nowMs, options.timeZone);
  const end = addDays(today, options.daysAhead);
  const out: Celebration[] = [];
  for (const record of records) {
    const date =
      typeof record.date === "string"
        ? record.date
        : localDayKey(record.date, options.timeZone);
    if (record.kind === "welcome") {
      const last = addDays(date, WELCOME_DAYS - 1);
      if (last < today || date > end) continue;
      out.push({ ...record, day: date, today: date <= today, years: null });
      continue;
    }
    const year = Number(today.slice(0, 4));
    let day = dayInYear(date, year);
    if (day < today) day = dayInYear(date, year + 1);
    const years = Number(day.slice(0, 4)) - Number(date.slice(0, 4));
    // An anniversary needs a completed year. The start date is not one.
    if (day > end || (record.kind === "anniversary" && years < 1)) continue;
    out.push({
      ...record,
      day,
      today: day === today,
      // A birthday never shows an age.
      years: record.kind === "anniversary" && options.showYears ? years : null,
    });
  }
  return out.sort(
    (a, b) =>
      Number(b.today) - Number(a.today) ||
      (a.today ? 0 : a.day.localeCompare(b.day)) ||
      a.name.localeCompare(b.name),
  );
}
