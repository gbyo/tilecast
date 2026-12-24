/**
 * Celebrations: birthdays, work anniversaries and new people.
 *
 * People celebrated today fill the Widget; the ones coming up are a list
 * beside or below them. Yearly dates repeat from the Widget clock, so the
 * screen changes at local midnight without new data.
 */
import { css, html, nothing, svg, type TemplateResult } from "lit";
import {
  ClockController,
  cssProps,
  dayKeyToUtc,
  emptyState,
  FitController,
  formatDate,
  localDayKey,
  TilecastWidgetElement,
} from "@tilecast/widget-kit";
import {
  celebrationsAt,
  type Celebration,
  type CelebrationKind,
  type CelebrationsConfig,
  type CelebrationsData,
} from "./model.ts";

type Words = Readonly<Record<Exclude<CelebrationKind, "other">, string>>;
const WORDS: Readonly<Record<string, Words>> = {
  en: {
    birthday: "Happy birthday",
    anniversary: "Work anniversary",
    welcome: "Welcome",
  },
  es: {
    birthday: "Feliz cumpleaños",
    anniversary: "Aniversario laboral",
    welcome: "Te damos la bienvenida",
  },
  fr: {
    birthday: "Joyeux anniversaire",
    anniversary: "Anniversaire professionnel",
    welcome: "Bienvenue",
  },
  pt: {
    birthday: "Feliz aniversário",
    anniversary: "Aniversário de trabalho",
    welcome: "Boas-vindas",
  },
  nl: {
    birthday: "Gefeliciteerd",
    anniversary: "Werkjubileum",
    welcome: "Welkom",
  },
  ru: {
    birthday: "С днём рождения",
    anniversary: "Годовщина работы",
    welcome: "Добро пожаловать",
  },
  zh: { birthday: "生日快乐", anniversary: "入职周年", welcome: "欢迎加入" },
  hi: {
    birthday: "जन्मदिन मुबारक",
    anniversary: "कार्य वर्षगांठ",
    welcome: "स्वागत है",
  },
  bn: {
    birthday: "শুভ জন্মদিন",
    anniversary: "কর্মবার্ষিকী",
    welcome: "স্বাগতম",
  },
};

const MARKS: Record<CelebrationKind, TemplateResult> = {
  birthday: svg`<path d="M4 20.5h16v-6.8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2ZM4 16.2c1.3 1.3 2.7 1.3 4 0s2.7-1.3 4 0 2.7 1.3 4 0 2.7-1.3 4 0M12 11.7V8M12 5.4c-1.1-.9-1-1.9 0-3 1 1.1 1.1 2.1 0 3Z" />`,
  anniversary: svg`<circle cx="12" cy="8.8" r="5.6" /><path d="m8.6 13.4-1.5 7.8 4.9-2.8 4.9 2.8-1.5-7.8M12 6.4v4.8" />`,
  welcome: svg`<circle cx="9.5" cy="8" r="4" /><path d="M2.5 20.5a7 7 0 0 1 14 0M19 7.5v6M16 10.5h6" />`,
  other: svg`<path d="m12 3 2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9l-5.4 2.9 1.1-6.1-4.5-4.3 6.1-.8Z" />`,
};

const mark = (kind: CelebrationKind) =>
  html`<svg class="mark" viewBox="0 0 24 24" aria-hidden="true">
    ${MARKS[kind]}
  </svg>`;

/** "5 years" in the screen's language. */
function yearsLabel(years: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "year",
    unitDisplay: "long",
  }).format(years);
}

/** At most this many people share today's space. */
const MAXIMUM_TODAY = 6;

export class TilecastCelebrationsWidget extends TilecastWidgetElement<
  CelebrationsConfig,
  CelebrationsData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .page {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        gap: min(3.4cqh, 3cqw);
        padding: var(--tc-gutter);
        --name: clamp(18px, min(14cqh, 7cqw), 260px);
        --row: clamp(12px, min(4.2cqh, 2.4cqw), 84px);
      }
      .heading {
        flex: none;
        font-size: clamp(13px, min(5cqh, 3.4cqw), 110px);
        font-weight: 650;
        line-height: 1.15;
        letter-spacing: calc(-0.02em * var(--tc-tracking-scale));
      }
      .body {
        flex: 1;
        min-height: 0;
        display: flex;
        gap: min(5cqw, 7cqh);
      }
      .today {
        flex: 1.7;
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        display: grid;
        align-content: center;
        gap: calc(var(--tc-fit, 1) * var(--name) * var(--share) * 0.6)
          min(4cqw, 5cqh);
        grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
      }
      .person {
        display: flex;
        align-items: center;
        gap: 0.42em;
        min-width: 0;
        font-size: calc(var(--tc-fit, 1) * var(--name) * var(--share));
      }
      .disc {
        flex: none;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 1.75em;
        height: 1.75em;
        border-radius: 50%;
        background: var(--tc-color-accent);
        color: var(--tc-color-on-accent);
      }
      .mark {
        flex: none;
        width: 0.95em;
        height: 0.95em;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .photo {
        position: relative;
        width: 2.1em;
        height: 2.1em;
        background: var(--tc-color-surface-raised);
      }
      .photo img {
        width: 100%;
        height: 100%;
        border-radius: 50%;
        object-fit: cover;
        /* Faces sit above the middle of most photos. */
        object-position: 50% 30%;
      }
      .badge {
        position: absolute;
        right: -0.04em;
        bottom: -0.04em;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 0.72em;
        height: 0.72em;
        border: 0.06em solid var(--tc-color-bg);
        border-radius: 50%;
        background: var(--tc-color-accent);
        color: var(--tc-color-on-accent);
      }
      .badge .mark {
        width: 0.42em;
        height: 0.42em;
        stroke-width: 2.2;
      }
      .words {
        min-width: 0;
      }
      .kind {
        font-size: calc(0.24em + 0.1em / var(--share));
        font-weight: 600;
        line-height: 1.3;
        color: var(--tc-color-accent);
      }
      .name {
        font-weight: 650;
        line-height: 1.06;
        letter-spacing: calc(-0.03em * var(--tc-tracking-scale));
        overflow-wrap: break-word;
      }
      .note {
        margin-top: 0.35em;
        font-size: calc(0.22em + 0.1em / var(--share));
        line-height: 1.3;
        color: var(--tc-color-fg-muted);
      }

      .next {
        flex: 1;
        min-width: 0;
        min-height: 0;
        display: flex;
        /* A row that does not fit whole wraps to a second, clipped column. */
        flex-flow: column wrap;
        align-content: flex-start;
        justify-content: center;
        overflow: hidden;
      }
      .row {
        flex: none;
        width: 100%;
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 0 0.7em;
        padding: 0.62em 0;
        border-top: var(--tc-stroke) solid var(--tc-color-separator);
        font-size: var(--row);
        line-height: 1.25;
      }
      .row:first-child {
        border-top-color: transparent;
      }
      .row .mark {
        width: 1.3em;
        height: 1.3em;
        color: var(--tc-color-accent);
      }
      .row .who {
        font-weight: 600;
      }
      .row .what {
        grid-column: 2;
        font-size: 0.78em;
        color: var(--tc-color-fg-muted);
      }
      .row .mark,
      .row .when {
        grid-row: 1 / span 2;
      }
      .row .when {
        grid-column: 3;
        color: var(--tc-color-fg-muted);
        font-weight: 500;
      }

      /* Nobody today: the list has the whole Widget. */
      .only .next {
        --row: clamp(13px, min(6cqh, 3.4cqw), 110px);
      }

      /* Tall boxes: today above, the list below. */
      @container tc-widget (aspect-ratio < 1) {
        .page {
          --name: clamp(18px, min(9cqh, 12cqw), 260px);
          --row: clamp(12px, min(2.6cqh, 4.4cqw), 84px);
        }
        .heading {
          font-size: clamp(13px, min(3.4cqh, 6cqw), 110px);
        }
        .body {
          flex-direction: column;
        }
        .today {
          flex: 1.2;
          grid-template-columns: minmax(0, 1fr);
        }
        .next {
          justify-content: flex-start;
        }
        .only .next {
          --row: clamp(13px, min(3.2cqh, 5cqw), 110px);
        }
      }

      /* Strips: today's people in a line, or the next few. */
      @container tc-widget (aspect-ratio > 3.4) {
        .page {
          flex-direction: row;
          align-items: center;
          gap: 4cqw;
          --name: clamp(16px, min(34cqh, 4cqw), 160px);
          --row: clamp(12px, min(20cqh, 1.8cqw), 70px);
        }
        .heading {
          max-width: 24cqw;
          font-size: clamp(12px, min(20cqh, 1.9cqw), 80px);
        }
        .only .next {
          --row: clamp(12px, min(20cqh, 1.8cqw), 70px);
        }
        .body {
          align-self: stretch;
        }
        .today {
          grid-template-columns: repeat(var(--people), minmax(0, 1fr));
        }
        .today + .next {
          display: none;
        }
        .next {
          flex-flow: row wrap;
          align-content: flex-start;
          justify-content: flex-start;
          column-gap: 3cqw;
          height: 100%;
        }
        .row {
          flex: 1 1 20cqw;
          width: auto;
          height: 100%;
          align-content: center;
          padding: 0;
          border-top: 0;
        }
      }

      /* Small zones: today only, when there is someone. */
      @container tc-widget (max-height: 300px) and (aspect-ratio < 3.4) {
        .heading,
        .today + .next {
          display: none;
        }
      }
    `,
  ];

  /** Photos that did not load; their people get the icon instead. */
  private readonly broken = new Set<string>();
  private readonly time = new ClockController(this, {
    granularity: () => "minute",
    key: (now) => localDayKey(now, this.context.timeZone),
  });
  private readonly fitter = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".today"),
    minimum: 0.35,
  });

  protected override themeOverrides(config: CelebrationsConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  private celebrations(): readonly Celebration[] {
    return celebrationsAt(this.data?.records ?? [], {
      nowMs: this.time.now,
      timeZone: this.context.timeZone,
      daysAhead: this.config.daysAhead,
      showYears: this.config.showYears,
    });
  }

  protected override presentationState():
    { state: "ready" } | { state: "empty"; reason: string } {
    if (this.empty !== null) return { state: "empty", reason: this.empty };
    return this.celebrations().length > 0
      ? { state: "ready" }
      : { state: "empty", reason: "nobody_in_range" };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    return this.config.emptyText
      ? emptyState({ title: this.config.emptyText })
      : super.renderEmpty(reason);
  }

  private kindLabel({ kind, type }: Celebration): string {
    if (kind === "other") return type;
    const language = this.context.locale.toLowerCase().split(/[-_]/u, 1)[0]!;
    return (WORDS[language] ?? WORDS["en"]!)[kind];
  }

  protected override renderContent(): TemplateResult {
    const all = this.celebrations();
    if (all.length === 0) return this.renderEmpty("nobody_in_range");
    const today = all.filter((entry) => entry.today).slice(0, MAXIMUM_TODAY);
    const next = all.filter((entry) => !entry.today).slice(0, 12);
    const count = today.length;
    const columns = count > 3 ? 2 : 1;
    const share = count === 1 ? 1 : count === 2 ? 0.78 : 0.56;
    return html`<div class="page">
      ${
        this.config.heading
          ? html`<div class="heading tc-truncate">${this.config.heading}</div>`
          : nothing
      }
      <div class="body ${count === 0 ? "only" : ""}">
        ${
          count > 0
            ? html`<div
                class="today"
                style=${cssProps({
                  "--cols": String(columns),
                  "--people": String(Math.min(count, 3)),
                  "--share": String(share),
                })}
              >
                ${today.map((entry) => this.renderPerson(entry))}
              </div>`
            : nothing
        }
        ${
          next.length > 0
            ? html`<div class="next">
                ${next.map((entry) => this.renderNext(entry))}
              </div>`
            : nothing
        }
      </div>
    </div>`;
  }

  private detail(entry: Celebration): string {
    return [
      entry.years === null ? "" : yearsLabel(entry.years, this.context.locale),
      entry.note,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  /** The photo with the occasion as a badge, or the occasion alone. */
  private renderFace(entry: Celebration): TemplateResult {
    return entry.photo && !this.broken.has(entry.photo)
      ? html`<div class="disc photo">
          <img
            src=${entry.photo}
            alt=""
            decoding="async"
            @error=${() => {
              this.broken.add(entry.photo);
              this.requestUpdate();
            }}
          />
          <div class="badge">${mark(entry.kind)}</div>
        </div>`
      : html`<div class="disc">${mark(entry.kind)}</div>`;
  }

  private renderPerson(entry: Celebration): TemplateResult {
    const detail = this.detail(entry);
    return html`<div class="person">
      ${this.renderFace(entry)}
      <div class="words">
        <div class="kind">${this.kindLabel(entry)}</div>
        <div class="name">${entry.name}</div>
        ${detail ? html`<div class="note">${detail}</div>` : nothing}
      </div>
    </div>`;
  }

  private renderNext(entry: Celebration): TemplateResult {
    const detail = this.detail(entry);
    return html`<div class="row">
      ${mark(entry.kind)}
      <div class="who tc-truncate">${entry.name}</div>
      <div class="when tc-numeric">
        ${formatDate(dayKeyToUtc(entry.day), {
          locale: this.context.locale,
          timeZone: "UTC",
          style: "short",
        })}
      </div>
      <div class="what tc-truncate">${detail || this.kindLabel(entry)}</div>
    </div>`;
  }
}
