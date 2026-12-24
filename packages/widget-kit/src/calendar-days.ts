/**
 * Calendar-day arithmetic for Widgets that lay out days.
 *
 * A local day is a `YYYY-MM-DD` key, the value localDayKey() returns. Moving
 * between days on keys instead of on instants keeps every step correct over
 * daylight-saving changes, where a local day is 23 or 25 hours long.
 */
import { timeParts } from "./format.ts";

const DAY_MS = 86_400_000;

/** Milliseconds `timeZone` is ahead of UTC at `epochMs`. */
function zoneOffset(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(epochMs);
  const part = (type: string) =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  const local = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    // Some engines write midnight as "24" in the h23 cycle.
    part("hour") % 24,
    part("minute"),
    part("second"),
  );
  return local - Math.floor(epochMs / 1000) * 1000;
}

/** Local midnight in `timeZone` of the UTC calendar day holding `utcMidnight`. */
export function zonedMidnight(utcMidnight: number, timeZone: string): number {
  const guess = utcMidnight - zoneOffset(utcMidnight, timeZone);
  return utcMidnight - zoneOffset(guess, timeZone);
}

/** UTC midnight of a day key: the instant to format the day with in UTC. */
export function dayKeyToUtc(key: string): number {
  return Date.parse(`${key}T00:00:00Z`);
}

/** The key of the UTC calendar day holding `utcMs`. */
export function utcToDayKey(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10);
}

export function addDays(key: string, days: number): string {
  return utcToDayKey(dayKeyToUtc(key) + days * DAY_MS);
}

/** 0 (Sunday) to 6 (Saturday). */
export function weekdayOf(key: string): number {
  return new Date(dayKeyToUtc(key)).getUTCDay();
}

/** The day that starts the week holding `key`. */
export function startOfWeek(key: string, firstDay: number): string {
  return addDays(key, -((weekdayOf(key) - firstDay + 7) % 7));
}

/** Local wall-clock minutes since midnight, 0 to 1439. */
export function minutesOfDay(epochMs: number, timeZone: string): number {
  const { hours, minutes } = timeParts(epochMs, {
    locale: "en-US",
    timeZone,
    hourCycle: "h23",
  }).clock;
  return hours * 60 + minutes;
}

// CLDR first-day data. Intl.Locale's own week information is missing from
// the WebKit and WebView versions Players run on.
const SUNDAY_FIRST = new Set(
  (
    "AG AS BD BR BS BT BW BZ CA CO DM DO ET GT GU HK HN ID IL IN JM JP KE KH " +
    "KR LA MH MM MO MT MX MZ NI NP PA PE PH PK PR PT PY SA SG SV TH TT TW UM " +
    "US VE VI WS YE ZA ZW"
  ).split(" "),
);
const SATURDAY_FIRST = new Set(
  "AF BH DJ DZ EG IQ IR JO KW LY OM QA SD SY".split(" "),
);

/** The locale's first day of the week, 0 (Sunday) to 6 (Saturday). */
export function firstWeekday(locale: string): number {
  let region = "";
  try {
    region = new Intl.Locale(locale).maximize().region ?? "";
  } catch {
    region = "US";
  }
  return SUNDAY_FIRST.has(region) ? 0 : SATURDAY_FIRST.has(region) ? 6 : 1;
}
