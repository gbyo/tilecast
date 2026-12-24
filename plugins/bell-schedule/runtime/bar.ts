/**
 * What the countdown bar says at one instant. The Server resolves the day
 * types, the calendar, and the changes staff made, so the Player only finds
 * its place in the periods, also after days without a connection.
 */

/** Name, start, and end, in Unix seconds. */
export type BarPeriod = readonly [name: string, start: number, end: number];

export interface BarState {
  readonly timezone: string;
  readonly when: "always" | "ending";
  readonly leadSeconds: number;
  readonly warnSeconds: number;
  readonly showNext: boolean;
  readonly displayMode: "overlay" | "push";
  readonly heightPx: number;
  readonly endsText: string;
  readonly startsText: string;
  readonly nextText: string;
  /** The periods of each day with classes, in time order. */
  readonly days: readonly (readonly BarPeriod[])[];
}

export interface BarView {
  readonly name: string;
  readonly words: string;
  readonly remainingMs: number;
  /** Share of the period or the break still to run. */
  readonly fraction: number;
  readonly warning: boolean;
  /** The period after the one on now, or null. */
  readonly next: { readonly name: string; readonly startMs: number } | null;
}

/** How early the bar appears before the first bell when it shows all day. */
export const BEFORE_SCHOOL_MS = 30 * 60_000;

export function barView(state: BarState, nowMs: number): BarView | null {
  const now = nowMs / 1000;
  for (const day of state.days) {
    const end = Math.max(...day.map((period) => period[2]));
    if (now >= end) continue;
    // Of periods that overlap, such as lunch waves, the next bell leads.
    const current = day
      .filter((period) => period[1] <= now && now < period[2])
      .sort((a, b) => a[2] - b[2])[0];
    const next = day.find((period) => period[1] > now);
    const target = current ?? next;
    if (!target) return null;
    const rings = current ? current[2] : target[1];
    const remainingMs = (rings - now) * 1000;
    const ended = day.filter((period) => period[2] <= now);
    const first = !current && ended.length === 0;
    const from = current
      ? current[1]
      : first
        ? rings - BEFORE_SCHOOL_MS / 1000
        : Math.max(...ended.map((period) => period[2]));
    const lead =
      state.when === "ending"
        ? state.leadSeconds * 1000
        : first
          ? BEFORE_SCHOOL_MS
          : Infinity;
    if (remainingMs > lead) return null;
    return {
      name: target[0],
      words: current ? state.endsText : state.startsText,
      remainingMs,
      fraction: Math.min(1, Math.max(0, (rings - now) / (rings - from))),
      warning: remainingMs <= state.warnSeconds * 1000,
      next:
        state.showNext && current && next
          ? { name: next[0], startMs: next[1] * 1000 }
          : null,
    };
  }
  return null;
}

/** Time left as h:mm:ss or m:ss. */
export function clockText(remainingMs: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`;
}
