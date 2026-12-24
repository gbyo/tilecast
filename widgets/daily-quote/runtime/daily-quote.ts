/**
 * Daily Quote: one quote or fact, chosen by the date.
 *
 * Every screen counts days from the same epoch, so they all show the same
 * entry and change together at local midnight or on the hour.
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
} from "@tilecast/widget-sdk";
import {
  boundText,
  ClockController,
  cssProps,
  dayKeyToUtc,
  fieldRef,
  FitController,
  localDayKey,
  minutesOfDay,
  TilecastWidgetElement,
  parseFontId,
} from "@tilecast/widget-kit";
import { FACTS, QUOTES, type Entry } from "./collections.ts";

const COLLECTIONS = ["quotes", "facts", "source"] as const;
type Collection = (typeof COLLECTIONS)[number];
const CHANGES = ["day", "hour"] as const;
type Change = (typeof CHANGES)[number];

export interface DailyQuoteConfig {
  readonly collection: Collection;
  readonly dataSourceId: string;
  readonly textField: string;
  readonly authorField: string;
  readonly change: Change;
  readonly heading: string;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
  readonly accent: string | null;
}

export interface DailyQuoteData {
  readonly entries: readonly Entry[];
}

export function parseDailyQuoteConfig(
  value: unknown,
): ConfigResult<DailyQuoteConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const collection = raw["collection"] ?? "quotes";
  if (!COLLECTIONS.includes(collection as Collection)) {
    return {
      ok: false,
      problem: "collection must be quotes, facts, or source",
    };
  }
  const change = raw["change"] ?? "day";
  if (!CHANGES.includes(change as Change)) {
    return { ok: false, problem: "change must be day or hour" };
  }
  const dataSourceId = fieldRef(raw["dataSourceId"], 200);
  const textField = fieldRef(raw["textField"]);
  const authorField = fieldRef(raw["authorField"]);
  if (dataSourceId === null || textField === null || authorField === null) {
    return { ok: false, problem: "the source and its fields must be names" };
  }
  return {
    ok: true,
    config: {
      collection: collection as Collection,
      dataSourceId,
      textField,
      authorField,
      change: change as Change,
      heading: boundText(raw["heading"] ?? "", 80),
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

export function resolveDailyQuoteData(
  config: DailyQuoteConfig,
  resources: WidgetResources,
): WidgetResolution<DailyQuoteData> {
  if (config.collection === "quotes") return ready({ entries: QUOTES });
  if (config.collection === "facts") return ready({ entries: FACTS });
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const entries = (dataset.records ?? [])
    .map(({ values }) => ({
      text: boundText(values[config.textField]?.text ?? "", 400).trim(),
      author: boundText(values[config.authorField]?.text ?? "", 100).trim(),
    }))
    .filter((entry) => entry.text !== "");
  return entries.length > 0 ? ready({ entries }) : empty("no_records");
}

/** The entry's position for a local day, or a local hour of it. */
export function entryIndex(
  count: number,
  nowMs: number,
  timeZone: string,
  change: Change,
): number {
  const day = dayKeyToUtc(localDayKey(nowMs, timeZone)) / 86_400_000;
  const turn =
    change === "day"
      ? day
      : day * 24 + Math.floor(minutesOfDay(nowMs, timeZone) / 60);
  return ((turn % count) + count) % count;
}

export class TilecastDailyQuoteWidget extends TilecastWidgetElement<
  DailyQuoteConfig,
  DailyQuoteData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .page {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        justify-content: center;
        overflow: hidden;
        padding: var(--tc-gutter) calc(var(--tc-gutter) * 1.5);
        font-size: calc(
          var(--tc-fit, 1) * var(--size) *
            clamp(15px, min(15cqh, 7.6cqw), 280px)
        );
      }
      .heading {
        margin-bottom: 1.6em;
        font-size: clamp(11px, min(4cqh, 2.6cqw), 80px);
        font-weight: 600;
        line-height: 1.2;
        color: var(--tc-color-accent);
      }
      .mark {
        display: block;
        flex: none;
        width: 0.86em;
        height: 0.62em;
        margin-bottom: 0.34em;
        fill: var(--tc-color-accent);
      }
      .text {
        max-width: 24em;
        font-weight: 600;
        line-height: 1.16;
        letter-spacing: calc(-0.022em * var(--tc-tracking-scale));
        text-wrap: balance;
        overflow-wrap: break-word;
      }
      .by {
        margin-top: 0.9em;
        font-size: max(11px, 0.42em);
        line-height: 1.35;
        color: var(--tc-color-fg-muted);
      }
      .author {
        font-weight: 600;
        color: var(--tc-color-fg);
      }

      @container tc-widget (aspect-ratio < 1) {
        .page {
          font-size: calc(
            var(--tc-fit, 1) * var(--size) *
              clamp(15px, min(9cqh, 12cqw), 280px)
          );
        }
      }
      /* Strips: the words beside the mark, the name under them. */
      @container tc-widget (aspect-ratio > 3.4) {
        .page {
          padding: 6cqh var(--tc-gutter) 6cqh calc(var(--tc-gutter) * 2 + 1em);
          font-size: calc(
            var(--tc-fit, 1) * clamp(13px, min(30cqh, 3.4cqw), 160px)
          );
        }
        .text {
          max-width: none;
        }
        .heading {
          display: none;
        }
        .mark {
          position: absolute;
          left: var(--tc-gutter);
          top: 50%;
          margin: 0;
          transform: translateY(-50%);
        }
        .by {
          margin-top: 0.4em;
        }
      }
      @container tc-widget (max-height: 200px) and (aspect-ratio < 3.4) {
        .heading,
        .mark {
          display: none;
        }
      }
    `,
  ];

  private readonly time = new ClockController(this, {
    granularity: () => "minute",
    key: (now) => String(this.index(now)),
  });
  private readonly fitter = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".page"),
    minimum: 0.3,
  });

  private index(now: number): number {
    const count = this.data?.entries.length ?? 0;
    return count === 0
      ? 0
      : entryIndex(count, now, this.context.timeZone, this.config.change);
  }

  protected override themeOverrides(config: DailyQuoteConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  protected override renderContent(
    data: DailyQuoteData | null,
  ): TemplateResult {
    const entry = data?.entries[this.index(this.time.now)];
    if (!entry) return html``;
    // Short lines are set larger. The fitter handles what is still too long.
    const length = Array.from(entry.text).length;
    const size =
      length <= 45 ? 1 : length <= 90 ? 0.8 : length <= 150 ? 0.66 : 0.54;
    return html`<div class="page" style=${cssProps({ "--size": String(size) })}>
      ${
        this.config.heading
          ? html`<div class="heading">${this.config.heading}</div>`
          : nothing
      }
      ${
        this.config.collection === "facts"
          ? nothing
          : html`<svg class="mark" viewBox="0 0 36 26" aria-hidden="true">
              <path
                d="M0 17.5C0 8.4 5 2 13.4 0l1.6 3.4C10.6 5 8.200 7.600 7.800 10.600A7.800 7.800 0 1 1 0 17.500ZM20 17.500C20 8.400 25 2 33.400 0L35 3.400C30.600 5 28.200 7.600 27.800 10.600A7.800 7.800 0 1 1 20 17.500Z"
              />
            </svg>`
      }
      <div class="text">${entry.text}</div>
      ${
        entry.author
          ? html`<div class="by">
              <span class="author">${entry.author}</span>${
                entry.work ? html`, ${entry.work}` : nothing
              }
            </div>`
          : nothing
      }
    </div>`;
  }
}
