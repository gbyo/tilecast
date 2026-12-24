import type { PeriodKind } from "./types";

export interface TimelinePeriod {
  id: string;
  name: string;
  kind: PeriodKind;
  /** Any unit, as long as `now` uses the same one. */
  start: number;
  end: number;
}

/**
 * Overlapping periods, such as lunch waves, take their own lane, so a class
 * never hides behind a lunch.
 */
export function lanesOf(periods: readonly TimelinePeriod[]) {
  const ends: number[] = [];
  return [...periods]
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .map((period) => {
      const free = ends.findIndex((end) => end <= period.start);
      const lane = free === -1 ? ends.length : free;
      ends[lane] = period.end;
      return { ...period, lane };
    });
}

/**
 * A day drawn to scale: every period as a block, and a line at the time now.
 * The names and times are also in the text around it, so it is hidden from
 * assistive technology.
 */
export function DayTimeline({
  periods,
  now,
}: {
  periods: readonly TimelinePeriod[];
  now?: number;
}) {
  const placed = lanesOf(periods.filter((period) => period.end > period.start));
  if (placed.length === 0) return null;
  const start = Math.min(...placed.map((period) => period.start));
  const end = Math.max(...placed.map((period) => period.end));
  const at = (value: number) => ((value - start) / (end - start)) * 100;
  const lanes = Math.max(...placed.map((period) => period.lane)) + 1;
  const marker = now !== undefined && now >= start && now <= end;
  return (
    <div aria-hidden="true" className="relative">
      <div
        className="relative w-full"
        style={{ height: `${lanes * 2.25 + (lanes - 1) * 0.125}rem` }}
      >
        {placed.map((period) => {
          const on =
            now !== undefined && period.start <= now && now < period.end;
          const ended = now !== undefined && period.end <= now;
          return (
            <div
              key={period.id}
              className="absolute h-9 px-px"
              style={{
                insetInlineStart: `${at(period.start)}%`,
                width: `${at(period.end) - at(period.start)}%`,
                top: `${period.lane * 2.375}rem`,
              }}
            >
              <div
                className={`flex h-full items-center overflow-hidden rounded-md px-1.5 text-xs font-medium ${
                  on
                    ? "bg-primary text-primary-foreground"
                    : period.kind === "class"
                      ? "bg-secondary text-secondary-foreground"
                      : "border border-dashed border-border text-muted-foreground"
                } ${ended ? "opacity-50" : ""}`}
              >
                <span className="truncate">{period.name}</span>
              </div>
            </div>
          );
        })}
      </div>
      {marker && (
        <div
          className="absolute -inset-y-1 w-0.5 rounded-full bg-foreground ring-2 ring-card"
          style={{ insetInlineStart: `${at(now)}%` }}
        />
      )}
    </div>
  );
}
