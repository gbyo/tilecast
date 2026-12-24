/** Which hours apply to a day, and whether the place is open now. */
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetResolution,
  type WidgetResources,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  addDays,
  boundText,
  fieldRef,
  optionalBoolean,
  weekdayOf,
  parseFontId,
} from "@tilecast/widget-kit";

export const CLOCK_FORMATS = ["locale", "12", "24"] as const;
export type ClockFormat = (typeof CLOCK_FORMATS)[number];

export interface OpeningHoursConfig {
  readonly dataSourceId: string;
  readonly dayField: string;
  readonly dateField: string;
  readonly opensField: string;
  readonly closesField: string;
  readonly noteField: string;
  readonly heading: string;
  readonly showStatus: boolean;
  /** How far past the week special days are announced; 0 hides them. */
  readonly specialDaysAhead: number;
  readonly format: ClockFormat;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
  readonly accent: string | null;
}

/** Minutes after local midnight. `end` passes 1440 when it closes after it. */
export interface Period {
  readonly start: number;
  readonly end: number;
}

export interface HoursRule {
  /** A calendar day this rule replaces, or null for a weekly rule. */
  readonly date: string | null;
  readonly weekdays: ReadonlySet<number>;
  readonly period: Period | null;
  /** Hours that are not times, such as "By appointment". */
  readonly text: string;
  readonly note: string;
}

export interface OpeningHoursData {
  readonly rules: readonly HoursRule[];
}

export interface DayHours {
  readonly key: string;
  readonly periods: readonly Period[];
  readonly text: string;
  readonly note: string;
  /** The day has its own dated rule. */
  readonly special: boolean;
}

const DAY = 1440;
const NAMES = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];
const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKEND = [0, 6];

export function parseOpeningHoursConfig(
  value: unknown,
): ConfigResult<OpeningHoursConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const dataSourceId = fieldRef(raw["dataSourceId"], 200);
  const dayField = fieldRef(raw["dayField"]);
  const dateField = fieldRef(raw["dateField"]);
  const opensField = fieldRef(raw["opensField"]);
  const closesField = fieldRef(raw["closesField"]);
  const noteField = fieldRef(raw["noteField"]);
  if (
    dataSourceId === null ||
    dayField === null ||
    dateField === null ||
    opensField === null ||
    closesField === null ||
    noteField === null
  ) {
    return { ok: false, problem: "the source and its fields must be names" };
  }
  const showStatus = optionalBoolean(raw["showStatus"], true);
  if (showStatus === null) {
    return { ok: false, problem: "showStatus must be a boolean" };
  }
  const specialDaysAhead = raw["specialDaysAhead"] ?? 30;
  if (
    typeof specialDaysAhead !== "number" ||
    !Number.isInteger(specialDaysAhead) ||
    specialDaysAhead < 0 ||
    specialDaysAhead > 90
  ) {
    return {
      ok: false,
      problem: "specialDaysAhead must be an integer from 0 to 90",
    };
  }
  const format = raw["format"] ?? "locale";
  if (!CLOCK_FORMATS.includes(format as never)) {
    return { ok: false, problem: "format must be locale, 12, or 24" };
  }
  return {
    ok: true,
    config: {
      dataSourceId,
      dayField,
      dateField,
      opensField,
      closesField,
      noteField,
      heading: boundText(raw["heading"] ?? "", 120),
      showStatus,
      specialDaysAhead,
      format: format as ClockFormat,
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

/** One English day name or a three-letter abbreviation of it. */
function dayIndex(name: string): number {
  return name.length < 3
    ? -1
    : NAMES.findIndex((day) => day.startsWith(name.slice(0, 3)));
}

/**
 * The weekdays a cell names. The Opening Hours source writes fixed words; a
 * spreadsheet may say "Mon-Fri" or "Tue, Thu". An empty set names no day.
 */
export function parseDays(text: string): ReadonlySet<number> {
  const clean = text
    .trim()
    .toLowerCase()
    .replace(/\s+(?:to|through)\s+|\s*[–—-]\s*/gu, "-");
  if (/^(?:daily|every ?day)$/u.test(clean)) {
    return new Set([...WEEKEND, ...WEEKDAYS]);
  }
  const days = new Set<number>();
  for (const part of clean.split(/[\s,;/&]+|\band\b/u)) {
    if (part === "") continue;
    if (/^weekdays?$/u.test(part)) WEEKDAYS.forEach((day) => days.add(day));
    else if (/^weekends?$/u.test(part)) WEEKEND.forEach((day) => days.add(day));
    else {
      const [from, to] = part.split("-").map(dayIndex);
      if (from === undefined || from < 0 || (to !== undefined && to < 0)) {
        return new Set();
      }
      for (let day = from; ; day = (day + 1) % 7) {
        days.add(day);
        if (day === (to ?? from)) break;
      }
    }
  }
  return days;
}

/** "9", "09:00", "17.30", "5 pm" or "5:30 PM" as minutes, or null. */
export function parseClockTime(text: string): number | null {
  const match =
    /^(\d{1,2})(?:[:.h](\d{2})(?::\d{2})?)?h?\s*([ap])?\.?(?:m\.?)?$/iu.exec(
      text.trim(),
    );
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  if (match[3]) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (match[3].toLowerCase() === "p" ? 12 : 0);
  }
  const total = hours * 60 + minutes;
  return minutes < 60 && total <= DAY ? total : null;
}

function cellText(value: WidgetValue | undefined, maximum: number): string {
  const raw = value?.text ?? value?.integer ?? value?.number;
  return boundText(
    raw === null || raw === undefined ? "" : `${raw}`,
    maximum,
  ).trim();
}

/**
 * The weekly choices of the Opening Hours Data Source, exactly as it stores
 * them. Its Date applies only to "date", but a row keeps an earlier one. A
 * spreadsheet row such as "Friday, 2026-12-25" still means that one day.
 */
const SOURCE_DAYS: ReadonlySet<string> = new Set([
  "weekdays",
  "weekend",
  "daily",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);

export function resolveOpeningHoursData(
  config: OpeningHoursConfig,
  resources: WidgetResources,
): WidgetResolution<OpeningHoursData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const rules: HoursRule[] = [];
  for (const { values } of dataset.records ?? []) {
    const cell = (key: string, maximum: number) =>
      cellText(values[key], maximum);
    const day = cell(config.dayField, 60);
    const weekdays = parseDays(day);
    const date = SOURCE_DAYS.has(day)
      ? null
      : (values[config.dateField]?.date ?? null);
    if (date === null && weekdays.size === 0) continue;
    const opens = cell(config.opensField, 40);
    const closes = cell(config.closesField, 40);
    const start = parseClockTime(opens);
    const end = parseClockTime(closes);
    rules.push({
      date,
      weekdays,
      period:
        start !== null && end !== null && start < DAY
          ? { start, end: end > start ? end : end + DAY }
          : null,
      // Half a time range is worse than none: show what the author wrote.
      text:
        start !== null && end !== null
          ? ""
          : [opens, closes].filter(Boolean).join(" – "),
      note: cell(config.noteField, 120),
    });
  }
  return rules.length > 0 ? ready({ rules }) : empty("no_records");
}

/**
 * The hours of one day. A dated rule replaces the weekly ones; a rule for one
 * weekday replaces one for several, so "Weekdays" plus "Friday" works.
 */
export function hoursOn(rules: readonly HoursRule[], key: string): DayHours {
  let matches = rules.filter(({ date }) => date === key);
  const special = matches.length > 0;
  if (!special) {
    const weekday = weekdayOf(key);
    const weekly = rules.filter(
      ({ date, weekdays }) => date === null && weekdays.has(weekday),
    );
    const narrowest = Math.min(...weekly.map(({ weekdays }) => weekdays.size));
    matches = weekly.filter(({ weekdays }) => weekdays.size === narrowest);
  }
  return {
    key,
    periods: matches
      .flatMap(({ period }) => (period ? [period] : []))
      .sort((a, b) => a.start - b.start),
    text: matches.find(({ text }) => text !== "")?.text ?? "",
    note: matches.find(({ note }) => note !== "")?.note ?? "",
    special,
  };
}

/** A moment on the timetable: a day and minutes after its midnight. */
export interface Moment {
  readonly key: string;
  readonly minutes: number;
}

export type OpenState =
  | {
      readonly open: true;
      readonly until: Moment | null;
      readonly left: number;
    }
  | { readonly open: false; readonly opens: Moment | null };

/** A week without a closing time is open around the clock. */
const LOOK_AHEAD = 8;

export function openStateAt(
  rules: readonly HoursRule[],
  today: string,
  minutes: number,
): OpenState {
  // Every period from yesterday on, in minutes after today's midnight.
  const periods: Period[] = [];
  for (let day = -1; day <= LOOK_AHEAD; day += 1) {
    for (const { start, end } of hoursOn(rules, addDays(today, day)).periods) {
      periods.push({ start: start + day * DAY, end: end + day * DAY });
    }
  }
  const moment = (total: number): Moment => {
    const day = Math.floor(total / DAY);
    return { key: addDays(today, day), minutes: total - day * DAY };
  };
  let end = -1;
  for (const period of periods) {
    if (period.start <= minutes && minutes < period.end) {
      end = Math.max(end, period.end);
    }
  }
  if (end >= 0) {
    // Hours that continue without a gap, such as over midnight, are one visit.
    for (const period of periods) {
      if (period.start <= end) end = Math.max(end, period.end);
    }
    return {
      open: true,
      until: end >= (LOOK_AHEAD - 1) * DAY ? null : moment(end),
      left: end - minutes,
    };
  }
  const next = periods.find(({ start }) => start > minutes);
  return { open: false, opens: next ? moment(next.start) : null };
}

/** The dated days after `today`'s week, soonest first. */
export function specialDaysAfter(
  rules: readonly HoursRule[],
  today: string,
  daysAhead: number,
): readonly DayHours[] {
  const first = addDays(today, 7);
  const last = addDays(today, daysAhead);
  const keys = new Set(
    rules.flatMap(({ date }) =>
      date !== null && date >= first && date <= last ? [date] : [],
    ),
  );
  return [...keys].sort().map((key) => hoursOn(rules, key));
}
