/**
 * Calendar: events on a month, a run of weeks, a week or a day.
 *
 * One Widget draws every view, and its box decides how. A landscape screen
 * gets day cells or an hour axis. A tall or small box gets a compact month
 * with a mark for each busy day and a list of what is next. A strip gets one
 * line of days. The Widget clock drives today, past days and the time line.
 */
import { html, nothing, type TemplateResult } from "lit";
import {
  boundText,
  ClockController,
  cssProps,
  dayKeyToUtc,
  formatDate,
  formatDateRange,
  formatHour,
  formatNumber,
  formatTime,
  GeometryController,
  localDayKey,
  minutesOfDay,
  TilecastWidgetElement,
  type DateStyle,
} from "@tilecast/widget-kit";
import {
  chooseLayout,
  eventsOn,
  hourRange,
  isPast,
  layOutDay,
  placeEvents,
  visibleWeeks,
  type CalendarGridConfig,
  type CalendarGridData,
  type CalendarLayout,
  type PlacedEvent,
  type TimedBlock,
} from "./model.ts";
import { calendarStyles, CELL_HEAD, EVENT_LINE } from "./styles.ts";

const clamp = (low: number, value: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** Event lines that fit in one day cell. Mirrors the sizes in styles.ts. */
export function cellCapacity(
  layout: CalendarLayout,
  rows: number,
  size: { width: number; height: number },
): number {
  const { width, height } = size;
  if (width === 0 || height === 0) return 3;
  const h = height / 100;
  const w = width / 100;
  if (layout === "row") {
    const event = clamp(11, Math.min(10 * h, 1.5 * w), 44);
    const day = clamp(12, Math.min(12 * h, 1.7 * w), 52);
    const inner = height - 2 * clamp(6, 6 * h, 40) - day * 1.6;
    return Math.max(1, Math.floor(inner / (event * EVENT_LINE)));
  }
  const event = clamp(11, Math.min(2.2 * h, 1.3 * w), 56);
  const day = clamp(11, Math.min(2.6 * h, 1.6 * w), 64);
  const heading = clamp(15, Math.min(5 * h, 3.4 * w), 128) * 1.12;
  const gap = clamp(4, Math.min(2 * h, 1.4 * w), 36);
  const pad = clamp(6, Math.min(4 * h, 2.4 * w), 72);
  const grid = height - 2 * pad - heading - gap - day * 1.4;
  const inner = grid / rows - day * CELL_HEAD - event * 0.8;
  return Math.max(0, Math.floor(inner / (event * EVENT_LINE)));
}

export class TilecastCalendarGridWidget extends TilecastWidgetElement<
  CalendarGridConfig,
  CalendarGridData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    calendarStyles,
  ];

  private readonly time = new ClockController(this, {
    granularity: () => "minute",
  });
  private readonly geometry = new GeometryController(this);
  private placedFrom: CalendarGridData | null = null;
  private placedZone = "";
  private placed: readonly PlacedEvent[] = [];

  protected override themeOverrides(config: CalendarGridConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  private events(data: CalendarGridData | null): readonly PlacedEvent[] {
    const { timeZone } = this.context;
    if (data !== this.placedFrom || timeZone !== this.placedZone) {
      this.placedFrom = data;
      this.placedZone = timeZone;
      this.placed = placeEvents(data?.events ?? [], timeZone);
    }
    return this.placed;
  }

  /** A day key in one of the locale's date styles. */
  private day(key: string, style: DateStyle): string {
    return formatDate(dayKeyToUtc(key), {
      locale: this.context.locale,
      timeZone: "UTC",
      style,
    });
  }

  private number(key: string): string {
    return formatNumber(Number(key.slice(8)), { locale: this.context.locale });
  }

  private clockTime(ms: number): string {
    return formatTime(ms, this.context);
  }

  protected override renderContent(
    data: CalendarGridData | null,
  ): TemplateResult {
    const { config } = this;
    const now = this.time.now;
    const today = localDayKey(now, this.context.timeZone);
    const events = this.events(data);
    let weeks = visibleWeeks(config.view, today, {
      weekStart: config.weekStart,
      showWeekends: config.showWeekends,
      locale: this.context.locale,
    });
    const size = this.geometry.size;
    const layout = chooseLayout(config.view, weeks[0]!.length, size);
    if (layout === "row") {
      weeks = config.view === "day" ? [[today]] : this.stripWeek(today);
    }
    const period = this.period(weeks, today);
    return html`<div
      class="cal"
      data-layout=${layout}
      data-view=${config.view}
      style=${cssProps({
        "--cols": String(weeks[0]!.length),
        "--rows": String(weeks.length),
      })}
    >
      <div class="head">
        <div class="heading tc-truncate">${config.heading || period}</div>
        ${config.heading ? html`<div class="period">${period}</div>` : nothing}
      </div>
      ${
        layout === "times"
          ? this.renderTimes(weeks[0]!, events, now, today)
          : layout === "row"
            ? this.renderRow(weeks[0]!, events, now, today)
            : html`${this.renderCells(weeks, events, now, today, layout)}
              ${layout === "dots" ? this.renderNext(events, now, today) : nothing}`
      }
    </div>`;
  }

  private stripWeek(today: string): string[][] {
    return visibleWeeks("week", today, {
      weekStart: this.config.weekStart,
      showWeekends: this.config.showWeekends,
      locale: this.context.locale,
    });
  }

  private period(weeks: string[][], today: string): string {
    if (this.config.view === "day") return this.day(today, "long");
    if (this.config.view === "month") return this.day(today, "month-year");
    const last = weeks[weeks.length - 1]!;
    return formatDateRange(
      dayKeyToUtc(weeks[0]![0]!),
      dayKeyToUtc(last[last.length - 1]!),
      { locale: this.context.locale, timeZone: "UTC" },
    );
  }

  /** `row` places the event in a line of days, so a long one joins up. */
  private renderEvent(
    event: PlacedEvent,
    now: number,
    today: string,
    row?: { day: string; days: readonly string[] },
  ): TemplateResult {
    const from = row && row.day !== row.days[0] && event.firstDay < row.day;
    const to =
      row &&
      row.day !== row.days[row.days.length - 1] &&
      event.lastDay > row.day;
    const classes = [
      "event",
      event.allDay ? "all-day" : "",
      event.allDay && from ? "from" : "",
      event.allDay && to ? "to" : "",
      isPast(event, now, today) ? "over" : "",
    ].join(" ");
    return html`<div class=${classes}>
      <span class="tc-truncate"
        >${event.allDay && from ? "\u00a0" : event.title}</span
      >
    </div>`;
  }

  private renderCells(
    weeks: string[][],
    events: readonly PlacedEvent[],
    now: number,
    today: string,
    layout: CalendarLayout,
  ): TemplateResult {
    const month = today.slice(0, 7);
    const capacity = cellCapacity(layout, weeks.length, this.geometry.size);
    const narrow = layout === "dots" && this.geometry.size.width < 700;
    return html`<div class="grid">
      ${weeks[0]!.map(
        (day) =>
          html`<div class="weekday tc-truncate">
            ${this.day(day, narrow ? "weekday-narrow" : "weekday-short")}
          </div>`,
      )}
      ${weeks.map((week) =>
        week.map((day, index) => {
          const outside =
            this.config.view === "month" && !day.startsWith(month);
          const classes = [
            "cell",
            index === 0 ? "first" : "",
            day === today ? "today" : day < today ? "past" : "",
            outside ? "outside" : "",
          ].join(" ");
          const list = eventsOn(events, day);
          return html`<div class=${classes}>
            <div class="number tc-numeric">${this.number(day)}</div>
            ${
              layout === "dots"
                ? html`<div class="dots">
                    ${list.slice(0, 3).map(() => html`<i class="dot"></i>`)}
                  </div>`
                : this.renderDayEvents(list, capacity, now, today, {
                    day,
                    days: week,
                  })
            }
          </div>`;
        }),
      )}
    </div>`;
  }

  /** As many events as fit; the last line counts the rest. */
  private renderDayEvents(
    list: readonly PlacedEvent[],
    capacity: number,
    now: number,
    today: string,
    row: { day: string; days: readonly string[] },
  ) {
    // Finished events give way to the ones still to come.
    if (row.day === today) {
      list = [
        ...list.filter((event) => !isPast(event, now, today)),
        ...list.filter((event) => isPast(event, now, today)),
      ];
    }
    const shown = list.length > capacity ? Math.max(0, capacity - 1) : capacity;
    const rest = list.length - Math.min(shown, list.length);
    return html`<div class="events">
      ${list.slice(0, shown).map((event) => this.renderEvent(event, now, today, row))}
      ${this.renderRest(rest)}
    </div>`;
  }

  private renderRest(rest: number) {
    return rest > 0
      ? html`<div class="more tc-numeric">
          +${formatNumber(rest, { locale: this.context.locale })}
        </div>`
      : nothing;
  }

  private renderRow(
    days: string[],
    events: readonly PlacedEvent[],
    now: number,
    today: string,
  ): TemplateResult {
    const capacity = cellCapacity("row", 1, this.geometry.size);
    return html`<div class="grid">
      ${days.map(
        (day, index) =>
          html`<div
            class="cell ${index === 0 ? "first" : ""} ${
              day === today ? "today" : day < today ? "past" : ""
            }"
          >
            <div class="row-day">
              <span class="name">${this.day(day, "weekday-short")}</span>
              <span class="tc-numeric">${this.number(day)}</span>
            </div>
            ${this.renderDayEvents(eventsOn(events, day), capacity, now, today, { day, days })}
          </div>`,
      )}
    </div>`;
  }

  private renderNext(
    events: readonly PlacedEvent[],
    now: number,
    today: string,
  ): TemplateResult {
    const upcoming = events
      .filter((event) => !isPast(event, now, today))
      .sort((a, b) => a.startMs - b.startMs)
      .slice(0, 12);
    return html`<div class="next">
      ${upcoming.map((event) => {
        const current = event.startMs <= now;
        const day =
          event.firstDay <= today
            ? event.allDay
              ? this.day(today, "short")
              : this.clockTime(event.startMs)
            : this.day(event.firstDay, "short");
        const detail = [
          event.firstDay > today && !event.allDay
            ? this.clockTime(event.startMs)
            : "",
          event.location,
        ]
          .filter(Boolean)
          .join(" · ");
        return html`<div class="item">
          <div class="when tc-numeric tc-truncate ${current ? "now" : ""}">
            ${day}
          </div>
          <div class="what tc-truncate">${event.title}</div>
          ${detail ? html`<div class="where tc-truncate">${detail}</div>` : nothing}
        </div>`;
      })}
    </div>`;
  }

  private renderTimes(
    days: string[],
    events: readonly PlacedEvent[],
    now: number,
    today: string,
  ): TemplateResult {
    const { timeZone } = this.context;
    const columns = days.map((day) => layOutDay(events, day, timeZone));
    const { first, last } = hourRange(this.config, columns.flat());
    const span = (last - first) * 60;
    const top = (minutes: number) =>
      `${(((minutes - first * 60) / span) * 100).toFixed(3)}%`;
    // Hour labels need room: skip some on a short axis.
    const height = this.geometry.size.height || 1080;
    const step = [1, 2, 3, 4, 6, 12].find(
      (every) => ((last - first) / every) * 34 < height * 0.8,
    )!;
    const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
    const marked = hours.filter((hour) => (hour - first) % step === 0);
    // The axis shows wall-clock hours, so any whole day will do for labels.
    const label = (hour: number) =>
      formatHour(Date.UTC(2026, 0, 1, hour % 24), {
        locale: this.context.locale,
        timeZone: "UTC",
        hourCycle: this.context.hourCycle,
      });
    const longest = marked
      .map(label)
      .reduce((a, b) => (b.length > a.length ? b : a), "");
    const nowMinutes = minutesOfDay(now, timeZone);
    const single = this.config.view === "day";
    return html`<div class="times">
      ${days.map((day, index) =>
        single
          ? nothing
          : html`<div
              class="day-head ${day === today ? "today" : day < today ? "past" : ""}"
              style=${cssProps({ "grid-row": "1", "grid-column": String(index + 2) })}
            >
              <span class="name tc-truncate"
                >${this.day(day, "weekday-short")}</span
              >
              <span class="number tc-numeric">${this.number(day)}</span>
            </div>`,
      )}
      ${days.map((day, index) => {
        const allDay = eventsOn(events, day).filter((event) => event.allDay);
        const shown = allDay.length > 3 ? 2 : 3;
        return html`<div
          class="banner"
          style=${cssProps({ "grid-row": "2", "grid-column": String(index + 2) })}
        >
          ${allDay
            .slice(0, shown)
            .map((event) => this.renderEvent(event, now, today))}
          ${this.renderRest(allDay.length - shown)}
        </div>`;
      })}
      <div class="axis tc-numeric">
        <span class="sizer">${longest}&nbsp;</span>
        ${marked.map(
          (hour) =>
            html`<span
              class="hour ${hour === first ? "start" : ""}"
              style=${cssProps({ "--top": top(hour * 60) })}
              >${hour === last ? nothing : label(hour)}</span
            >`,
        )}
      </div>
      <div class="lines">
        ${marked.map(
          (hour) =>
            html`<div
              class="line"
              style=${cssProps({ "--top": top(hour * 60) })}
            ></div>`,
        )}
      </div>
      ${days.map(
        (day, index) =>
          html`<div
            class="lane"
            style=${cssProps({ "grid-column": String(index + 2) })}
          >
            ${columns[index]!.map((block) =>
              this.renderBlock(block, { now, today, top, span, height }),
            )}
            ${
              day === today &&
              nowMinutes >= first * 60 &&
              nowMinutes <= last * 60
                ? html`<div
                    class="now-line"
                    style=${cssProps({ "--top": top(nowMinutes) })}
                  ></div>`
                : nothing
            }
          </div>`,
      )}
    </div>`;
  }

  private renderBlock(
    block: TimedBlock,
    axis: {
      now: number;
      today: string;
      top: (minutes: number) => string;
      span: number;
      height: number;
    },
  ): TemplateResult {
    const { event } = block;
    const over = isPast(event, axis.now, axis.today);
    const current = !over && event.startMs <= axis.now;
    const size = this.geometry.size;
    const h = axis.height / 100;
    const w = (size.width || 1920) / 100;
    const font =
      this.config.view === "day"
        ? clamp(12, Math.min(3 * h, 3.2 * w), 64)
        : clamp(11, Math.min(2.2 * h, 1.3 * w), 56);
    const pixels = ((block.to - block.from) / axis.span) * axis.height * 0.8;
    const lines = Math.floor((pixels - font * 0.5) / (font * 1.25));
    const detail = [
      event.firstDay === event.lastDay || event.firstDay === axis.today
        ? this.clockTime(event.startMs)
        : "",
      event.location,
    ]
      .filter(Boolean)
      .join(" · ");
    return html`<div
      class="block ${over ? "over" : current ? "now" : ""}"
      style=${cssProps({
        "--top": axis.top(block.from),
        "--height": `${(((block.to - block.from) / axis.span) * 100).toFixed(3)}%`,
        "--left": `${((block.lane / block.lanes) * 100).toFixed(3)}%`,
        "--width": `${(100 / block.lanes).toFixed(3)}%`,
        "--clamp": String(clamp(1, lines - 1, 4)),
      })}
    >
      <div class="card">
        <div class="what">${boundText(event.title, 120)}</div>
        ${lines >= 2 ? html`<div class="detail tc-truncate">${detail}</div>` : nothing}
      </div>
    </div>`;
  }
}
