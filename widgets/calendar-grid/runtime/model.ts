/** Calendar configuration, event placement and layout decisions. */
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
  dayKeyToUtc,
  fieldRef,
  firstWeekday,
  localDayKey,
  minutesOfDay,
  optionalBoolean,
  startOfWeek,
  utcToDayKey,
  weekdayOf,
  zonedMidnight,
  parseFontId,
} from "@tilecast/widget-kit";

export const VIEWS = ["month", "weeks", "week", "day"] as const;
export type CalendarView = (typeof VIEWS)[number];

const WEEK_STARTS = ["locale", "sunday", "monday", "saturday"] as const;
export type WeekStart = (typeof WEEK_STARTS)[number];

/** Weeks the rolling view shows, starting with the current one. */
export const ROLLING_WEEKS = 5;

export interface CalendarGridConfig {
  readonly dataSourceId: string;
  readonly titleField: string;
  readonly startField: string;
  readonly endField: string;
  readonly locationField: string;
  readonly view: CalendarView;
  readonly heading: string;
  readonly weekStart: WeekStart;
  readonly showWeekends: boolean;
  readonly firstHour: number;
  readonly lastHour: number;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
  readonly accent: string | null;
}

/** An event as the source gave it, before a time zone places it on days. */
export interface SourceEvent {
  readonly id: string;
  readonly title: string;
  readonly location: string;
  readonly startMs: number;
  readonly endMs: number | null;
  readonly startIsDate: boolean;
  readonly endIsDate: boolean;
}

export interface CalendarGridData {
  readonly events: readonly SourceEvent[];
}

export interface PlacedEvent {
  readonly id: string;
  readonly title: string;
  readonly location: string;
  readonly startMs: number;
  /** Exclusive. An event without an end keeps its start. */
  readonly endMs: number;
  readonly allDay: boolean;
  readonly firstDay: string;
  readonly lastDay: string;
}

function hour(value: unknown, fallback: number): number | null {
  if (value === undefined || value === null) return fallback;
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 24
    ? value
    : null;
}

export function parseCalendarGridConfig(
  value: unknown,
): ConfigResult<CalendarGridConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const dataSourceId = fieldRef(raw["dataSourceId"], 200);
  const titleField = fieldRef(raw["titleField"]);
  const startField = fieldRef(raw["startField"]);
  const endField = fieldRef(raw["endField"]);
  const locationField = fieldRef(raw["locationField"]);
  if (
    dataSourceId === null ||
    titleField === null ||
    startField === null ||
    endField === null ||
    locationField === null
  ) {
    return { ok: false, problem: "the source and its fields must be names" };
  }
  const view = raw["view"] ?? "month";
  if (!VIEWS.includes(view as CalendarView)) {
    return { ok: false, problem: "view must be month, weeks, week, or day" };
  }
  const weekStart = raw["weekStart"] ?? "locale";
  if (!WEEK_STARTS.includes(weekStart as WeekStart)) {
    return { ok: false, problem: "weekStart is not a supported day" };
  }
  const showWeekends = optionalBoolean(raw["showWeekends"], true);
  if (showWeekends === null) {
    return { ok: false, problem: "showWeekends must be a boolean" };
  }
  const firstHour = hour(raw["firstHour"], 8);
  const lastHour = hour(raw["lastHour"], 18);
  if (firstHour === null || lastHour === null) {
    return { ok: false, problem: "hours must be whole numbers from 0 to 24" };
  }
  return {
    ok: true,
    config: {
      dataSourceId,
      titleField,
      startField,
      endField,
      locationField,
      view: view as CalendarView,
      heading: boundText(raw["heading"] ?? "", 120),
      weekStart: weekStart as WeekStart,
      showWeekends,
      firstHour,
      lastHour,
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

function instant(
  value: WidgetValue | null | undefined,
): { ms: number; isDate: boolean } | null {
  if (!value) return null;
  const isDate = typeof value.datetime !== "string";
  const raw = isDate ? value.date : value.datetime;
  if (typeof raw !== "string") return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : { ms, isDate };
}

/**
 * A calendar without a Data Source is a plain calendar, so it is ready with
 * no events. A connected source that has not arrived is an empty Widget: a
 * bare grid would claim the days are free.
 */
export function resolveCalendarGridData(
  config: CalendarGridConfig,
  resources: WidgetResources,
): WidgetResolution<CalendarGridData> {
  if (config.dataSourceId === "") return ready({ events: [] });
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  if (dataset.cache?.unavailable) return empty("source_unavailable");
  const events: SourceEvent[] = [];
  for (const record of dataset.records ?? []) {
    const start = instant(record.values[config.startField]);
    if (!start) continue;
    const end = config.endField
      ? instant(record.values[config.endField])
      : null;
    events.push({
      id: record.id,
      title: boundText(record.values[config.titleField]?.text ?? "", 200),
      location: config.locationField
        ? boundText(record.values[config.locationField]?.text ?? "", 120)
        : "",
      startMs: start.ms,
      endMs: end && end.ms >= start.ms ? end.ms : null,
      startIsDate: start.isDate,
      endIsDate: end?.isDate ?? false,
    });
  }
  return ready({ events });
}

/** Put events on local days. All-day events sort first within a day. */
export function placeEvents(
  events: readonly SourceEvent[],
  timeZone: string,
): readonly PlacedEvent[] {
  return events
    .map((event): PlacedEvent => {
      const startMs = event.startIsDate
        ? zonedMidnight(event.startMs, timeZone)
        : event.startMs;
      const firstDay = localDayKey(startMs, timeZone);
      let endMs = startMs;
      if (event.endMs !== null) {
        // A date-only end names the last day; a calendar's own all-day
        // events end at the following midnight instead.
        endMs = event.endIsDate
          ? zonedMidnight(dayKeyToUtc(nextDay(event.endMs)), timeZone)
          : event.endMs;
      } else if (event.startIsDate) {
        endMs = zonedMidnight(dayKeyToUtc(addDays(firstDay, 1)), timeZone);
      }
      const allDay =
        event.startIsDate ||
        (endMs > startMs &&
          minutesOfDay(startMs, timeZone) === 0 &&
          minutesOfDay(endMs, timeZone) === 0);
      return {
        id: event.id,
        title: event.title,
        location: event.location,
        startMs,
        endMs,
        allDay,
        firstDay,
        lastDay: localDayKey(Math.max(startMs, endMs - 1), timeZone),
      };
    })
    .sort(
      (a, b) =>
        Number(b.allDay) - Number(a.allDay) ||
        a.startMs - b.startMs ||
        (a.allDay ? b.endMs - a.endMs : 0) ||
        a.title.localeCompare(b.title),
    );
}

function nextDay(utcMs: number): string {
  return addDays(utcToDayKey(utcMs), 1);
}

export function eventsOn(
  events: readonly PlacedEvent[],
  day: string,
): readonly PlacedEvent[] {
  return events.filter(
    (event) => event.firstDay <= day && event.lastDay >= day,
  );
}

/** An event with no end counts as over when its day is. */
export function isPast(
  event: PlacedEvent,
  nowMs: number,
  today: string,
): boolean {
  return event.endMs > event.startMs
    ? event.endMs <= nowMs
    : event.lastDay < today;
}

const FIRST_DAY: Record<Exclude<WeekStart, "locale">, number> = {
  sunday: 0,
  monday: 1,
  saturday: 6,
};

/** The day keys a view shows, one array for each week. */
export function visibleWeeks(
  view: CalendarView,
  today: string,
  options: { weekStart: WeekStart; showWeekends: boolean; locale: string },
): string[][] {
  if (view === "day") return [[today]];
  const first =
    options.weekStart === "locale"
      ? firstWeekday(options.locale)
      : FIRST_DAY[options.weekStart];
  const week = (from: string) =>
    Array.from({ length: 7 }, (_, index) => addDays(from, index)).filter(
      (day) => options.showWeekends || ![0, 6].includes(weekdayOf(day)),
    );
  const month = today.slice(0, 7);
  let start = startOfWeek(view === "month" ? `${month}-01` : today, first);
  // On a weekend, a working week shows the days ahead, not the ones behind.
  if (
    view !== "month" &&
    !options.showWeekends &&
    [0, 6].includes(weekdayOf(today)) &&
    !week(start).some((day) => day > today)
  ) {
    start = addDays(start, 7);
  }
  const weeks: string[][] = [];
  for (let index = 0; index < 6; index++) {
    const days = week(addDays(start, index * 7));
    const wanted =
      view === "month"
        ? days.some((day) => day.startsWith(month))
        : index < (view === "weeks" ? ROLLING_WEEKS : 1);
    if (wanted) weeks.push(days);
  }
  return weeks;
}

/**
 * How a box shows the view.
 *
 * - `cells`: day cells with event titles;
 * - `dots`: day cells with a mark for each event, then a list of what is next;
 * - `times`: events against an hour axis;
 * - `row`: one line of days, for a strip.
 */
export type CalendarLayout = "cells" | "dots" | "times" | "row";

export function chooseLayout(
  view: CalendarView,
  columns: number,
  size: { width: number; height: number },
): CalendarLayout {
  const { width, height } = size;
  // Before the first measurement, and in tests, assume a landscape screen.
  if (width === 0 || height === 0) {
    return view === "week" || view === "day" ? "times" : "cells";
  }
  if (height < 240 && width / height > 2.4) return "row";
  if (view === "day") return "times";
  if (width / columns < 110 || width / height < 0.8) return "dots";
  if (view === "week") return height < 420 ? "row" : "times";
  return height < 420 ? "dots" : "cells";
}

export interface TimedBlock {
  readonly event: PlacedEvent;
  /** Minutes since midnight, clipped to this day. */
  readonly from: number;
  readonly to: number;
  readonly lane: number;
  readonly lanes: number;
}

/** A block is never drawn shorter than this, so its title stays readable. */
const MINIMUM_BLOCK_MINUTES = 30;

/** Side-by-side lanes for one day's timed events. */
export function layOutDay(
  events: readonly PlacedEvent[],
  day: string,
  timeZone: string,
): TimedBlock[] {
  const blocks = eventsOn(events, day)
    .filter((event) => !event.allDay)
    .map((event) => {
      const from =
        event.firstDay < day ? 0 : minutesOfDay(event.startMs, timeZone);
      const end =
        event.lastDay > day
          ? 1440
          : event.endMs > event.startMs
            ? minutesOfDay(event.endMs, timeZone) || 1440
            : from;
      const to = Math.min(1440, Math.max(end, from + MINIMUM_BLOCK_MINUTES));
      return { event, from: Math.min(from, to - MINIMUM_BLOCK_MINUTES), to };
    })
    .sort((a, b) => a.from - b.from || b.to - a.to);
  const out: TimedBlock[] = [];
  let group: (Omit<TimedBlock, "lanes"> & { lane: number })[] = [];
  let laneEnds: number[] = [];
  let groupEnd = -1;
  const flush = () => {
    for (const block of group) out.push({ ...block, lanes: laneEnds.length });
    group = [];
    laneEnds = [];
  };
  for (const block of blocks) {
    if (block.from >= groupEnd) flush();
    let lane = laneEnds.findIndex((end) => end <= block.from);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = block.to;
    groupEnd = Math.max(group.length ? groupEnd : -1, block.to);
    group.push({ ...block, lane });
  }
  flush();
  return out;
}

/** The hour axis: the author's hours, widened so no event is cut off. */
export function hourRange(
  config: Pick<CalendarGridConfig, "firstHour" | "lastHour">,
  blocks: readonly TimedBlock[],
): { first: number; last: number } {
  let first = Math.min(config.firstHour, 23);
  let last = Math.max(config.lastHour, first + 1);
  for (const block of blocks) {
    first = Math.min(first, Math.floor(block.from / 60));
    last = Math.max(last, Math.ceil(block.to / 60));
  }
  return { first, last };
}
