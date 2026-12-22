/**
 * Word clock: a grid of letters that lights the time as a sentence.
 *
 * The sentence moves in steps of five minutes; a row of four dots counts the
 * minutes between. A strip has no room for a grid, so it shows the sentence.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import {
  parseHexColor,
  validTimeZone,
  type ConfigResult,
} from "@tilecast/widget-sdk";
import {
  ClockController,
  cssProps,
  optionalBoolean,
  TilecastWidgetElement,
  timeParts,
  parseFontId,
} from "@tilecast/widget-kit";
import {
  grid,
  LANGUAGES,
  litLetters,
  phrase,
  sentence,
  type ClockLanguage,
} from "./grids.ts";

export interface WordClockConfig {
  /** Null follows the screen's locale. */
  readonly language: ClockLanguage | null;
  /** Null follows the screen's time zone. */
  readonly timeZone: string | null;
  readonly showMinutes: boolean;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
  readonly accent: string | null;
}

export function parseWordClockConfig(
  value: unknown,
): ConfigResult<WordClockConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const language = raw["language"] ?? "auto";
  if (language !== "auto" && !LANGUAGES.includes(language as ClockLanguage)) {
    return { ok: false, problem: "language must be auto, en, es, or fr" };
  }
  const zone = raw["timezone"] ?? "";
  if (zone !== "" && validTimeZone(zone) === null) {
    return { ok: false, problem: "timezone is not a known time zone" };
  }
  const showMinutes = optionalBoolean(raw["showMinutes"], true);
  if (showMinutes === null) {
    return { ok: false, problem: "showMinutes must be a boolean" };
  }
  return {
    ok: true,
    config: {
      language: language === "auto" ? null : (language as ClockLanguage),
      timeZone: zone === "" ? null : (zone as string),
      showMinutes,
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

export class TilecastWordClockWidget extends TilecastWidgetElement<
  WordClockConfig,
  object
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .clock {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: calc(var(--cell) * 0.45);
        padding: var(--tc-gutter);
        /* The largest cell that fits the rows and the columns. */
        --cell: min(
          calc(84cqh / (var(--rows) + 0.7)),
          calc(88cqw / var(--cols))
        );
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(var(--cols), var(--cell));
        grid-auto-rows: var(--cell);
        font-size: calc(var(--cell) * 0.64);
        font-weight: 500;
        line-height: 1;
      }
      .letter {
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--tc-color-separator);
        transition: color var(--tc-duration-slow) var(--tc-ease);
      }
      .letter.lit {
        font-weight: 700;
        color: var(--tc-color-accent);
      }
      .minutes {
        display: flex;
        gap: calc(var(--cell) * 0.4);
      }
      .minute {
        width: calc(var(--cell) * 0.14);
        height: calc(var(--cell) * 0.14);
        border-radius: 50%;
        background: var(--tc-color-separator);
      }
      .minute.lit {
        background: var(--tc-color-accent);
      }
      .sentence {
        display: none;
        font-size: clamp(16px, min(44cqh, 5cqw), 260px);
        font-weight: 650;
        line-height: 1.1;
        letter-spacing: calc(-0.02em * var(--tc-tracking-scale));
        text-align: center;
      }

      /* Tall boxes: taller cells use the height the columns leave free. */
      @container tc-widget (aspect-ratio < 0.7) {
        .grid {
          grid-auto-rows: calc(var(--cell) * 1.3);
          font-size: calc(var(--cell) * 0.74);
        }
      }

      @container tc-widget (aspect-ratio > 2.4) or (max-height: 150px) {
        .grid,
        .minutes {
          display: none;
        }
        .sentence {
          display: block;
        }
      }
    `,
  ];

  private readonly time = new ClockController(this, {
    granularity: () => "minute",
  });

  protected override themeOverrides(config: WordClockConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      // Lit letters use the text color until the author picks an accent.
      accent:
        config.accent ?? config.foreground ?? this.context.theme.foreground,
    };
  }

  private language(): ClockLanguage {
    const language = this.context.locale.toLowerCase().split(/[-_]/u, 1)[0];
    return (
      this.config.language ??
      LANGUAGES.find((candidate) => candidate === language) ??
      "en"
    );
  }

  protected override renderContent(): TemplateResult {
    const language = this.language();
    const { hours, minutes } = timeParts(this.time.now, {
      locale: "en-US",
      timeZone: this.config.timeZone ?? this.context.timeZone,
      hourCycle: "h23",
    }).clock;
    const words = phrase(language, hours, minutes);
    const lit = litLetters(language, words) ?? new Set<number>();
    const { rows, columns } = grid(language);
    const spoken = sentence(language, words);
    return html`<div
      class="clock"
      role="img"
      aria-label=${spoken}
      style=${cssProps({
        "--rows": String(rows.length),
        "--cols": String(columns),
      })}
    >
      <div class="grid" aria-hidden="true">
        ${rows.map((row, rowIndex) =>
          Array.from(row).map(
            (letter, column) =>
              html`<span
                class="letter ${lit.has(rowIndex * columns + column) ? "lit" : ""}"
                >${letter}</span
              >`,
          ),
        )}
      </div>
      ${
        this.config.showMinutes
          ? html`<div class="minutes" aria-hidden="true">
              ${[1, 2, 3, 4].map(
                (dot) =>
                  html`<i
                    class="minute ${minutes % 5 >= dot ? "lit" : ""}"
                  ></i>`,
              )}
            </div>`
          : nothing
      }
      <div class="sentence">${spoken}</div>
    </div>`;
  }
}
