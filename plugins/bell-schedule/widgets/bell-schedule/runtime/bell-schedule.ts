/**
 * Bell Schedule: the period on now, the time left in it, and the day around
 * it.
 *
 * The Bell Schedule plugin publishes a week of periods as an ordinary feed
 * Data Source. The Widget decides what is on now only from the corrected
 * Widget clock, so a Player that lost its connection keeps ringing through
 * the week. Any records source with a name, a start, and an end works.
 */
import { css, html, nothing, type TemplateResult } from "lit";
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
  boundText,
  ClockController,
  cssProps,
  emptyState,
  formatDate,
  formatTime,
  localDayKey,
  optionalBoolean,
  TilecastWidgetElement,
  type HourCycle,
} from "@tilecast/widget-kit";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The longest wait shown as a countdown. A longer one shows the time. */
const COUNTDOWN_LIMIT = 3 * HOUR;
/** The most rows the day list shows. Ended periods leave first. */
export const MAX_ROWS = 12;

export const COUNTDOWN_STYLES = ["seconds", "minutes"] as const;
export type CountdownStyle = (typeof COUNTDOWN_STYLES)[number];

export interface BellScheduleConfig {
  readonly dataSourceId: string;
  readonly nameField: string;
  readonly startField: string;
  readonly endField: string;
  readonly kindField: string;
  readonly dayTypeField: string;
  readonly timeZoneField: string;
  readonly countdown: CountdownStyle;
  readonly showDay: boolean;
  readonly passingLabel: string;
  readonly beforeLabel: string;
  readonly afterLabel: string;
  readonly nextLabel: string;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly accent: string | null;
}

export interface BellPeriod {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
  readonly dayType: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface BellScheduleData {
  readonly periods: readonly BellPeriod[];
  /** The school's time zone, or null to read times in the Player's. */
  readonly timeZone: string | null;
  readonly staleAtMs: number | null;
  readonly usingCachedData: boolean;
}

const text = (value: unknown, fallback: string, maximum: number): string =>
  typeof value === "string" ? boundText(value, maximum) || fallback : fallback;

export function parseBellScheduleConfig(
  value: unknown,
): ConfigResult<BellScheduleConfig> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const countdown = raw["countdown"] ?? "seconds";
  if (!COUNTDOWN_STYLES.includes(countdown as never)) {
    return { ok: false, problem: "countdown is not a countdown style" };
  }
  const showDay = optionalBoolean(raw["showDay"], true);
  if (showDay === null) {
    return { ok: false, problem: "showDay must be a boolean" };
  }
  return {
    ok: true,
    config: {
      dataSourceId: text(raw["dataSourceId"], "", 80),
      nameField: text(raw["nameField"], "name", 80),
      startField: text(raw["startField"], "start", 80),
      endField: text(raw["endField"], "end", 80),
      kindField: text(raw["kindField"], "", 80),
      dayTypeField: text(raw["dayTypeField"], "", 80),
      timeZoneField: text(raw["timeZoneField"], "timezone", 80),
      countdown: countdown as CountdownStyle,
      showDay,
      passingLabel: text(raw["passingLabel"], "Passing period", 40),
      beforeLabel: text(raw["beforeLabel"], "Before school", 40),
      afterLabel: text(raw["afterLabel"], "School is out", 40),
      nextLabel: text(raw["nextLabel"], "Next", 40),
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

function instant(value: WidgetValue | undefined): number | null {
  if (!value || typeof value.datetime !== "string") return null;
  const ms = Date.parse(value.datetime);
  return Number.isFinite(ms) ? ms : null;
}

function zoneOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

export function resolveBellScheduleData(
  config: BellScheduleConfig,
  resources: WidgetResources,
): WidgetResolution<BellScheduleData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const periods: BellPeriod[] = [];
  let timeZone: string | null = null;
  for (const record of dataset.records ?? []) {
    const startMs = instant(record.values[config.startField]);
    const endMs = instant(record.values[config.endField]);
    if (startMs === null || endMs === null || endMs <= startMs) continue;
    timeZone ??= zoneOf(record.values[config.timeZoneField]?.text ?? undefined);
    periods.push({
      id: record.id,
      name: boundText(record.values[config.nameField]?.text ?? "", 80),
      closed: record.values[config.kindField]?.text === "closed",
      dayType: boundText(record.values[config.dayTypeField]?.text ?? "", 80),
      startMs,
      endMs,
    });
  }
  if (periods.length === 0) return empty("no_records");
  periods.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const staleAt = dataset.cache.staleAt
    ? Date.parse(dataset.cache.staleAt)
    : Number.NaN;
  return ready({
    periods,
    timeZone,
    staleAtMs: Number.isFinite(staleAt) ? staleAt : null,
    usingCachedData: dataset.cache.usingCachedData || dataset.cache.unavailable,
  });
}

export type BellPhase =
  "period" | "passing" | "before" | "after" | "closed" | "unknown";

export interface BellState {
  readonly phase: BellPhase;
  /** The periods on now, the one that ends first leading. */
  readonly current: readonly BellPeriod[];
  /** The next period to start, today or on a later day. */
  readonly next: BellPeriod | null;
  /** Today's periods. Empty on a day without classes. */
  readonly today: readonly BellPeriod[];
  /** The periods of the next day with classes, once today has none left. */
  readonly upcoming: readonly BellPeriod[];
  /** What the countdown runs from and to, or null without one. */
  readonly span: { readonly startMs: number; readonly endMs: number } | null;
}

/** What the bells say at `nowMs`, on the local day of `timeZone`. */
export function bellState(
  periods: readonly BellPeriod[],
  nowMs: number,
  timeZone: string,
): BellState {
  const day = localDayKey(nowMs, timeZone);
  const classes = periods.filter((period) => !period.closed);
  const today = classes.filter(
    (period) => localDayKey(period.startMs, timeZone) === day,
  );
  const next = classes.find((period) => period.startMs > nowMs) ?? null;
  const current = classes
    .filter((period) => period.startMs <= nowMs && nowMs < period.endMs)
    .sort((a, b) => a.endMs - b.endMs || a.startMs - b.startMs);
  const lead = current[0];
  const nextDay =
    !lead && next && !today.includes(next)
      ? localDayKey(next.startMs, timeZone)
      : null;
  const upcoming = nextDay
    ? classes.filter(
        (period) => localDayKey(period.startMs, timeZone) === nextDay,
      )
    : [];
  if (lead)
    return { phase: "period", current, next, today, upcoming, span: lead };
  const closed = periods.find(
    (period) =>
      period.closed && period.startMs <= nowMs && nowMs < period.endMs,
  );
  if (closed)
    return {
      phase: "closed",
      current: [closed],
      next,
      today: [],
      upcoming,
      span: null,
    };
  if (today.length === 0)
    return { phase: "unknown", current: [], next, today, upcoming, span: null };
  const nextToday = next && today.includes(next) ? next : null;
  if (!nextToday)
    return { phase: "after", current: [], next, today, upcoming, span: null };
  const ended = today.filter((period) => period.endMs <= nowMs);
  if (ended.length === 0) {
    const span =
      nextToday.startMs - nowMs <= COUNTDOWN_LIMIT
        ? {
            startMs: nextToday.startMs - COUNTDOWN_LIMIT,
            endMs: nextToday.startMs,
          }
        : null;
    return { phase: "before", current: [], next, today, upcoming, span };
  }
  return {
    phase: "passing",
    current: [],
    next,
    today,
    upcoming,
    span: {
      startMs: Math.max(...ended.map((period) => period.endMs)),
      endMs: nextToday.startMs,
    },
  };
}

/** The next start or end after `nowMs`, when the sign changes. */
export function nextBell(
  periods: readonly BellPeriod[],
  nowMs: number,
): number | null {
  let bell: number | null = null;
  for (const period of periods)
    for (const at of [period.startMs, period.endMs])
      if (at > nowMs && (bell === null || at < bell)) bell = at;
  return bell;
}

/** Time left as h:mm:ss or m:ss, or as whole minutes rounded up. */
export function countdownText(
  remainingMs: number,
  style: CountdownStyle,
): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  if (style === "minutes")
    return String(Math.max(0, Math.ceil(remainingMs / MINUTE)));
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`;
}

/** At most MAX_ROWS periods; ended ones leave first. */
export function visibleRows(
  today: readonly BellPeriod[],
  nowMs: number,
): readonly BellPeriod[] {
  if (today.length <= MAX_ROWS) return today;
  const ended = today.filter((period) => period.endMs <= nowMs).length;
  const from = Math.min(ended, today.length - MAX_ROWS);
  return today.slice(from, from + MAX_ROWS);
}

function minuteUnit(locale: string): string {
  try {
    return (
      new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "minute",
        unitDisplay: "short",
      })
        .formatToParts(5)
        .find((part) => part.type === "unit")?.value ?? "min"
    );
  } catch {
    return "min";
  }
}

export class TilecastBellScheduleWidget extends TilecastWidgetElement<
  BellScheduleConfig,
  BellScheduleData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .bell {
        position: absolute;
        inset: 0;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr);
      }
      .now {
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: var(--tc-space-3);
        min-width: 0;
        min-height: 0;
        padding: var(--tc-gutter);
      }
      .meta {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: var(--tc-space-4);
        font-size: var(--tc-type-body);
        font-weight: var(--tc-weight-strong);
        line-height: var(--tc-leading-snug);
      }
      .meta > :first-child {
        min-width: 0;
      }
      .meta .clock {
        flex: none;
        color: var(--tc-color-fg-muted);
      }
      .hero {
        min-width: 0;
      }
      .status {
        color: var(--tc-color-accent);
        font-size: var(--tc-type-title);
        font-weight: var(--tc-weight-strong);
        line-height: var(--tc-leading-snug);
      }
      .name {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        overflow: hidden;
        font-size: clamp(20px, min(11cqmin, 7cqw), 220px);
        font-weight: var(--tc-weight-strong);
        letter-spacing: -0.025em;
        line-height: 1.08;
        padding-block-end: 0.06em;
        overflow-wrap: anywhere;
      }
      .now:is([data-phase="after"], [data-phase="closed"]) .name {
        font-size: clamp(22px, min(17cqmin, 9cqw), 340px);
        letter-spacing: -0.035em;
        line-height: 1.02;
      }
      .left {
        display: flex;
        align-items: baseline;
        gap: 0.14em;
        margin-block-start: var(--tc-space-2);
        font-size: clamp(30px, min(27cqmin, 17cqw), 620px);
        font-weight: var(--tc-weight-display);
        letter-spacing: -0.045em;
        line-height: 0.95;
        white-space: nowrap;
      }
      .left .unit {
        font-size: 0.3em;
        letter-spacing: -0.01em;
        color: var(--tc-color-fg-muted);
      }
      .left.time {
        font-size: clamp(26px, min(20cqmin, 11cqw), 460px);
      }
      .track {
        height: clamp(5px, 1.9cqmin, 34px);
        margin-block-start: var(--tc-space-4);
        border-radius: 999px;
        background: var(--tc-color-surface-raised);
        overflow: hidden;
      }
      .fill {
        height: 100%;
        border-radius: inherit;
        background: var(--tc-color-accent);
      }
      .ends {
        display: flex;
        justify-content: space-between;
        margin-block-start: var(--tc-space-2);
        font-size: var(--tc-type-label);
        color: var(--tc-color-fg-muted);
      }
      .next {
        display: flex;
        align-items: baseline;
        gap: 0.6em;
        min-width: 0;
        font-size: var(--tc-type-title);
        line-height: var(--tc-leading-snug);
      }
      .next .when,
      .next .word {
        flex: none;
        color: var(--tc-color-fg-muted);
      }
      .next .what {
        font-weight: var(--tc-weight-strong);
        min-width: 0;
      }
      .stale {
        font-size: var(--tc-type-caption);
        color: var(--tc-color-fg-muted);
        margin-block-start: var(--tc-space-1);
      }

      .day {
        display: none;
        --row: calc((100cqh - 2 * var(--tc-gutter)) / max(var(--rows, 6), 5));
        min-width: 0;
        min-height: 0;
        margin: 0;
        padding: var(--tc-gutter) calc(var(--tc-gutter) * 0.5);
        list-style: none;
        background: var(--tc-color-surface);
        flex-direction: column;
        justify-content: center;
      }
      .row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--tc-space-3);
        height: min(var(--row), 15cqmin);
        padding-inline: calc(var(--tc-gutter) * 0.5);
        border-radius: var(--tc-radius-l);
        font-size: clamp(11px, min(calc(var(--row) * 0.42), 4.6cqmin), 84px);
        line-height: var(--tc-leading-snug);
        color: var(--tc-color-fg);
      }
      .row.heading {
        font-weight: var(--tc-weight-strong);
        color: var(--tc-color-accent);
      }
      .row .label {
        min-width: 0;
        font-weight: var(--tc-weight-strong);
      }
      .row .at {
        flex: none;
        color: var(--tc-color-fg-muted);
      }
      .row[data-state="ended"] {
        color: var(--tc-color-fg-subtle);
      }
      .row[data-state="ended"] .at {
        color: inherit;
      }
      .row[data-state="now"] {
        background: var(--tc-color-accent);
        color: var(--tc-color-on-accent);
      }
      .row[data-state="now"] .at {
        color: inherit;
      }

      /* Room for the day beside the period. */
      @container tc-widget (min-aspect-ratio: 5 / 4) and (min-width: 640px) and (min-height: 300px) {
        .bell[data-day] {
          grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
        }
        .bell[data-day] .day {
          display: flex;
        }
        .bell[data-day] .name {
          font-size: clamp(20px, min(10cqmin, 5cqw), 220px);
        }
        .bell[data-day]
          .now:is([data-phase="after"], [data-phase="closed"])
          .name {
          font-size: clamp(22px, min(15cqmin, 7.4cqw), 340px);
        }
        .bell[data-day] .left {
          font-size: clamp(30px, min(27cqmin, 13cqw), 620px);
        }
        .bell[data-day] .left.time {
          font-size: clamp(26px, min(19cqmin, 8.4cqw), 460px);
        }
      }
      /* Room for the day below it. */
      @container tc-widget (max-aspect-ratio: 4 / 5) and (min-height: 560px) {
        .bell[data-day] {
          grid-template-rows: minmax(0, 1.15fr) minmax(0, 1fr);
        }
        .bell[data-day] .day {
          display: flex;
          --row: calc((44cqh - 2 * var(--tc-gutter)) / max(var(--rows, 6), 5));
        }
      }
      @container tc-widget (max-aspect-ratio: 4 / 5) {
        .bell .left {
          font-size: clamp(30px, 26cqw, 620px);
        }
        .bell .left.time {
          font-size: clamp(26px, 16cqw, 460px);
        }
      }
      /* A strip: one line, with the progress along the bottom edge. */
      @container tc-widget (min-aspect-ratio: 3 / 1) and (max-height: 299px) {
        .now {
          display: grid;
          grid-template-columns: minmax(0, 1fr) auto;
          align-items: center;
          padding: 0 2.4cqw;
        }
        .meta,
        .status,
        .ends,
        .stale {
          display: none;
        }
        .hero {
          display: grid;
          grid-template-columns: minmax(0, auto) auto;
          align-items: baseline;
          justify-content: start;
          column-gap: 2.4cqw;
        }
        .bell .now[data-phase] .name,
        .bell[data-day] .now[data-phase] .name {
          -webkit-line-clamp: 1;
          font-size: clamp(16px, min(34cqh, 5cqw), 120px);
        }
        .bell .left,
        .bell[data-day] .left,
        .bell .left.time,
        .bell[data-day] .left.time {
          margin: 0;
          font-size: clamp(20px, min(52cqh, 7cqw), 160px);
        }
        .track {
          position: absolute;
          inset: auto 0 0 0;
          height: max(4px, 6cqh);
          margin: 0;
          border-radius: 0;
        }
        .fill {
          border-radius: 0;
        }
        .next {
          max-width: 38cqw;
          font-size: clamp(12px, min(22cqh, 2.8cqw), 64px);
        }
      }
      /* A small zone: the period and the time left. */
      @container tc-widget (max-height: 260px) and (max-aspect-ratio: 3 / 1) {
        .meta,
        .ends,
        .next,
        .stale {
          display: none;
        }
        .now {
          justify-content: center;
        }
        .name {
          -webkit-line-clamp: 1;
        }
      }
    `,
  ];

  private readonly ticks = new ClockController(this, {
    granularity: () => (this.countsSeconds() ? "second" : "minute"),
    nextBoundary: (now) =>
      this.data ? nextBell(this.data.periods, now) : null,
  });

  /** The school's day and clock, wherever the organization is. */
  private zone(): string {
    return this.data?.timeZone ?? this.context.timeZone;
  }

  private state(nowMs: number): BellState | null {
    return this.data ? bellState(this.data.periods, nowMs, this.zone()) : null;
  }

  private countsSeconds(): boolean {
    if (!this.context || !this.data || this.config?.countdown !== "seconds")
      return false;
    return this.state(this.context.clock.now())?.span != null;
  }

  protected override themeOverrides(config: BellScheduleConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  protected override presentationState() {
    if (this.empty === null && this.data) {
      const state = this.state(this.context.clock.now());
      if (state?.phase === "unknown" && !state.next)
        return { state: "empty", reason: "no_current" } as const;
    }
    return super.presentationState();
  }

  protected override renderEmpty(reason: string): TemplateResult {
    return emptyState({
      title: "Bell Schedule",
      ...(reason === "no_source"
        ? {}
        : { detail: "There is no schedule for today." }),
    });
  }

  private time(ms: number): string {
    const hourCycle: HourCycle =
      this.context.hourCycle === "h12" || this.context.hourCycle === "h23"
        ? this.context.hourCycle
        : "locale";
    return formatTime(ms, {
      locale: this.context.locale,
      timeZone: this.zone(),
      hourCycle,
    });
  }

  private weekday(ms: number): string {
    return formatDate(ms, {
      locale: this.context.locale,
      timeZone: this.zone(),
      style: "weekday",
    });
  }

  private renderCountdown(
    span: NonNullable<BellState["span"]>,
    nowMs: number,
    withTrack: boolean,
  ): TemplateResult {
    const value = countdownText(span.endMs - nowMs, this.config.countdown);
    const done = Math.min(
      1,
      Math.max(0, (nowMs - span.startMs) / (span.endMs - span.startMs)),
    );
    return html`<div class="left tc-numeric" role="timer">
        <span>${value}</span>${
          this.config.countdown === "minutes"
            ? html` <span class="unit"
                >${minuteUnit(this.context.locale)}</span
              >`
            : nothing
        }
      </div>
      ${
        withTrack
          ? html`<div class="track">
                <div
                  class="fill"
                  style=${cssProps({ width: `${(done * 100).toFixed(2)}%` })}
                ></div>
              </div>
              <div class="ends tc-numeric">
                <span>${this.time(span.startMs)}</span>
                <span>${this.time(span.endMs)}</span>
              </div>`
          : nothing
      }`;
  }

  private renderHero(state: BellState, nowMs: number): TemplateResult {
    const { config } = this;
    switch (state.phase) {
      case "period":
        return html`<div class="name">
            ${state.current.map((period) => period.name).join(" · ")}
          </div>
          ${this.renderCountdown(state.span!, nowMs, true)}`;
      case "passing":
        return html`<div class="status">${config.passingLabel}</div>
          <div class="name">${state.next!.name}</div>
          ${this.renderCountdown(state.span!, nowMs, true)}`;
      case "before":
        return html`<div class="status">${config.beforeLabel}</div>
          <div class="name">${state.next!.name}</div>
          ${
            state.span
              ? this.renderCountdown(state.span, nowMs, false)
              : html`<div class="left time tc-numeric">
                  ${this.time(state.next!.startMs)}
                </div>`
          }`;
      case "closed":
        return html`<div class="name">${state.current[0]!.name}</div>`;
      default:
        return html`<div class="name">${config.afterLabel}</div>`;
    }
  }

  private renderNext(state: BellState, nowMs: number): TemplateResult {
    const { next } = state;
    if (!next || state.phase === "passing" || state.phase === "before")
      return html`<div></div>`;
    const today =
      localDayKey(next.startMs, this.zone()) ===
      localDayKey(nowMs, this.zone());
    return html`<div class="next">
      <span class="word">${this.config.nextLabel}</span>
      ${
        today
          ? html`<span class="what tc-truncate">${next.name}</span>
              <span class="when tc-numeric">${this.time(next.startMs)}</span>`
          : html`<span class="what tc-truncate"
                >${this.weekday(next.startMs)}</span
              >
              <span class="when tc-numeric">${this.time(next.startMs)}</span>`
      }
    </div>`;
  }

  protected override renderContent(
    data: BellScheduleData | null,
  ): TemplateResult {
    if (!data) return html``;
    void this.ticks;
    const nowMs = this.context.clock.now();
    const state = this.state(nowMs)!;
    if (state.phase === "unknown" && !state.next)
      return this.renderEmpty("no_current");
    const stale =
      data.usingCachedData ||
      (data.staleAtMs !== null && nowMs >= data.staleAtMs);
    const listed = state.upcoming.length > 0 ? state.upcoming : state.today;
    const rows = this.config.showDay ? visibleRows(listed, nowMs) : [];
    const heading = state.upcoming[0]
      ? [this.weekday(state.upcoming[0].startMs), state.upcoming[0].dayType]
          .filter(Boolean)
          .join(" · ")
      : "";
    const dayType = state.today[0]?.dayType;
    return html`<div class="bell" ?data-day=${rows.length > 0}>
      <section class="now" data-phase=${state.phase}>
        <div class="meta">
          <span class="tc-truncate">${dayType || this.weekday(nowMs)}</span>
          <span class="clock tc-numeric">${this.time(nowMs)}</span>
        </div>
        <div class="hero">${this.renderHero(state, nowMs)}</div>
        <div>
          ${this.renderNext(state, nowMs)}
          ${
            stale
              ? html`<div class="stale" role="note">
                  The schedule may be out of date.
                </div>`
              : nothing
          }
        </div>
      </section>
      ${
        rows.length > 0
          ? html`<ol
              class="day"
              style=${cssProps({ "--rows": String(rows.length + (heading ? 1 : 0)) })}
            >
              ${
                heading
                  ? html`<li class="row heading">
                      <span class="tc-truncate">${heading}</span>
                    </li>`
                  : nothing
              }
              ${rows.map((period) => {
                const rowState =
                  period.endMs <= nowMs
                    ? "ended"
                    : period.startMs <= nowMs
                      ? "now"
                      : "later";
                return html`<li class="row" data-state=${rowState}>
                  <span class="label tc-truncate">${period.name}</span>
                  <span class="at tc-numeric"
                    >${this.time(period.startMs)}</span
                  >
                </li>`;
              })}
            </ol>`
          : nothing
      }
    </div>`;
  }
}
