/**
 * Departures: a live board of what leaves next from a stop.
 *
 * Minutes count down from the Widget clock between feed updates, so a Player
 * that loses its connection stays correct until the last known departure.
 * Delays and cancellations are always words as well as color.
 */
import { css, html, nothing, svg, type TemplateResult } from "lit";
import {
  ClockController,
  cssProps,
  emptyState,
  formatTime,
  TilecastWidgetElement,
  themeProperties,
  type HourCycle,
} from "@tilecast/widget-kit";
import {
  departuresAt,
  minutesUntil,
  nextChange,
  type Departure,
  type DeparturesConfig,
  type DeparturesData,
} from "./model.ts";

interface Words {
  readonly now: string;
  readonly cancelled: string;
  readonly late: (minutes: string) => string;
  readonly platform: (name: string) => string;
  readonly none: string;
  readonly unavailable: string;
}

const WORDS: Readonly<Record<string, Words>> = {
  en: {
    now: "Now",
    cancelled: "Cancelled",
    late: (minutes) => `${minutes} late`,
    platform: (name) => `Platform ${name}`,
    none: "No departures soon",
    unavailable: "Live departures are unavailable",
  },
  es: {
    now: "Ahora",
    cancelled: "Cancelado",
    late: (minutes) => `${minutes} de retraso`,
    platform: (name) => `Andén ${name}`,
    none: "No hay salidas próximas",
    unavailable: "Las salidas en vivo no están disponibles",
  },
  fr: {
    now: "À quai",
    cancelled: "Supprimé",
    late: (minutes) => `${minutes} de retard`,
    platform: (name) => `Quai ${name}`,
    none: "Aucun départ prochainement",
    unavailable: "Les départs en direct sont indisponibles",
  },
  pt: {
    now: "Agora",
    cancelled: "Cancelado",
    late: (minutes) => `${minutes} de atraso`,
    platform: (name) => `Plataforma ${name}`,
    none: "Nenhuma partida em breve",
    unavailable: "As partidas ao vivo estão indisponíveis",
  },
  nl: {
    now: "Nu",
    cancelled: "Rijdt niet",
    late: (minutes) => `${minutes} later`,
    platform: (name) => `Spoor ${name}`,
    none: "Binnenkort geen vertrektijden",
    unavailable: "Actuele vertrektijden zijn niet beschikbaar",
  },
  ru: {
    now: "Сейчас",
    cancelled: "Отменён",
    late: (minutes) => `Опоздание ${minutes}`,
    platform: (name) => `Платформа ${name}`,
    none: "Ближайших отправлений нет",
    unavailable: "Данные об отправлениях недоступны",
  },
  zh: {
    now: "即将发车",
    cancelled: "已取消",
    late: (minutes) => `晚点 ${minutes}`,
    platform: (name) => `${name} 站台`,
    none: "近期没有班次",
    unavailable: "实时班次暂不可用",
  },
  hi: {
    now: "अभी",
    cancelled: "रद्द",
    late: (minutes) => `${minutes} देरी`,
    platform: (name) => `प्लेटफ़ॉर्म ${name}`,
    none: "जल्द कोई प्रस्थान नहीं",
    unavailable: "लाइव प्रस्थान उपलब्ध नहीं हैं",
  },
  bn: {
    now: "এখন",
    cancelled: "বাতিল",
    late: (minutes) => `${minutes} দেরি`,
    platform: (name) => `প্ল্যাটফর্ম ${name}`,
    none: "শীঘ্রই কোনো যাত্রা নেই",
    unavailable: "লাইভ যাত্রার তথ্য পাওয়া যাচ্ছে না",
  },
};

const CYCLES: Record<DeparturesConfig["format"], HourCycle> = {
  locale: "locale",
  "12": "h12",
  "24": "h23",
};

/** Past an hour, a clock time is easier to use than a count of minutes. */
const LONGEST_COUNT = 60;

const ALERT_MARK = svg`<path d="M12 3.2 22 20.5H2Z" /><path d="M12 9.8v5M12 17.6v.1" />`;

export class TilecastDeparturesWidget extends TilecastWidgetElement<
  DeparturesConfig,
  DeparturesData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .page {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        padding: var(--tc-gutter);
        --head: clamp(13px, min(5.4cqh, 3.4cqw), 110px);
        --row: clamp(13px, min(31cqh / var(--rows), 3.8cqw), 130px);
      }
      .head {
        flex: none;
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 1em;
        padding-bottom: 0.55em;
        font-size: var(--head);
        font-weight: 650;
        line-height: 1.15;
        letter-spacing: calc(-0.02em * var(--tc-tracking-scale));
      }
      .head .clock {
        flex: none;
        margin-left: auto;
        font-weight: 500;
        color: var(--tc-color-fg-muted);
      }
      .rows {
        flex: 1;
        min-height: 0;
        display: flex;
        /* A row that does not fit whole wraps to a second, clipped column. */
        flex-flow: column wrap;
        align-content: flex-start;
        overflow: hidden;
      }
      .row {
        flex: none;
        width: 100%;
        height: max(100% / var(--rows), 2.05em);
        max-height: 4em;
        display: grid;
        grid-template-columns: var(--badge) minmax(0, 1fr) auto;
        align-items: center;
        gap: 0 0.8em;
        border-top: var(--tc-stroke) solid var(--tc-color-separator);
        font-size: var(--row);
        line-height: 1.15;
      }
      .route {
        min-width: 0;
        padding: 0.26em 0.4em;
        border-radius: 0.24em;
        background: var(--route-bg, var(--tc-color-accent));
        color: var(--route-fg, var(--tc-color-on-accent));
        font-size: 0.86em;
        font-weight: 700;
        text-align: center;
        letter-spacing: calc(-0.01em * var(--tc-tracking-scale));
      }
      .where {
        grid-column: 2;
        min-width: 0;
      }
      .to {
        font-weight: 600;
        letter-spacing: calc(-0.015em * var(--tc-tracking-scale));
      }
      .detail {
        margin-top: 0.15em;
        font-size: 0.58em;
        font-weight: 500;
        color: var(--tc-color-fg-muted);
      }
      .when {
        grid-column: 3;
        text-align: right;
        white-space: nowrap;
      }
      .count {
        font-weight: 650;
        letter-spacing: calc(-0.02em * var(--tc-tracking-scale));
      }
      .unit {
        margin-left: 0.22em;
        font-size: 0.58em;
        font-weight: 500;
        letter-spacing: 0;
        color: var(--tc-color-fg-muted);
      }
      .count.now {
        color: var(--tc-color-positive);
      }
      .late {
        color: var(--tc-color-warning);
      }
      .cancelled .to,
      .cancelled .count {
        color: var(--tc-color-fg-muted);
        text-decoration: line-through;
        text-decoration-thickness: 0.07em;
      }
      .cancelled .count {
        font-weight: 500;
      }
      .stopped {
        color: var(--tc-color-critical);
        font-weight: 650;
      }
      .alert {
        flex: none;
        display: flex;
        align-items: center;
        gap: 0.6em;
        margin-top: 0.7em;
        padding: 0.55em 0.75em;
        border-radius: var(--tc-radius-m);
        background: var(--tc-color-surface-raised);
        font-size: clamp(12px, min(3.4cqh, 2.2cqw), 72px);
        font-weight: 500;
        line-height: 1.25;
      }
      .alert svg {
        flex: none;
        width: 1.35em;
        height: 1.35em;
        fill: none;
        stroke: var(--tc-color-warning);
        stroke-width: 2;
        stroke-linecap: round;
        stroke-linejoin: round;
      }

      @container tc-widget (aspect-ratio < 1) {
        .page {
          --head: clamp(13px, min(3.4cqh, 6cqw), 110px);
          --row: clamp(13px, min(34cqh / var(--rows), 5.6cqw), 130px);
        }
        .to {
          display: -webkit-box;
          -webkit-box-orient: vertical;
          -webkit-line-clamp: 2;
          white-space: normal;
        }
        .alert {
          font-size: clamp(12px, min(2.4cqh, 3.8cqw), 72px);
        }
        .alert .tc-truncate {
          display: -webkit-box;
          -webkit-box-orient: vertical;
          -webkit-line-clamp: 2;
          white-space: normal;
        }
      }

      /* Strips: the next few side by side. */
      @container tc-widget (aspect-ratio > 3.4) {
        .page {
          flex-direction: row;
          align-items: center;
          gap: 3cqw;
          padding-block: 0;
          --row: clamp(13px, min(25cqh, 2.3cqw), 90px);
        }
        .head {
          max-width: 14cqw;
          padding: 0;
          font-size: clamp(12px, min(20cqh, 1.8cqw), 80px);
        }
        .head .clock,
        .alert {
          display: none;
        }
        .rows {
          height: 100%;
          flex-flow: row wrap;
          column-gap: 3cqw;
        }
        .row {
          flex: 1 1 32cqw;
          width: auto;
          height: 100%;
          max-height: none;
          gap: 0 0.6em;
          border-top: 0;
        }
        .where .detail {
          display: none;
        }
      }

      /* Small zones: the rows matter more than the title. */
      @container tc-widget (max-height: 300px) and (aspect-ratio < 3.4) {
        .head,
        .alert {
          display: none;
        }
        .row:first-child {
          border-top: 0;
        }
      }
    `,
  ];

  private readonly time = new ClockController(this, {
    granularity: () => "minute",
    nextBoundary: (now) =>
      this.data ? nextChange(this.data, this.config, now) : null,
  });

  protected override themeOverrides(config: DeparturesConfig) {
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

  private shown(): readonly Departure[] {
    return this.data ? departuresAt(this.data, this.config, this.time.now) : [];
  }

  protected override presentationState():
    { state: "ready" } | { state: "empty"; reason: string } {
    if (this.empty !== null) return { state: "empty", reason: this.empty };
    return this.shown().length > 0 || this.alert() !== ""
      ? { state: "ready" }
      : { state: "empty", reason: "no_departures" };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (reason === "source_unavailable") {
      return emptyState({ title: this.words.unavailable });
    }
    if (reason === "no_departures") {
      return emptyState({
        title: this.config.emptyText || this.words.none,
      });
    }
    return super.renderEmpty(reason);
  }

  private alert(): string {
    return this.config.showAlerts ? (this.data?.alerts[0] ?? "") : "";
  }

  private clockTime(epochMs: number): string {
    return formatTime(epochMs, {
      locale: this.context.locale,
      timeZone: this.context.timeZone,
      hourCycle: CYCLES[this.config.format],
    });
  }

  /** A count and its unit apart ("5" and "min"), for two type sizes. */
  private minuteParts(minutes: number): { value: string; unit: string } {
    const parts = new Intl.NumberFormat(this.context.locale, {
      style: "unit",
      unit: "minute",
      unitDisplay: "short",
    }).formatToParts(minutes);
    const pick = (unit: boolean) =>
      parts
        .filter(({ type }) => (type === "unit") === unit)
        .map(({ value }) => value)
        .join("")
        .trim();
    return { value: pick(false), unit: pick(true) };
  }

  protected override renderContent(): TemplateResult {
    const departures = this.shown();
    const alert = this.alert();
    if (departures.length === 0 && alert === "") {
      return this.renderEmpty("no_departures");
    }
    const title = this.config.heading || this.data!.stop;
    // Two departures should not become a poster: the board keeps its scale.
    const rows = Math.max(departures.length, 3);
    const widest = Math.max(
      2,
      ...departures.map(({ route }) => Array.from(route).length),
    );
    return html`<div
      class="page"
      style=${cssProps({
        "--rows": String(rows),
        "--badge": `${Math.min(widest, 7) * 0.56 + 0.9}em`,
      })}
    >
      ${
        title || this.config.showClock
          ? html`<div class="head">
              ${title ? html`<div class="tc-truncate">${title}</div>` : nothing}
              ${
                this.config.showClock
                  ? html`<div class="clock tc-numeric">
                      ${this.clockTime(this.time.now)}
                    </div>`
                  : nothing
              }
            </div>`
          : nothing
      }
      <div class="rows">
        ${
          departures.length > 0
            ? departures.map((departure) => this.renderRow(departure))
            : html`<div class="row">
                <div class="where tc-muted">
                  ${this.config.emptyText || this.words.none}
                </div>
              </div>`
        }
      </div>
      ${
        alert
          ? html`<div class="alert">
              <svg viewBox="0 0 24 24" aria-hidden="true">${ALERT_MARK}</svg>
              <div class="tc-truncate">${alert}</div>
            </div>`
          : nothing
      }
    </div>`;
  }

  private renderRow(departure: Departure): TemplateResult {
    const minutes = minutesUntil(departure.expected, this.time.now);
    const detail = [
      this.data!.stop === "" ? departure.stop : "",
      this.config.showPlatform && departure.platform
        ? this.words.platform(departure.platform)
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const colors = departure.color
      ? themeProperties({ ...this.context.theme, accent: departure.color })
      : null;
    return html`<div class="row ${departure.cancelled ? "cancelled" : ""}">
      ${
        departure.route
          ? html`<div
              class="route tc-truncate"
              style=${cssProps({
                "--route-bg": colors?.["--tc-color-accent"] ?? null,
                "--route-fg": colors?.["--tc-color-on-accent"] ?? null,
              })}
            >
              ${departure.route}
            </div>`
          : nothing
      }
      <div class="where">
        <div class="to tc-truncate">
          ${departure.destination || departure.route}
        </div>
        ${detail ? html`<div class="detail tc-truncate">${detail}</div>` : nothing}
      </div>
      <div class="when tc-numeric">${this.renderTime(departure, minutes)}</div>
    </div>`;
  }

  private renderTime(departure: Departure, minutes: number): TemplateResult {
    const clock = this.clockTime(departure.expected);
    const counts =
      this.config.timeStyle !== "time" &&
      minutes < LONGEST_COUNT &&
      !departure.cancelled;
    const parts = this.minuteParts(minutes);
    const late = this.minuteParts(departure.delay);
    const note = departure.cancelled
      ? html`<div class="detail stopped">${this.words.cancelled}</div>`
      : departure.delay > 0
        ? html`<div class="detail late">
            ${this.words.late(`${late.value} ${late.unit}`)}
          </div>`
        : counts && this.config.timeStyle === "both"
          ? html`<div class="detail">${clock}</div>`
          : nothing;
    const main = !counts
      ? html`<div class="count">${clock}</div>`
      : minutes === 0
        ? html`<div class="count now">${this.words.now}</div>`
        : html`<div class="count">
            ${parts.value}<span class="unit">${parts.unit}</span>
          </div>`;
    return html`${main}${note}`;
  }
}
