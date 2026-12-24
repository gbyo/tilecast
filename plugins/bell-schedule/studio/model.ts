/**
 * The editor's draft of one schedule and the pure rules around it. The
 * Server stores day types by name; the draft keeps periods inside their day
 * type and refers to day types by a local key, so a rename never breaks a
 * reference.
 */
import type { TargetScope } from "@tilecast/studio";
import type { BarMode, BarWhen, PeriodKind, SchoolDocument } from "./types";

export interface PeriodDraft {
  key: string;
  name: string;
  kind: PeriodKind;
  start: string;
  end: string;
}

export interface DayTypeDraft {
  key: string;
  name: string;
  weekdays: number[];
  periods: PeriodDraft[];
}

export interface CalendarDraft {
  key: string;
  start: string;
  end: string;
  /** Empty for no school. */
  dayType: string;
  label: string;
}

/**
 * The countdown bar, and the schedule's screens. The screens show the bar,
 * and they decide who may change a day, so they stay while the bar is off.
 */
export interface BarDraft {
  enabled: boolean;
  targetScope: TargetScope;
  targetIds: string[];
  when: BarWhen;
  minutes: number;
  warnMinutes: number;
  next: boolean;
  mode: BarMode;
  height: number;
  endsText: string;
  startsText: string;
  nextText: string;
}

export const defaultBar = (): BarDraft => ({
  enabled: false,
  targetScope: "all",
  targetIds: [],
  when: "always",
  minutes: 10,
  warnMinutes: 2,
  next: true,
  mode: "overlay",
  height: 72,
  endsText: "ends in",
  startsText: "starts in",
  nextText: "Next",
});

export interface ScheduleDraft {
  bar: BarDraft;
  name: string;
  enabled: boolean;
  timezone: string;
  closedLabel: string;
  dayTypes: DayTypeDraft[];
  rotates: boolean;
  /** Keys of day types, in turn. */
  rotation: string[];
  rotationStart: string;
  rotationDays: number[];
  calendar: CalendarDraft[];
}

export const MAX_PERIODS = 100;

let counter = 0;
/** A key for a row of the draft. It never leaves the browser. */
export const newKey = () => `row-${++counter}`;

const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

export function draftOf(document: SchoolDocument): ScheduleDraft {
  const dayTypes = (document.dayTypes ?? []).map((dayType) => ({
    key: newKey(),
    name: dayType.name,
    weekdays: [...(dayType.weekdays ?? [])],
    periods: (document.periods ?? [])
      .filter((period) => same(period.dayType, dayType.name))
      .map(({ name, kind, start, end }) => ({
        key: newKey(),
        name,
        kind,
        start,
        end,
      })),
  }));
  const keyOf = (name: string) =>
    dayTypes.find((dayType) => same(dayType.name, name))?.key ?? "";
  const rotation = (document.rotation ?? []).map(keyOf).filter(Boolean);
  const bar = defaultBar();
  return {
    bar: {
      enabled: document.barEnabled ?? bar.enabled,
      targetScope: document.targetScope ?? bar.targetScope,
      targetIds: [...(document.targetIds ?? [])],
      when: document.barWhen ?? bar.when,
      minutes: document.barMinutes ?? bar.minutes,
      warnMinutes: document.barWarnMinutes ?? bar.warnMinutes,
      next: document.barNext ?? bar.next,
      mode: document.barMode ?? bar.mode,
      height: document.barHeight ?? bar.height,
      endsText: document.barEndsText ?? "",
      startsText: document.barStartsText ?? "",
      nextText: document.barNextText ?? "",
    },
    name: document.name,
    enabled: document.enabled,
    timezone: document.timezone,
    closedLabel: document.closedLabel ?? "",
    dayTypes,
    rotates: rotation.length > 0,
    rotation,
    rotationStart: document.rotationStart ?? "",
    rotationDays: [...(document.rotationDays ?? [1, 2, 3, 4, 5])],
    calendar: (document.calendar ?? []).map((entry) => ({
      key: newKey(),
      start: entry.start,
      end: entry.end ?? "",
      dayType: keyOf(entry.dayType ?? ""),
      label: entry.label ?? "",
    })),
  };
}

const wordsOf = ({ endsText, startsText, nextText }: BarDraft) => ({
  endsText,
  startsText,
  nextText,
});

export function bodyOf(draft: ScheduleDraft, expectedRevision?: number) {
  // Numbers are checked only while the bar is on, so a half-typed one in a
  // switched-off bar goes back to its default. The screens stay as chosen.
  const bar = draft.bar.enabled
    ? draft.bar
    : { ...defaultBar(), ...wordsOf(draft.bar) };
  const nameOf = (key: string) =>
    draft.dayTypes.find((dayType) => dayType.key === key)?.name.trim() ?? "";
  return {
    name: draft.name.trim(),
    enabled: draft.enabled,
    timezone: draft.timezone,
    targetScope: draft.bar.targetScope,
    targetIds: draft.bar.targetIds,
    barEnabled: bar.enabled,
    barWhen: bar.when,
    barMinutes: bar.minutes,
    barWarnMinutes: bar.warnMinutes,
    barNext: bar.next,
    barMode: bar.mode,
    barHeight: bar.height,
    barEndsText: bar.endsText.trim(),
    barStartsText: bar.startsText.trim(),
    barNextText: bar.nextText.trim(),
    closedLabel: draft.closedLabel.trim(),
    dayTypes: draft.dayTypes.map((dayType) => ({
      name: dayType.name.trim(),
      weekdays: dayType.weekdays,
    })),
    periods: draft.dayTypes.flatMap((dayType) =>
      dayType.periods.map(({ name, kind, start, end }) => ({
        dayType: dayType.name.trim(),
        name: name.trim(),
        kind,
        start,
        end,
      })),
    ),
    rotation: draft.rotates ? draft.rotation.map(nameOf).filter(Boolean) : [],
    ...(draft.rotates && draft.rotationStart
      ? { rotationStart: draft.rotationStart }
      : {}),
    rotationDays: draft.rotationDays,
    calendar: draft.calendar.map((entry) => ({
      start: entry.start,
      ...(entry.end ? { end: entry.end } : {}),
      ...(entry.dayType ? { dayType: nameOf(entry.dayType) } : {}),
      ...(entry.label.trim() ? { label: entry.label.trim() } : {}),
    })),
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
  };
}

export type ProblemCode =
  | "nameRequired"
  | "barTargets"
  | "barNumbers"
  | "dayTypeRequired"
  | "dayTypeName"
  | "dayTypeDuplicate"
  | "periodName"
  | "periodTimes"
  | "tooManyPeriods"
  | "rotationEmpty"
  | "rotationStart"
  | "rotationDays"
  | "calendarDates";

export interface Problem {
  /** The key of the row the problem is on, or the field's name. */
  at: string;
  code: ProblemCode;
}

export function problemsOf(draft: ScheduleDraft): Problem[] {
  const problems: Problem[] = [];
  if (!draft.name.trim()) problems.push({ at: "name", code: "nameRequired" });
  if (draft.dayTypes.length === 0)
    problems.push({ at: "dayTypes", code: "dayTypeRequired" });
  draft.dayTypes.forEach((dayType, index) => {
    if (!dayType.name.trim())
      problems.push({ at: dayType.key, code: "dayTypeName" });
    else if (
      draft.dayTypes
        .slice(0, index)
        .some((other) => same(other.name, dayType.name))
    )
      problems.push({ at: dayType.key, code: "dayTypeDuplicate" });
    for (const period of dayType.periods) {
      if (!period.name.trim())
        problems.push({ at: period.key, code: "periodName" });
      else if (!period.start || !period.end || period.end <= period.start)
        problems.push({ at: period.key, code: "periodTimes" });
    }
  });
  if (
    draft.dayTypes.reduce((sum, dayType) => sum + dayType.periods.length, 0) >
    MAX_PERIODS
  )
    problems.push({ at: "dayTypes", code: "tooManyPeriods" });
  if (draft.rotates) {
    if (draft.rotation.length === 0)
      problems.push({ at: "rotation", code: "rotationEmpty" });
    if (!draft.rotationStart)
      problems.push({ at: "rotationStart", code: "rotationStart" });
    if (draft.rotationDays.length === 0)
      problems.push({ at: "rotationDays", code: "rotationDays" });
  }
  const { bar } = draft;
  if (bar.targetScope !== "all" && bar.targetIds.length === 0)
    problems.push({ at: "barTargets", code: "barTargets" });
  if (bar.enabled) {
    const within = (value: number, minimum: number, maximum: number) =>
      Number.isInteger(value) && value >= minimum && value <= maximum;
    if (
      !within(bar.minutes, 1, 120) ||
      !within(bar.warnMinutes, 0, 60) ||
      !within(bar.height, 40, 320)
    )
      problems.push({ at: "bar", code: "barNumbers" });
  }
  for (const entry of draft.calendar)
    if (!entry.start || (entry.end && entry.end < entry.start))
      problems.push({ at: entry.key, code: "calendarDates" });
  return problems;
}

/** Minutes after midnight of an HH:MM time, or null. */
export function minutesOf(clock: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes < 24 * 60 ? minutes : null;
}

export function clockOf(minutes: number): string {
  const bounded = Math.max(0, Math.min(24 * 60 - 1, Math.round(minutes)));
  return `${String(Math.floor(bounded / 60)).padStart(2, "0")}:${String(
    bounded % 60,
  ).padStart(2, "0")}`;
}

export interface DayPlan {
  start: string;
  end: string;
  classes: number;
  passing: number;
  /** Lunch comes after this many classes; 0 for no lunch. */
  lunchAfter: number;
  lunchMinutes: number;
}

/**
 * Splits `total` minutes into `count` parts that differ by at most one
 * minute, the longer ones first.
 */
function split(total: number, count: number): number[] {
  const base = Math.floor(total / count);
  const extra = total - base * count;
  return Array.from({ length: count }, (_, index) =>
    index < extra ? base + 1 : base,
  );
}

/** A day of equal classes, or null when the numbers do not fit. */
export function planDay(
  plan: DayPlan,
  names: { period: (number: number) => string; lunch: string },
): PeriodDraft[] | null {
  const start = minutesOf(plan.start);
  const end = minutesOf(plan.end);
  if (start === null || end === null || plan.classes < 1) return null;
  const lunch = plan.lunchAfter > 0 && plan.lunchAfter < plan.classes;
  const blocks = plan.classes + (lunch ? 1 : 0);
  const time =
    end - start - (blocks - 1) * plan.passing - (lunch ? plan.lunchMinutes : 0);
  if (time < plan.classes * 5) return null;
  const lengths = split(time, plan.classes);
  const periods: PeriodDraft[] = [];
  let at = start;
  const add = (name: string, kind: PeriodKind, length: number) => {
    periods.push({
      key: newKey(),
      name,
      kind,
      start: clockOf(at),
      end: clockOf(at + length),
    });
    at += length + plan.passing;
  };
  lengths.forEach((length, index) => {
    add(names.period(index + 1), "class", length);
    if (lunch && index + 1 === plan.lunchAfter)
      add(names.lunch, "lunch", plan.lunchMinutes);
  });
  return periods;
}

/**
 * Moves a day's periods to a new first and last bell, for a delay or an
 * early release. Passing time and lunch keep their length and the other
 * periods share what is left in proportion. Null when the periods overlap or
 * do not fit.
 */
export function refitDay(
  periods: readonly PeriodDraft[],
  start: string,
  end: string,
): PeriodDraft[] | null {
  const from = minutesOf(start);
  const to = minutesOf(end);
  if (from === null || to === null || periods.length === 0) return null;
  const rows = periods
    .map((period) => ({
      period,
      start: minutesOf(period.start),
      end: minutesOf(period.end),
    }))
    .filter(
      (row): row is { period: PeriodDraft; start: number; end: number } =>
        row.start !== null && row.end !== null && row.end > row.start,
    )
    .sort((a, b) => a.start - b.start);
  if (rows.length !== periods.length) return null;
  let fixed = 0;
  let flexible = 0;
  rows.forEach((row, index) => {
    const gap = index > 0 ? row.start - rows[index - 1]!.end : 0;
    if (gap < 0) fixed = Number.NaN;
    fixed += gap;
    if (row.period.kind === "lunch") fixed += row.end - row.start;
    else flexible += row.end - row.start;
  });
  const available = to - from - fixed;
  const count = rows.filter((row) => row.period.kind !== "lunch").length;
  if (Number.isNaN(fixed) || flexible === 0 || available < count * 5)
    return null;
  let at = from;
  let used = 0;
  let seen = 0;
  return rows.map((row, index) => {
    if (index > 0) at += row.start - rows[index - 1]!.end;
    let length = row.end - row.start;
    if (row.period.kind !== "lunch") {
      // Round the running total, so the last period ends on the bell.
      seen += length;
      const target = Math.round((available * seen) / flexible);
      length = target - used;
      used = target;
    }
    const moved = {
      ...row.period,
      start: clockOf(at),
      end: clockOf(at + length),
    };
    at += length;
    return moved;
  });
}

/** What is on at `now` in a day's periods. */
export function dayStatus(
  periods: readonly { name: string; start: string; end: string }[],
  now: number,
):
  | { phase: "period"; name: string; until: string }
  | { phase: "next"; name: string; at: string }
  | { phase: "ended" } {
  const current = periods
    .filter(
      (period) =>
        Date.parse(period.start) <= now && now < Date.parse(period.end),
    )
    .sort((a, b) => Date.parse(a.end) - Date.parse(b.end))[0];
  if (current)
    return { phase: "period", name: current.name, until: current.end };
  const next = periods.find((period) => Date.parse(period.start) > now);
  return next
    ? { phase: "next", name: next.name, at: next.start }
    : { phase: "ended" };
}
