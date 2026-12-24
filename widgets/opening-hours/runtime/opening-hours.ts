/**
 * Opening Hours: open or closed right now, and the hours of the week.
 *
 * The week lists the coming occurrence of each weekday, so a holiday this
 * week replaces the usual hours on its own row. The state follows the Widget
 * clock and needs no new data to change.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import {
  addDays,
  ClockController,
  cssProps,
  dayKeyToUtc,
  firstWeekday,
  formatDate,
  formatTime,
  localDayKey,
  minutesOfDay,
  startOfWeek,
  TilecastWidgetElement,
  type HourCycle,
} from "@tilecast/widget-kit";
import {
  hoursOn,
  openStateAt,
  specialDaysAfter,
  type DayHours,
  type Moment,
  type OpeningHoursConfig,
  type OpeningHoursData,
} from "./model.ts";

interface Words {
  readonly open: string;
  readonly closed: string;
  readonly closing: string;
  readonly until: (time: string) => string;
  readonly opens: (time: string) => string;
  readonly opensOn: (day: string, time: string) => string;
  readonly allDay: string;
  readonly tomorrow: string;
}

const WORDS: Readonly<Record<string, Words>> = {
  en: {
    open: "Open",
    closed: "Closed",
    closing: "Closing soon",
    until: (time) => `Until ${time}`,
    opens: (time) => `Opens at ${time}`,
    opensOn: (day, time) => `Opens ${day} at ${time}`,
    allDay: "Open 24 hours",
    tomorrow: "tomorrow",
  },
  es: {
    open: "Abierto",
    closed: "Cerrado",
    closing: "Cierra pronto",
    until: (time) => `Hasta las ${time}`,
    opens: (time) => `Abre a las ${time}`,
    opensOn: (day, time) => `Abre ${day} a las ${time}`,
    allDay: "Abierto 24 horas",
    tomorrow: "mañana",
  },
  fr: {
    open: "Ouvert",
    closed: "Fermé",
    closing: "Ferme bientôt",
    until: (time) => `Jusqu’à ${time}`,
    opens: (time) => `Ouvre à ${time}`,
    opensOn: (day, time) => `Ouvre ${day} à ${time}`,
    allDay: "Ouvert 24 h/24",
    tomorrow: "demain",
  },
  pt: {
    open: "Aberto",
    closed: "Fechado",
    closing: "Fecha em breve",
    until: (time) => `Até ${time}`,
    opens: (time) => `Abre às ${time}`,
    opensOn: (day, time) => `Abre ${day} às ${time}`,
    allDay: "Aberto 24 horas",
    tomorrow: "amanhã",
  },
  nl: {
    open: "Open",
    closed: "Gesloten",
    closing: "Sluit binnenkort",
    until: (time) => `Tot ${time}`,
    opens: (time) => `Opent om ${time}`,
    opensOn: (day, time) => `Opent ${day} om ${time}`,
    allDay: "24 uur open",
    tomorrow: "morgen",
  },
  ru: {
    open: "Открыто",
    closed: "Закрыто",
    closing: "Скоро закроется",
    until: (time) => `До ${time}`,
    opens: (time) => `Откроется в ${time}`,
    // A weekday would need another case after "в", so it stands on its own.
    opensOn: (day, time) => `Откроется: ${day}, ${time}`,
    allDay: "Круглосуточно",
    tomorrow: "завтра",
  },
  zh: {
    open: "营业中",
    closed: "已关闭",
    closing: "即将关闭",
    until: (time) => `营业至 ${time}`,
    opens: (time) => `${time} 开门`,
    opensOn: (day, time) => `${day} ${time} 开门`,
    allDay: "24 小时营业",
    tomorrow: "明天",
  },
  hi: {
    open: "खुला है",
    closed: "बंद है",
    closing: "जल्द बंद होगा",
    until: (time) => `${time} तक`,
    opens: (time) => `${time} बजे खुलेगा`,
    opensOn: (day, time) => `${day} ${time} बजे खुलेगा`,
    allDay: "24 घंटे खुला",
    tomorrow: "कल",
  },
  bn: {
    open: "খোলা",
    closed: "বন্ধ",
    closing: "শীঘ্রই বন্ধ হবে",
    until: (time) => `${time} পর্যন্ত`,
    opens: (time) => `${time} টায় খুলবে`,
    opensOn: (day, time) => `${day} ${time} টায় খুলবে`,
    allDay: "২৪ ঘণ্টা খোলা",
    tomorrow: "আগামীকাল",
  },
};

const CYCLES: Record<OpeningHoursConfig["format"], HourCycle> = {
  locale: "locale",
  "12": "h12",
  "24": "h23",
};

/** The last minutes before closing get their own state. */
const CLOSING_SOON = 30;
const MAXIMUM_SPECIAL_DAYS = 3;

export class TilecastOpeningHoursWidget extends TilecastWidgetElement<
  OpeningHoursConfig,
  OpeningHoursData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .page {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        gap: min(6cqw, 9cqh);
        padding: var(--tc-gutter);
        --state: clamp(24px, min(17cqh, 8.4cqw), 320px);
        --row: clamp(12px, min(84cqh / var(--ems), 2.5cqw), 96px);
      }
      .now {
        flex: 1;
        min-width: 0;
      }
      .heading {
        margin-bottom: 0.7em;
        font-size: clamp(13px, min(4.6cqh, 2.6cqw), 100px);
        font-weight: 600;
        line-height: 1.2;
        letter-spacing: calc(-0.015em * var(--tc-tracking-scale));
        color: var(--tc-color-fg-muted);
      }
      .state {
        display: flex;
        align-items: baseline;
        gap: 0.26em;
        font-size: var(--state);
        font-weight: 650;
        line-height: 1.02;
        letter-spacing: calc(-0.04em * var(--tc-tracking-scale));
      }
      /* A longer phrase keeps to its lines instead of its size. */
      .state.long {
        font-size: calc(var(--state) * 0.64);
      }
      .dot {
        flex: none;
        width: 0.34em;
        height: 0.34em;
        border-radius: 50%;
        background: var(--tone);
      }
      .state.closed .dot {
        background: none;
        border: 0.075em solid var(--tone);
      }
      .open {
        --tone: var(--tc-color-positive);
      }
      .soon {
        --tone: var(--tc-color-warning);
      }
      .closed {
        --tone: var(--tc-color-critical);
      }
      .until {
        margin-top: 0.4em;
        font-size: calc(var(--state) * 0.32);
        font-weight: 500;
        line-height: 1.2;
        letter-spacing: calc(-0.01em * var(--tc-tracking-scale));
      }
      .why {
        margin-top: 0.4em;
        font-size: calc(var(--state) * 0.24);
        line-height: 1.3;
        color: var(--tc-color-fg-muted);
      }
      .days {
        flex: 1.15;
        min-width: 0;
        max-height: 100%;
        overflow: hidden;
      }
      .alone .days {
        flex: 1;
        max-width: 60em;
        margin: 0 auto;
      }
      .day {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: baseline;
        gap: 0 1.4em;
        padding: 0.5em 0.8em;
        border-radius: var(--tc-radius-m);
        font-size: var(--row);
        line-height: 1.25;
      }
      .day .name {
        font-weight: 550;
      }
      .day .hours {
        text-align: right;
        white-space: nowrap;
      }
      .day .none {
        color: var(--tc-color-fg-muted);
      }
      .day .about {
        grid-column: 1 / -1;
        font-size: 0.74em;
        color: var(--tc-color-accent);
        font-weight: 550;
      }
      .day.today {
        background: var(--tc-color-surface-raised);
      }
      .day.today .name,
      .day.today .hours {
        font-weight: 700;
      }
      .special {
        margin-top: 0.4em;
        padding-top: 0.4em;
        border-top: var(--tc-stroke) solid var(--tc-color-separator);
      }

      @container tc-widget (aspect-ratio < 1.15) {
        .page {
          flex-direction: column;
          align-items: stretch;
          justify-content: center;
          gap: 4.5cqh;
          --state: clamp(24px, min(10cqh, 15cqw), 320px);
          --row: clamp(12px, min(56cqh / var(--ems), 4.4cqw), 96px);
        }
        .now,
        .days,
        .alone .days {
          flex: none;
        }
        .days {
          width: 100%;
        }
        .heading {
          font-size: clamp(13px, min(3.2cqh, 5.4cqw), 100px);
        }
      }

      /* Strips and small zones: the state, with today's hours. */
      @container tc-widget (aspect-ratio > 3.4) {
        .page {
          --state: clamp(18px, min(44cqh, 5cqw), 200px);
        }
        .now {
          display: flex;
          align-items: baseline;
          gap: 2.4cqw;
        }
        .heading {
          max-width: 28cqw;
          margin: 0;
          font-size: clamp(12px, min(24cqh, 2.2cqw), 90px);
        }
        .until,
        .why {
          margin: 0;
          font-size: clamp(12px, min(24cqh, 2.2cqw), 90px);
        }
        .page:not(.alone) .days,
        .alone .day:not(.today) {
          display: none;
        }
      }
      @container tc-widget (max-height: 300px) and (aspect-ratio < 3.4) {
        .page {
          --state: clamp(22px, min(24cqh, 13cqw), 120px);
        }
        .page:not(.alone) .days {
          display: none;
        }
      }
    `,
  ];

  private readonly time = new ClockController(this, {
    granularity: () => "minute",
  });

  protected override themeOverrides(config: OpeningHoursConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  private get words(): Words {
    const language = this.context.locale.toLowerCase().split(/[-_]/u, 1)[0]!;
    return WORDS[language] ?? WORDS["en"]!;
  }

  private clockTime(minutes: number): string {
    // A wall-clock time has no date, so any UTC day formats it.
    return formatTime(Date.UTC(2001, 0, 1, 0, minutes), {
      locale: this.context.locale,
      timeZone: "UTC",
      hourCycle: CYCLES[this.config.format],
    });
  }

  private weekday(key: string): string {
    return new Intl.DateTimeFormat(this.context.locale, {
      weekday: "long",
      timeZone: "UTC",
    }).format(dayKeyToUtc(key));
  }

  private opensText({ key, minutes }: Moment, today: string): string {
    const time = this.clockTime(minutes);
    if (key === today) return this.words.opens(time);
    return this.words.opensOn(
      key === addDays(today, 1) ? this.words.tomorrow : this.weekday(key),
      time,
    );
  }

  protected override renderContent(data: OpeningHoursData | null) {
    if (!data) return html``;
    const now = this.time.now;
    const today = localDayKey(now, this.context.timeZone);
    const start = startOfWeek(today, firstWeekday(this.context.locale));
    const week = Array.from({ length: 7 }, (_, index) => {
      const key = addDays(start, index);
      return hoursOn(data.rules, key < today ? addDays(key, 7) : key);
    });
    const special = specialDaysAfter(
      data.rules,
      today,
      this.config.specialDaysAhead,
    ).slice(0, MAXIMUM_SPECIAL_DAYS);
    // The height of the whole list in its own type size, so every row fits.
    const ems = [...week, ...special].reduce(
      (sum, day) =>
        sum +
        1 +
        1.25 * Math.max(1, day.periods.length) +
        (day.special && day.note ? 0.93 : 0),
      (special.length > 0 ? 0.9 : 0) +
        (this.config.heading && !this.config.showStatus ? 4 : 0),
    );
    return html`<div
      class="page ${this.config.showStatus ? "" : "alone"}"
      style=${cssProps({
        "--ems": ems.toFixed(2),
      })}
    >
      ${
        this.config.showStatus
          ? this.renderNow(
              data,
              today,
              minutesOfDay(now, this.context.timeZone),
            )
          : nothing
      }
      <div class="days">
        ${
          this.config.heading && !this.config.showStatus
            ? html`<div class="heading">${this.config.heading}</div>`
            : nothing
        }
        ${week.map((day) =>
          this.renderDay(day, this.weekday(day.key), day.key === today),
        )}
        ${
          special.length > 0
            ? html`<div class="special">
                ${special.map((day) =>
                  this.renderDay(
                    day,
                    formatDate(dayKeyToUtc(day.key), {
                      locale: this.context.locale,
                      timeZone: "UTC",
                      style: "short",
                    }),
                    false,
                  ),
                )}
              </div>`
            : nothing
        }
      </div>
    </div>`;
  }

  private renderNow(
    data: OpeningHoursData,
    today: string,
    minutes: number,
  ): TemplateResult {
    const state = openStateAt(data.rules, today, minutes);
    const { note, text } = hoursOn(data.rules, today);
    const soon = state.open && state.left <= CLOSING_SOON;
    const title = !state.open
      ? this.words.closed
      : soon
        ? this.words.closing
        : state.until === null
          ? this.words.allDay
          : this.words.open;
    const detail = state.open
      ? state.until && this.words.until(this.clockTime(state.until.minutes))
      : text || (state.opens && this.opensText(state.opens, today));
    return html`<div class="now">
      ${
        this.config.heading
          ? html`<div class="heading tc-truncate">${this.config.heading}</div>`
          : nothing
      }
      <div
        class="state ${state.open ? (soon ? "soon" : "open") : "closed"} ${
          Array.from(title).length > 8 ? "long" : ""
        }"
      >
        <span class="dot"></span><span>${title}</span>
      </div>
      ${detail ? html`<div class="until tc-numeric">${detail}</div>` : nothing}
      ${note ? html`<div class="why">${note}</div>` : nothing}
    </div>`;
  }

  private renderDay(
    day: DayHours,
    name: string,
    today: boolean,
  ): TemplateResult {
    const lines = day.periods.map(({ start, end }) =>
      end - start === 1440
        ? this.words.allDay
        : `${this.clockTime(start)} – ${this.clockTime(end)}`,
    );
    return html`<div class="day ${today ? "today" : ""}">
      <div class="name tc-truncate">${name}</div>
      <div class="hours tc-numeric ${lines.length === 0 ? "none" : ""}">
        ${
          lines.length > 0
            ? lines.map((line) => html`<div>${line}</div>`)
            : day.text || this.words.closed
        }
      </div>
      ${
        day.special && day.note
          ? html`<div class="about tc-truncate">${day.note}</div>`
          : nothing
      }
    </div>`;
  }
}
